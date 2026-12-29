/**
 * @file src/core/context-manager.ts
 * @description ContextManager — 会话上下文管理器,负责 Session 加载/保存与对话消息累积,并提供 token 估算。
 * @module core/context-manager
 * @depends ../ports/persistence, ../ports/llm, ./intent-classifier, ./attachment-store
 */

import type { Persistence, Session, ChatMessage, CompactMarker } from '../ports/persistence';
import type { ToolCall, ToolDefinition, AttachmentRef } from '../ports/llm';
// 关键路径(S-VISION v1.3):StoredAttachment 仅作出站解析的 store.load 返回类型契约,零运行时依赖
import type { StoredAttachment } from './attachment-store';
// 关键路径:Intent 复用意图分类器定义,避免类型重复声明导致两端不同步
import type { Intent } from './intent-classifier';
// 关键路径:出站字段分项估算 + API usage 校准,比仅拼 content 更接近真值
import { estimateTokens } from '../ui/tokens/token-estimator';
import { measureOutbound } from './outbound-measure';
import { usageCalibrationRatio } from './usage-calibration';
// 关键路径:系统提示词与检索结果外框统一由 Composer 组装,保证 prompt 注入防护(外框不可删)与 section 覆盖机制生效
import {
	composeAgentSystem,
	composeMemorySystemPrompt,
	composeNoteAgentsRootPrompt,
	formatSearchResultsBlock,
} from '../prompts/composer';
// 关键路径(S-SR-LAYERING):记忆分层注入选项(pinned 恒留 + normal 预算 + relatedTopics 块)
import type { MemoryLayeringOptions } from '../prompts/composer';
// 关键路径(S-SR-LAYERING):动态 system 段(env/memory/skills)统一走 PromptInjector 组装
import { PromptInjector } from '../prompts/injection/injector';
import type { OverrideMap } from '../prompts/types';
// 关键路径:TopicIndexEntry 用于 setMemoryContext 接收记忆索引主题列表的类型契约
import type { TopicIndexEntry } from '../types';
import {
	formatSkillInstructionsContent,
	formatSkillSupersedeContent,
	sessionHasSkillInstructions,
	sessionHasSkillSupersede,
} from './skill-session-messages';
import { isSkillChange } from './tool-batches';
import { projectToolArgsFailures } from './tool-args-history';
import { projectView } from './compact-project';
import { joinAgentsBlock, nestedDirs } from '../tools/note-agents';
// 关键路径:丢前缀可能切散 tool 配对, sanitize 剔除孤立 tool result(Claude 路径无适配器层兜底)
import { sanitizeToolMessageOrder } from './tool-message-align';
import { pruneOverlongText } from './tool-result-prune';
import { composeEnvContext, lastUserCreatedAt } from '../utils/chat-time';
import { formatEnvContextLine } from '../utils/local-datetime';

/** 写入会话时补 createdAt；调用方已带则保留 */
function stampCreatedAt(msg: ChatMessage): ChatMessage {
	if (typeof msg.createdAt === 'number') return msg;
	return { ...msg, createdAt: Date.now() };
}

/** 出站给 LLM 时剥掉 createdAt（模型 API 不认识该字段） */
function stripCreatedAt(msg: ChatMessage): ChatMessage {
	const { createdAt: _drop, ...rest } = msg;
	return rest;
}

/**
 * 出站副本在用户消息末尾附上该条的发送时间。不改 session 原文，气泡里看不到。
 * 没有 createdAt 的旧消息不附，避免把历史标成现在。
 */
function withUserSendTime(msg: ChatMessage): ChatMessage {
	const bare = stripCreatedAt(msg);
	if (bare.role !== 'user' || typeof msg.createdAt !== 'number' || typeof bare.content !== 'string') {
		return bare;
	}
	const line = formatEnvContextLine(new Date(msg.createdAt)).replace('当前本地时间:', '本条发送于');
	if (bare.content.endsWith(line)) return bare;
	return { ...bare, content: bare.content ? `${bare.content}\n\n${line}` : line };
}

/**
 * ContextManager 依赖注入 — 解耦 settings/工具注册表。
 *
 * - `getOverrides`: 返回当前 prompt section 覆盖(来自 settings.promptOverrides)
 * - `getTools`: 返回当前已注册的工具定义(来自 ToolRegistry,供 RAG toolGuide 拼接)
 */
export interface ContextManagerDeps {
	getOverrides: () => OverrideMap;
	getTools: () => ToolDefinition[];
	/** 是否允许读库外文件;false 时系统提示补充「开启权限或粘贴内容」的引导。 */
	isHostAccessEnabled?: () => boolean;
	/**
	 * 关键路径:返回当前 Skill Discovery 段文本(由 Activator 产出)。
	 * 空串表示不注入(无 enabled skill 时)。
	 */
	getSkillsDiscovery?: () => string;
	/**
	 * 关键路径:返回当前 Skill Active 段文本(由 Activator 产出)。
	 * 空串表示无激活 skill。
	 */
	getSkillsActive?: () => string;
}

/**
 * 会话上下文管理器。
 *
 * 设计要点:
 * - `session` 在 `load()` 之前为 `null`,所有 mutator 方法都先调 `requireSession()` 做护栏。
 * - 任何 `add*` 方法都会更新 `session.updatedAt`,便于上层按"最近活跃"排序。
 * - `toMessages()` 返回 Composer 系统段 + 检索结果 + `projectView` 投影后的 head/tail(tail 经 Layer 1 截断);`getTranscript()` 仅返回 `session.messages` 浅拷贝(UI 事实源)。
 * - `load()` 同 id 幂等(不再 `sessions.get`、不清空检索结果);换 id 时清空 `searchResultsMessages`,避免旧 session 的检索结果泄漏到新 session。
 * - Layer 1 截断:tail 超过 `maxHistoryTokens` 时先丢最后一条 user 之前的更旧轮,再把窗口内 tool 正文压占位(当前问题必留)。
 * - 系统提示词与检索结果外框通过 Composer 组装(direct / rag),解耦具体文案并支持 section 覆盖。
 *
 * @example
 *   // 预算来自 tailBudget(getEffectiveChatModelMaxTokens(settings))
 *   const ctx = new ContextManager(persistence, deps, 206_400);
 *   await ctx.load('session-1');
 *   ctx.addUserMessage('hello');
 *   const messages = ctx.toMessages();
 */
export class ContextManager {
	// 只在构造本轮模型请求时还原工具参数和结果。异步保存、UI 和后续轮次只拿到占位记录。
	private readonly temporaryTools = new Map<ChatMessage, ChatMessage>();
	/** 仅关联出站副本。最终预算裁剪工具正文时仍须保留目录约束。 */
	readonly toolGuidance = new WeakMap<ChatMessage, NonNullable<ChatMessage['noteAgents']>>();

	/** 结束本轮后丢弃取证材料，复用 ContextManager 也不会重发。 */
	clearTemporaryTools(): void { this.temporaryTools.clear(); }

	private appendToolMessage(msg: ChatMessage, temporary: boolean): void {
		const session = this.requireSession();
		const full = stampCreatedAt(msg);
		let saved = full;
		if (temporary) {
			saved = msg.role === 'tool'
				? {role:'tool', content:'{"temporary":true}', toolCallId:msg.toolCallId, createdAt:full.createdAt}
				: {role:'assistant', content:msg.content, toolCallId:msg.toolCallId, toolName:msg.toolName, toolBatchId:msg.toolBatchId, toolArgs:{}, createdAt:full.createdAt};
			this.temporaryTools.set(saved,full);
		}
		session.messages.push(saved);
		session.updatedAt = Date.now();
	}

	private session: Session | null = null;
	/**
	 * 当前 session 的检索结果消息,保存在 session.messages 之外,
	 * 便于在切换 session 时整体丢弃,避免旧 session 的检索结果泄漏。
	 */
	private searchResultsMessages: ChatMessage[] = [];
	/**
	 * 记忆系统注入提示 — 启动时由 setMemoryContext() 设置,
	 * 注入位置在 system prompt 与 searchResults 之间。
	 * 空串表示不注入(未加载记忆或 global.md 为空)。
	 */
	private memorySystemPrompt: string = '';
	/** 库根 AGENTS.md 注入段 — 位于 memory 之后(S-NOTE-AGENTS) */
	private noteAgentsSystemPrompt: string = '';
	/** 按目录读子目录 AGENTS.md；未登记时 loadNoteAgents 返回 undefined */
	private noteAgentsReader?: (dir: string) => Promise<string | null>;
	/**
	 * Skill Discovery 段 — 启动时由 setSkillsContext() 设置,
	 * 注入位置在 memorySystemPrompt 之后、searchResults 之前。
	 */
	private skillsDiscovery = '';
	/**
	 * 环境时间注入行 — 每次 ask() 由 setEnvContext() 设置,
	 * 注入位置在 system prompt 之后、memory 之前;空串不注入。
	 */
	private envContextLine = '';
	/**
	 * 历史池 token 预算上限。超出时触发 Layer 1 截断(丢更旧轮 / 压 tool 占位)。
	 * 由 tailBudget(getEffectiveChatModelMaxTokens(settings)) 推导,随窗口 128k–1M 缩放。
	 */
	private readonly maxHistoryTokens: number;
	/** 统一注入管理器 — env/memory/skills/goal 四段唯一组装出口(S-SR-LAYERING) */
	private readonly injector = new PromptInjector();
	/** S-GOAL 锚定 provider — build 每轮现读,不入 session.messages */
	private goalAnchorProvider?: () => string | null;

	/**
	 * @param persistence - 持久化端口,用于加载/保存 session。
	 * @param deps - 依赖注入(overrides 与 tools 来源);缺省返回空 overrides 与空工具列表。
	 * @param maxHistoryTokens - 历史池 token 上限(必传,来自 tailBudget;测试可直接给小值)。
	 */
	constructor(
		private persistence: Persistence,
		private deps: ContextManagerDeps = {
			getOverrides: () => ({}),
			getTools: () => [],
		},
		maxHistoryTokens: number,
	) {
		this.maxHistoryTokens = maxHistoryTokens;
		// 关键路径(S-SR-LAYERING):动态段统一走 injector;setter 签名不变,仅内部状态写入。
		this.injector.register({ id: 'env', build: () => this.envContextLine || null });
		this.injector.register({ id: 'memory', build: () => this.memorySystemPrompt || null });
		this.injector.register({ id: 'noteAgents', build: () => this.noteAgentsSystemPrompt || null });
		this.injector.register({ id: 'skills', build: () => this.skillsDiscovery || null });
		this.injector.register({
			id: 'goal',
			// 关键路径(S-GOAL):每轮 toMessages 现查 provider,progressNote 更新后锚定立即反映
			build: () => this.goalAnchorProvider?.() || null,
			ownBudgetBytes: 2048,
		});
	}

	/**
	 * 加载已有 session;若不存在则创建新 session(in-memory,不落盘)。
	 * 同 id 已在内存则直接 return,不再解析 session JSON、不清空检索结果。
	 * 换 id 时清空当前检索结果,防止旧 session 的检索上下文泄漏到新 session。
	 *
	 * @param sessionId - 会话标识。
	 * @returns 加载完成(无返回值)。
	 */
	async load(sessionId: string): Promise<void> {
		// 关键路径:同 id 已在内存则不要再解析 session JSON(分期 B 单次加载)
		if (this.session?.id === sessionId) return;
		this.searchResultsMessages = [];
		this.session = await this.persistence.sessions.get(sessionId);
		if (!this.session) {
			this.session = {
				id: sessionId,
				title: '',
				messages: [],
				createdAt: Date.now(),
				updatedAt: Date.now(),
			};
		}
	}

	/**
	 * 追加用户消息。
	 *
	 * @param content - 用户消息文本。
	 * @param refs - 可选图片附件引用(S-VISION v1.3);只存 {id, mimeType, estimatedTokens?},
	 *               base64 永不入 session(见 AttachmentStore)。
	 * @throws 在 `load()` 之前调用会抛 'Session not loaded'。
	 */
	addUserMessage(content: string, refs?: AttachmentRef[]): void {
		const session = this.requireSession();
		const msg: ChatMessage = { role: 'user', content };
		// 关键路径:有图才写字段,老会话 JSON 不出现空数组污染;引用不含 base64
		if (refs && refs.length > 0) {
			msg.attachments = refs.map(({ id, mimeType, estimatedTokens }) => ({
				id, mimeType, ...(estimatedTokens ? { estimatedTokens } : {}),
			}));
		}
		session.messages.push(stampCreatedAt(msg));
		session.updatedAt = Date.now();
	}

	/**
	 * 追加纯文本 assistant 消息(无 tool call 的回复)。
	 *
	 * @param content - assistant 文本。
	 * @param reasoning - 可选思考过程(thinking 模式多轮回传用)。
	 */
	addAssistantMessage(content: string, reasoning?: string): void {
		const session = this.requireSession();
		const msg: ChatMessage = { role: 'assistant', content };
		// 关键路径:仅在有内容时写入,避免持久化空字段污染历史
		if (reasoning) msg.reasoning = reasoning;
		session.messages.push(stampCreatedAt(msg));
		session.updatedAt = Date.now();
	}

	/**
	 * 追加 assistant 工具调用消息,把 toolCall 元数据一并保存,供后续 tool result 配对。
	 *
	 * @param toolCall - 工具调用对象(含 id/name/args)。
	 * @param text - 与 tool call 同时产生的 assistant 文本(可为空)。
	 * @param reasoning - 可选思考过程;含 tool_calls 时 DeepSeek thinking 模式要求后续必回传。
	 */
	addAssistantToolCall(toolCall: ToolCall, text: string, reasoning?: string, temporary = false, batchId?: string): void {
		const msg: ChatMessage = {
			role: 'assistant',
			content: text,
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			toolArgs: toolCall.args,
			toolArgsIssue: toolCall.argsIssue,
		};
		// 同一批次仅首条保存推理，技能启停可能在两对工具之间插入指令。
		const history = this.requireSession().messages;
		let end = history.length;
		while (isSkillChange(history[end - 1])) end--;
		const prior = history[end - 2];
		const result = history[end - 1];
		const sameBatch = batchId && prior?.role === 'assistant' && prior.toolBatchId === batchId &&
			result?.role === 'tool' && result.toolCallId === prior.toolCallId;
		if (batchId) msg.toolBatchId = batchId;
		if (reasoning && !sameBatch) msg.reasoning = reasoning;
		this.appendToolMessage(msg, temporary);
	}

	/**
	 * 追加工具结果消息,必须与 `addAssistantToolCall` 中的 toolCallId 对应。
	 *
	 * @param toolCallId - 对应的 assistant 工具调用 id。
	 * @param result - 工具结果(序列化为字符串)。
	 */
	addToolResult(
		toolCallId: string,
		result: string,
		extra?: {
			noteAgents?: { dirs: string[]; text: string };
			noteAgentsStale?: string[];
		},
		temporary = false,
	): void {
		const msg: ChatMessage = {
			role: 'tool',
			content: result,
			toolCallId,
		};
		if (extra?.noteAgents) {
			msg.noteAgents = extra.noteAgents;
		}
		if (extra?.noteAgentsStale && extra.noteAgentsStale.length > 0) {
			msg.noteAgentsStale = extra.noteAgentsStale;
		}
		this.appendToolMessage(msg, temporary);
	}

	/**
	 * 把搜索结果格式化为系统消息追加到上下文。
	 *
	 * 设计要点:
	 * - 插入位置固定:base system prompt 之后、历史消息之前。
	 * - 多次调用追加,不覆盖,支持多轮检索。
	 * - content 来自 read_note,不是 search_vault(工具只返回 metadata)。
	 * - 外框(prefix/suffix)由 Composer 硬编码,关键路径:防 prompt 注入(检索结果不可被当作指令)。
	 *
	 * @param results - 搜索结果,每项包含文档路径与已读取的内容。
	 */
	addSearchResults(
		results: Array<{ path: string; content: string; index?: number }>,
	): void {
		this.requireSession();
		if (results.length === 0) return;

		this.searchResultsMessages.push({
			role: 'system',
			content: formatSearchResultsBlock(results, this.deps.getOverrides()),
		});
		// 修复:检索结果消息不应更新 session.updatedAt,它不属于会话历史;但保留对旧行为兼容,暂不影响功能。
	}

	/**
	 * 用最新一轮 search 索引块替换上下文中的检索注入(清空后写入)。
	 *
	 * 关键路径:同一回合多次 search_vault 时与 UI「后写覆盖」对齐。
	 *
	 * @param results - 搜索结果,每项包含文档路径与可选内容(content 缺省为 `''`);
	 *   可选 `index` 与 search_vault / UI chip 对齐。
	 */
	replaceSearchIndexBlock(
		results: Array<{ path: string; content?: string; index?: number }>,
	): void {
		this.searchResultsMessages = [];
		if (results.length === 0) return;
		// 关键路径:保持调用方传入顺序与真实 index;勿按过滤后下标重编号
		this.addSearchResults(
			results.map((r) => ({
				path: r.path,
				content: r.content ?? '',
				...(r.index !== undefined ? { index: r.index } : {}),
			})),
		);
	}

	/**
	 * 追加自定义 system 消息到当前 session(用于 /compact 摘要注入等场景)。
	 *
	 * 关键路径:写入 session.messages(而非 searchResultsMessages),会被持久化保存。
	 *
	 * @param content - system 消息内容。
	 * @throws 在 `load()` 之前调用会抛 'Session not loaded'。
	 */
	addSystemMessage(content: string): void {
		const session = this.requireSession();
		session.messages.push({ role: 'system', content });
		session.updatedAt = Date.now();
	}

	/**
	 * 重置 session — 删除当前持久化,新建空 session,注入摘要 system 消息 + preserved 消息。
	 *
	 * 关键路径:供 /compact 使用。原 session 历史被完全丢弃,只保留摘要 + 最近 N 条原文。
	 *
	 * 设计要点:
	 * - 先 `delete` 持久化,失败则抛原错误,此时 `this.session` 仍是旧的(未破坏当前状态)
	 * - 删除成功后先丢掉内存 session,再 `load` 重建空 session(因为持久化里已无此 id;同 id load 幂等)
	 * - 摘要以 `[compact 摘要]` 前缀包装为 system 消息,便于后续识别
	 * - preserved 原文按原 role 直接 push,保留 tool 消息等非 user/assistant 角色
	 *
	 * @param sessionId - 会话 ID(同名)
	 * @param summary - 摘要文本(已由 LLM 生成)
	 * @param preservedMessages - 保留的最近原文消息(通常是最后 3 条)
	 * @throws 若 persistence.sessions.delete 失败,抛原错误。
	 */
	async resetSession(
		sessionId: string,
		summary: string,
		preservedMessages: ChatMessage[],
	): Promise<void> {
		// 关键路径:先删持久化,失败则抛错,不破坏当前 session 状态(此时 this.session 仍是旧的)
		await this.persistence.sessions.delete(sessionId);
		// 关键路径:load 同 id 幂等,须先丢掉内存引用才会从磁盘重建空 session
		this.session = null;
		// 重新 load 创建空 session(持久化里已无此 id)
		await this.load(sessionId);
		// 注入摘要 system 消息
		this.addSystemMessage(`[compact 摘要]\n${summary}`);
		// 关键路径:复用 requireSession 拿局部变量,避免 this.session! 非空断言
		const session = this.requireSession();
		// 注入保留的原文(按原 role 直接 push,保留 tool 消息等)
		session.messages.push(...preservedMessages);
		// 关键路径:整体 reset 操作完成时间,覆盖 preservedMessages push 的时间戳
		session.updatedAt = Date.now();
		// 关键路径:resetSession 已 delete 持久化,必须 save 重建,
		// 否则调用方 reload 后拿到空 session(数据丢失风险)
		await this.save();
	}

	/**
	 * 设置记忆上下文 — 在会话启动时调用,注入 global.md 全文 + index.md 主题列表。
	 *
	 * 关键路径:
	 * - 通过 deps.getOverrides() 拿当前 prompt section 覆盖,传给 composeMemorySystemPrompt。
	 * - composeMemorySystemPrompt 内部会做 20KB 截断(I3)+ retrieval wrapper 包装(I4)。
	 * - 生成的提示存入 this.memorySystemPrompt,toMessages() 时插入到 system 与 searchResults 之间。
	 *
	 * @param globalContent - global.md 全文
	 * @param indexEntries - index.md 解析出的主题列表
	 * @param overrides - 可选 prompt section 覆盖;缺省用 deps.getOverrides()
	 * @param layering - 可选分层注入选项(S-SR-LAYERING);不传走旧路径(20KB 截断全文)
	 */
	/**
	 * 设置库根 AGENTS.md 上下文 — 每轮 ask 调用,注入到 memory 段之后。
	 *
	 * @param rootContent - 库根 AGENTS.md 全文;读失败或空则清空
	 */
	setNoteAgentsRoot(rootContent: string): void {
		this.noteAgentsSystemPrompt = composeNoteAgentsRootPrompt(rootContent);
	}

	/**
	 * 登记本轮读子目录 AGENTS.md 的函数；传 undefined 则清空。
	 */
	setNoteAgentsReader(read: ((dir: string) => Promise<string | null>) | undefined): void {
		this.noteAgentsReader = read;
	}

	/**
	 * 从历史视图推导已加载的子目录集合（§5.4）。
	 */
	loadedNoteAgentsDirs(omitted?: ReadonlySet<NonNullable<ChatMessage['noteAgents']>>): Set<string> {
		const loaded = new Set<string>();
		for (const m of this.buildHistoryView().tail) {
			if (m.role !== 'tool') continue;
			// 最终预算可能因图片、参数或推理再次丢弃旧轮，下次碰到相同目录须重新加载。
			if (m.noteAgents && !omitted?.has(m.noteAgents)) {
				for (const d of m.noteAgents.dirs) loaded.add(d);
			}
			for (const d of m.noteAgentsStale ?? []) loaded.delete(d);
		}
		return loaded;
	}

	/**
	 * 为路径列表加载尚未出现在历史视图中的子目录约束块。
	 */
	async loadNoteAgents(
		paths: string[], omitted?: ReadonlySet<NonNullable<ChatMessage['noteAgents']>>,
	): Promise<{ dirs: string[]; text: string } | undefined> {
		if (!this.noteAgentsReader || paths.length === 0) return undefined;
		const loaded = this.loadedNoteAgentsDirs(omitted);
		const wanted: string[] = [];
		for (const p of paths) {
			for (const d of nestedDirs(p)) {
				if (!loaded.has(d) && !wanted.includes(d)) wanted.push(d);
			}
		}
		const layers: { dir: string; text: string }[] = [];
		for (const d of wanted) {
			const text = await this.noteAgentsReader(d);
			if (text !== null && text.trim().length > 0) {
				layers.push({ dir: d, text });
			}
		}
		if (layers.length === 0) return undefined;
		return joinAgentsBlock(layers);
	}

	setMemoryContext(
		globalContent: string,
		indexEntries: TopicIndexEntry[],
		overrides?: Parameters<typeof composeMemorySystemPrompt>[2],
		layering?: MemoryLayeringOptions,
	): void {
		// 关键路径(S-SR-LAYERING):layering 由 main.ask() 按 settings + 当前消息检索结果换算;
		// 不传时 composeMemorySystemPrompt 走旧路径(20KB 截断全文)。
		this.memorySystemPrompt = composeMemorySystemPrompt(
			globalContent,
			indexEntries,
			overrides ?? this.deps.getOverrides(),
			layering,
		);
	}

	/**
	 * 返回当前 prompt overrides(供 agent-loop 在 activate_skill / deactivate_skill
	 * 工具执行后重组 skills 段时使用)。
	 *
	 * 关键路径:替代调用方对 private deps 字段做类型断言,提供受控的读取入口。
	 *
	 * @returns 当前 OverrideMap(来自 settings.promptOverrides)
	 */
	getOverrides(): OverrideMap {
		return this.deps.getOverrides();
	}

	/**
	 * 设置环境时间上下文 — 每次 ask() 启动时调用。
	 *
	 * 关键路径:注入到 system prompt 之后、memory / skills 之前,
	 * 让「今天几号」无需工具调用即可回答。
	 *
	 * @param line - 单行环境时间文案(空串则不注入)
	 */
	setEnvContext(line: string): void {
		this.envContextLine = line;
	}

	/**
	 * 按当前 session 刷新 env 段（当前时间 + 条件间隔）。
	 * 必须在 load 之后、本轮 addUserMessage 之前调用。
	 *
	 * @param now - 参照时刻，默认当前时间
	 * @param opts - excludeLatestUser: 为 true 时忽略 transcript 中最新一条 user（overflow 重试时不把本轮当上一轮）
	 */
	refreshEnvContext(now: Date = new Date(), opts?: { excludeLatestUser?: boolean }): void {
		const messages = this.session?.messages ?? [];
		let last: number | undefined;
		if (opts?.excludeLatestUser) {
			let lastUserIdx = -1;
			for (let i = messages.length - 1; i >= 0; i--) {
				if (messages[i]!.role === 'user') {
					lastUserIdx = i;
					break;
				}
			}
			last = lastUserIdx >= 0 ? lastUserCreatedAt(messages.slice(0, lastUserIdx)) : undefined;
		} else {
			last = lastUserCreatedAt(messages);
		}
		this.envContextLine = composeEnvContext(now, last);
	}

	/**
	 * 注入 goal 锚定 provider — getter 每轮现读,不入 session.messages(S-GOAL D6)。
	 *
	 * @param provider - 返回锚定文本;null/空串表示本段缺席
	 */
	setGoalAnchorProvider(provider: () => string | null): void {
		this.goalAnchorProvider = provider;
	}

	/**
	 * 设置 Skill 上下文 — 会话启动时注入 Discovery 目录。
	 *
	 * ADR-012:第二个参数 `active` 已废弃,传入值会被忽略(指令靠 Session.messages)。
	 *
	 * @param discovery - Discovery 段文本(空串则不注入)
	 * @param _active - 忽略;保留签名兼容旧调用
	 */
	setSkillsContext(discovery: string, _active: string = ''): void {
		this.skillsDiscovery = discovery;
		void _active;
	}

	/**
	 * 当前会话是否仍启用该 skill 指令，按最近一次激活或停用记录判断。
	 */
	hasSkillInstructions(name: string): boolean {
		const session = this.requireSession();
		return sessionHasSkillInstructions(session.messages, name);
	}

	/**
	 * 将 skill 正文写入当前 Session(system + `[skill:name]` 前缀)。
	 * 当前已激活则幂等跳过；停用后重新激活会追加新的正文。
	 */
	appendSkillInstructions(name: string, body: string): void {
		const session = this.requireSession();
		if (sessionHasSkillInstructions(session.messages, name)) return;
		session.messages.push({
			role: 'system',
			content: formatSkillInstructionsContent(name, body),
		});
		session.updatedAt = Date.now();
	}

	/**
	 * 追加 supersede 短消息(无法从历史上物理删除已注入正文)。
	 * 当前未激活则 no-op；重新激活后可再次追加停用记录。
	 */
	appendSkillSupersede(name: string): void {
		const session = this.requireSession();
		if (!sessionHasSkillInstructions(session.messages, name)) return;
		if (sessionHasSkillSupersede(session.messages, name)) return;
		session.messages.push({
			role: 'system',
			content: formatSkillSupersedeContent(name),
		});
		session.updatedAt = Date.now();
	}

	/**
	 * 拼接最终给 LLM 的消息列表(系统提示 + 记忆注入 + 检索结果 + 历史消息)。
	 *
	 * 关键路径:
	 * - 通过 Composer 组装系统提示词(direct / rag),支持 section 覆盖与工具指引注入
	 * - 记忆注入位置在 system prompt 之后、检索结果之前,让 Agent 先"认识"用户再看检索上下文
	 * - 历史消息超出 `maxHistoryTokens` 时触发 Layer 1 截断
	 * - 系统提示词、记忆注入和搜索结果不在裁剪范围
	 * - ADR-012:Skill 完整指令在 session.messages 内,此处只注入 Discovery 目录
	 *
	 * @param intent - 意图分类结果,默认 'direct'(向后兼容)
	 * @returns 消息数组,首条为 system 角色
	 */
	toMessages(intent: Intent = 'direct', pendingUser?: ChatMessage, tools = this.deps.getTools(), nextTurn = false): ChatMessage[] {
		const overrides = this.deps.getOverrides();
		const systemPrompt = composeAgentSystem(
			intent,
			{ intent, tools, hostAccessEnabled: this.deps.isHostAccessEnabled?.() },
			overrides,
		);
		const { head, tail } = this.buildHistoryView(pendingUser, nextTurn);

		// 关键路径:记忆注入位置在 system prompt 之后、检索结果之前,
		// 让 Agent 在看到检索结果和历史之前先"认识"用户。
		const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }];
		// 关键路径:环境时间紧跟主 system,零工具成本回答「今天几号」。
		// 关键路径(S-SR-LAYERING):动态段从 injector 拉取;顺序 env → memory → skills 与原实现一致。
		// 临时注入随新问题重建。空闲时只计算可从会话恢复的上下文和固定提示。
		if (!nextTurn) {
			for (const section of this.injector.buildSections()) {
				messages.push({ role: 'system', content: section.content });
			}
			messages.push(...this.pruneSearchBlocks(this.searchResultsMessages));
		}
		messages.push(
			...head.map(withUserSendTime),
			...tail.map(withUserSendTime),
		);
		return messages.map((m) => this.materializeNoteAgents(m));
	}

	/**
	 * 投影 / 移出 / 裁剪后的历史视图（仍带 noteAgents 字段）。
	 */
	private buildHistoryView(pendingUser?: ChatMessage, nextTurn = false) {
		const history = this.session?.messages ?? [];
		const current = this.temporaryTools.size ? history.map(m => this.temporaryTools.get(m) ?? m) : history;
		// 引用确认期间新问题尚未入库，前一轮也已结束。只改变本次投影，不修改历史记录。
		const { head, tail } = projectView(current, this.session?.compactMarkers, nextTurn || !!pendingUser);
		const pruned = this.pruneToolContents(pendingUser ? [...tail, pendingUser] : tail);
		return { head, tail: this.trimHistory(pruned, nextTurn) };
	}

	/** 出站前把 noteAgents 拼进 content 并删字段。只有过期标记时也要删掉。 */
	private materializeNoteAgents(msg: ChatMessage): ChatMessage {
		if (msg.role !== 'tool' || (!msg.noteAgents && !msg.noteAgentsStale)) return msg;
		const { noteAgents, noteAgentsStale: _stale, ...rest } = msg;
		if (!noteAgents?.text) return rest;
		const suffix = '\n\n' + noteAgents.text;
		const outbound = { ...rest, content: msg.content + suffix };
		this.toolGuidance.set(outbound, noteAgents);
		return outbound;
	}

	/**
	 * 出站消息解析:把 user 消息里的附件引用解析回 base64(仅内存瞬态)。
	 *
	 * 设计要点:
	 * - 返回新数组,绝不改写 session 内消息(出站副本,原引用保持干净)
	 * - store 缺失(纯文本端点)原样返回;单图解析失败剥掉该图不阻塞本轮
	 *
	 * @param store - AttachmentStore(或同形测试替身);undefined 时不解析。
	 * @param intent - 意图分类结果,默认 'direct'(向后兼容),透传给 toMessages。
	 * @returns 可直接进 ChatRequest 的消息数组;含 base64 的引用仅存在于该副本。
	 */
	async toMessagesResolved(
		store: { load(sessionId: string, id: string): Promise<StoredAttachment | null> } | undefined,
		intent: Intent = 'direct',
		pendingUser?: ChatMessage,
		tools?: ToolDefinition[],
	): Promise<ChatMessage[]> {
		const msgs = this.toMessages(intent, pendingUser, tools);
		if (!store) return msgs;
		return Promise.all(
			msgs.map(async (m) => {
				if (m.role !== 'user' || !m.attachments?.length) return m;
				const resolved: AttachmentRef[] = [];
				for (const ref of m.attachments) {
					const hit = await store.load(this.sessionId, ref.id);
					// 关键路径:解析成功才带 base64 出站;失败剥除(历史图容错)
					if (hit) resolved.push({ ...ref, base64: hit.base64 });
				}
				return { ...m, attachments: resolved };
			}),
		);
	}

	/**
	 * 上送副本内对超长 tool 正文做码点头尾裁。
	 *
	 * 关键路径:`Error:` 开头的错误不裁(排障需要完整信息);只改副本不改 session.messages。
	 *
	 * @param messages - 投影后的 tail(microcompact 之后)
	 * @returns 裁剪后的消息数组(未超限的消息保持原引用)
	 */
	private pruneToolContents(messages: ChatMessage[]): ChatMessage[] {
		return messages.map((m) => {
			if (m.role !== 'tool' || !m.content || m.content.startsWith('Error:')) return m;
			const pruned = pruneOverlongText(m.content);
			return pruned === m.content ? m : { ...m, content: pruned };
		});
	}

	/**
	 * 检索注入块同一套 32k 码点裁剪 — 避免 RAG 块绕过 Layer 1 撑爆窗口。
	 *
	 * @param messages - searchResultsMessages(system 角色)
	 * @returns 裁剪后的消息数组(未超限的消息保持原引用)
	 */
	private pruneSearchBlocks(messages: ChatMessage[]): ChatMessage[] {
		return messages.map((m) => {
			if (!m.content) return m;
			const pruned = pruneOverlongText(m.content);
			return pruned === m.content ? m : { ...m, content: pruned };
		});
	}

	/**
	 * 返回 UI 事实源 transcript — `session.messages` 浅拷贝,不含 Composer 主 system。
	 *
	 * @returns 当前 session 消息数组副本(含 skill system 等已写入 transcript 的行)
	 */
	getTranscript(): ChatMessage[] {
		return [...this.requireSession().messages];
	}

	/**
	 * 返回当前 session 的 compact 标记副本。
	 *
	 * @returns CompactMarker 数组;无标记时返回空数组
	 */
	getCompactMarkers(): CompactMarker[] {
		return [...(this.session?.compactMarkers ?? [])];
	}

	/**
	 * 追加全量压缩标记 — 只写 `compactMarkers`,不修改 `messages` 条数。
	 *
	 * @param marker - 投影标记(afterIndex / summary / restoredNotePaths / at)
	 */
	async appendCompactMarker(marker: CompactMarker): Promise<void> {
		const session = this.requireSession();
		session.compactMarkers = [...(session.compactMarkers ?? []), marker];
		session.updatedAt = Date.now();
		await this.save();
	}

	/**
	 * Layer 1 截断:tail 超预算时先丢最后一条 user 之前的更旧轮,再把窗口内 tool 正文压占位。
	 *
	 * 关键路径:
	 * - 最后一条 user 必留 — 工具结果撑爆窗口时宁可压 tool,不可丢当前问题。
	 * - assistant tool_call 与对应 tool 的节点保留(只抽空 tool 正文),不拆配对。
	 *   (步骤 3 丢前缀产生的孤立 tool 由 sanitizeToolMessageOrder 剔除;Error: 豁免仅单条上限层,预算层压占位不豁免)
	 * - estimateTokens 逐字符分类计数、近似可加(per-msg 之和 ≥ join 估算,误差 ≤ 每条 1 token,方向保守)
	 *   — 避免 while 里反复 join 全量文本的 O(n²) 扫描(预算 200k+ 时 tail 很大)。
	 * - 截断只影响发给 LLM 的消息列表,不修改 session.messages 原文。
	 *
	 * @param messages - 投影并经单条上限裁剪后的 tail 消息(不含 head 摘要段)
	 * @returns 裁剪后的消息数组(可能比输入短、tool 正文可能被压成占位)
	 */
	private trimHistory(messages: ChatMessage[], nextTurn = false): ChatMessage[] {
		if (!nextTurn && messages.length <= 1) return messages;

		const tokensPerMsg = messages.map((m) =>
			estimateTokens(m.content + (m.noteAgents?.text ?? '')),
		);
		let total = tokensPerMsg.reduce((sum, n) => sum + n, 0);
		if (total <= this.maxHistoryTokens) return messages;

		const lastUserIdx = nextTurn ? messages.length : messages.findLastIndex((m) => m.role === 'user');

		// 退化:段内无 user(compact 后边界截断等罕见场景)→ 沿用 FIFO,至少留最后 1 条。
		if (lastUserIdx === -1) {
			let start = 0;
			while (total > this.maxHistoryTokens && messages.length - start > 1) {
				total -= tokensPerMsg[start]!;
				start++;
			}
			// 关键路径:丢前缀可能切散 tool 配对, sanitize 剔除孤立 tool result(Claude 路径无适配器层兜底)
			return sanitizeToolMessageOrder(messages.slice(start));
		}

		// 步骤 3:丢旧历史，保留技能启停指令。较大的技能交给最终预算判断。
		let start = 0;
		const retained: ChatMessage[] = [];
		while (total > this.maxHistoryTokens && start < lastUserIdx) {
			const msg = messages[start]!;
			if (isSkillChange(msg)) retained.push(msg);
			else total -= tokensPerMsg[start]!;
			start++;
		}
		// 关键路径:丢前缀可能切散 tool 配对, sanitize 剔除孤立 tool result(Claude 路径无适配器层兜底)
		if (total <= this.maxHistoryTokens) return sanitizeToolMessageOrder([...retained, ...messages.slice(start)]);

		// 步骤 4:u..end 仍超 — 把窗口内 tool 正文压成占位(大者先),不删 user、不拆配对。
		// 此处只处理历史正文，最终请求还要经过 fitRequestBudget 校验。
		const out = messages.slice(start).map((m) => ({ ...m }));
		const toolOrder: Array<{ rel: number; n: number }> = [];
		for (let i = start; i < messages.length; i++) {
			if (messages[i]!.role === 'tool' && messages[i]!.content.length > 0) {
				toolOrder.push({ rel: i - start, n: tokensPerMsg[i]! });
			}
		}
		toolOrder.sort((a, b) => b.n - a.n);
		for (const { rel, n } of toolOrder) {
			if (total <= this.maxHistoryTokens) break;
			const msg = out[rel]!;
			const chars = Array.from(msg.content).length;
			out[rel] = { ...msg, content: `[truncated] chars=${chars}` };
			total -= n;
			// 占位文本自身 token(~3-6/条)忽略不计,PTL/85% 压缩兜底
		}
		// 关键路径:三个出口从同一个 start 做 slice,防御须与步骤 3 / FIFO 出口一致;
		// 本出口的配对完整性依赖「user 之后时序完整」假设,未来中断恢复 / 并行工具可能打破,
		// 且 Claude 路径无适配器层兜底 — 统一 sanitize 剔除孤立 tool result。
		return sanitizeToolMessageOrder([...retained, ...out]);
	}

	/**
	 * 估算下一次用户发送会继承的上下文 token 数(中英混合权重估算,真值靠 API usage 校准)。
	 *
	 * @returns token 估算值(向上取整)。
	 */
	tokenCount(intent: Intent = 'direct'): number {
		const tools = this.deps.getTools();
		const projected = projectToolArgsFailures(this.toMessages(intent, undefined, tools, true));
		const measured = measureOutbound(projected, tools).total;
		return Math.round(measured * usageCalibrationRatio(this.sessionId));
	}

	/**
	 * 返回当前上下文使用率快照 — 供 StatusLine / StatusDrawer 显示百分比与详情。
	 *
	 * 关键路径:
	 * - usedTokens 复用下一轮投影和工具定义的估算，不累加已结束步骤的推理
	 * - maxTokens 由调用方从 settings.chatModelMaxTokens 传入,避免本类耦合 settings
	 * - attachmentTokens 由调用方累加 pendingAttachments$ 中每项 estimatedTokens
	 * - percentage 在 maxTokens=0 时防除零返回 0
	 *
	 * @param maxTokens - 模型上下文窗口上限(从 settings 传入)
	 * @param attachmentTokens - 待发送附件估算 token 总和(默认 0)
	 * @param intent - 意图分类(默认 'direct',影响系统提示词长度)
	 * @returns ContextUsage 快照
	 */
	getContextUsage(
		maxTokens: number,
		attachmentTokens = 0,
		intent: Intent = 'direct',
	): { usedTokens: number; maxTokens: number; attachmentTokens: number; percentage: number } {
		const usedTokens = this.tokenCount(intent);
		const total = usedTokens + attachmentTokens;
		const percentage = maxTokens > 0 ? Math.round((total / maxTokens) * 100) : 0;
		return { usedTokens, maxTokens, attachmentTokens, percentage };
	}

	/**
	 * 把当前 session 持久化到 storage。
	 *
	 * @throws 在 `load()` 之前调用会抛 'Session not loaded'。
	 */
	async save(): Promise<void> {
		const session = this.requireSession();
		// 修复:in-memory session 常保留空 title(load 后未改字段),而 AI 总结已写入磁盘;
		// 若直接 upsert 会用 derive(首条 user)盖掉总结标题 → Header 新、编辑弹框旧。
		const disk = await this.persistence.sessions.get(session.id);
		if (disk) {
			if (!session.title?.trim() && disk.title?.trim()) {
				session.title = disk.title;
			}
			if (!session.shortTitle?.trim() && disk.shortTitle?.trim()) {
				session.shortTitle = disk.shortTitle;
			}
		}
		await this.persistence.sessions.upsert(session);
	}

	/**
	 * 当前 session id,未加载时返回空串。
	 */
	get sessionId(): string {
		return this.session?.id ?? '';
	}

	/**
	 * 内部护栏:未加载时抛错,避免在 null session 上误操作。
	 *
	 * @returns 当前 session 引用(非 null)。
	 * @throws 'Session not loaded. Call load() first.'。
	 */
	private requireSession(): Session {
		if (!this.session) throw new Error('Session not loaded. Call load() first.');
		return this.session;
	}
}
