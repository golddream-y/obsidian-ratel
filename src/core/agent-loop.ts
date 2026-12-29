/**
 * @file src/core/agent-loop.ts
 * @description Agent Loop — 主控循环,负责调度 LLM、工具调用、Hook 钩子,产出 AgentEvent 流。
 * @module core/agent-loop
 * @depends ../types, ../ports/llm, ./context-manager, ./tool-registry, ./hooks
 */

import type { UserChatRequest, AgentEvent } from '../types';
import type { LLMClient, ToolCall, ChatMessage } from '../ports/llm';
import type { ContextManager } from './context-manager';
import type { RunTools, ToolRegistry } from './tool-registry';
import type { HookRegistry } from './hooks';
import type { Intent } from './intent-classifier';
// 关键路径:Skill 激活/反激活后需重组 system prompt 的 skills 段 — 注入 Activator(Discovery 重组用)。
import type { SkillActivator } from '../skills/skill-activator';
import { devLogger } from '../logging/dev-logger';
import { isPromptTooLong } from './compact-project';
import { mapSearchResults } from './search-result-mapper';
import { isLikelyVisionApiError } from './vision-api-error';
import { shouldCarryShortOutline, CARRY_SYSTEM } from './turn-carry';
import {
	TOOL_DEADLINE_MS,
	isEmptyModelStep,
	shouldAppendWrapUp,
	shouldContinueEmptyStep,
	withToolDeadline,
} from './loop-stability';
import { tNow } from '../i18n';
import { getToolArgsIssue, formatToolArgsModelError } from './tool-args';
import { fitRequestBudget } from './request-budget';
import { projectToolArgsFailures } from './tool-args-history';
import { DEFAULT_CONTEXT_LENGTH_PRESET, presetToTokens } from '../ui/tokens/context-length-presets';
import { recordUsageCalibration, usageCalibrationRatio } from './usage-calibration';
import { staleAgentsDirs, touchedNotePaths } from '../tools/note-agents';

/**
 * Agent Loop 的默认最大步数上限,防止工具调用陷入死循环。
 *
 * 经验值:读 30+ 文件做分析一般需要 15-30 步(1 glob/list + N read + 分析 + write),
 * 50 步足够覆盖大部分场景,同时仍然能防止无限循环。
 *
 * 调用方可通过 `agentLoop()` 的 `maxSteps` 参数覆盖此值(见 ADR-004)。
 */
const DEFAULT_MAX_STEPS = 50;

/**
 * 截断提示文本 — 当回复因步数上限或 max_tokens 被截断时,追加到助手消息末尾。
 */
const TRUNCATION_NOTICE = '\n\n---\n⚠️ **回复因长度限制被截断。** 可以发送「继续」让模型接着输出。';

/**
 * 出站副本里把最后一条 user 换成引导文 — transcript 仍是用户原文。
 *
 * @param messages - toMessages() 投影(含 system)
 * @param overlay - 本轮给模型的正文;空则原样返回
 */
export function overlayLastUserContent(
	messages: ChatMessage[],
	overlay: string | undefined,
): ChatMessage[] {
	const text = overlay?.trim();
	if (!text) return messages;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]!.role === 'user') {
			const copy = messages.slice();
			copy[i] = { ...messages[i]!, content: text };
			return copy;
		}
	}
	return messages;
}

/**
 * Agent 主循环:驱动一次完整的"用户消息 → LLM 流式回复 → 工具调用 → LLM 续传"流程。
 *
 * 设计要点:
 * - 整个循环放在 `try / finally` 中,确保任意一步抛错或正常结束时都会:
 *   1. 发出 `message.end` 事件(带上 token 统计)
 *   2. 把当前 session 持久化(由 ContextManager.save 处理)
 * - 单步内部再嵌套一层 `try / catch`,把 LLM 流错误和工具执行错误分别转成 `error` 事件,
 *   避免异常逃逸到外层 try,影响 session 保存与 message.end 事件。
 * - 工具执行前经权限门控 → pre-tool-use hooks → execute → post-tool-use / post-tool-failure。
 * - 取消机制:传入 `AbortSignal` 后,每轮循环开始前检查 `aborted` 状态,中止时 yield error 并 break。
 * - 支持一轮内多个工具调用(并行/批量场景):收集全部 toolCall delta 后逐个执行,结果逐条入库。
 * - 截断检测:
 *   - MAX_STEPS 命中时,在 assistant 消息末尾追加一句步数用完,不再同时发出 error。
 *   - finishReason === 'length' 时,yield error 事件,追加截断提示,但继续循环(给模型续传机会)。
 *
 * @param req - 用户消息请求(含 sessionId 与 message)
 * @param ctx - 上下文管理器,负责 session 加载/保存与消息累积
 * @param llm - LLM 客户端,产生 ChatDelta 流
 * @param tools - 工具注册表,提供 LLM 可调用的工具列表与执行能力
 * @param hooks - 钩子注册表,提供工具调用前后的治理点
 * @param signal - 可选的 AbortSignal,用于取消循环
 * @param intentClassifier - 可选的意图分类函数,判断用户消息是否需要 RAG 工作流。未传时默认 'direct'(向后兼容)
 * @param toolPermissionCheck - 可选的工具权限检查回调
 * @param maxSteps - 可选的最大步数上限,默认 50(见 ADR-004)
 * @param skillActivator - 可选的 Skill 激活器,用于 activate_skill / deactivate_skill 执行后重组 system prompt 的 skills 段
 * @param skipAddUserMessage - 为 true 时不追加 user 消息(压缩重试时 transcript 已含该句)
 * @param attachmentStore - 可选附件存储(S-VISION v1.3),出站前把消息里的附件引用解析回 base64;未注入时原样直通
 * @param scoped - 生命周期与本轮一致的工具，材料仅参与本轮模型请求
 * @returns AgentEvent 异步可迭代流
 * @throws 不会向上抛错 — 内部错误一律转 `error` 事件
 * @example
 *   const controller = new AbortController();
 *   for await (const event of agentLoop(req, ctx, llm, tools, hooks, controller.signal)) {
 *     ui.emit(event);
 *   }
 */
export async function* agentLoop(
	req: UserChatRequest,
	ctx: ContextManager,
	llm: LLMClient,
	tools: ToolRegistry,
	hooks: HookRegistry,
	signal?: AbortSignal,
	intentClassifier?: (message: string) => Promise<Intent>,
	toolPermissionCheck?: (toolCall: ToolCall) => Promise<void>,
	maxSteps?: number,
	// 关键路径:Skill 激活/反激活后需重组 system prompt — 注入 Activator(Discovery 重组用)。
	skillActivator?: SkillActivator,
	skipAddUserMessage?: boolean,
	attachmentStore?: {
		load(sessionId: string, id: string): Promise<{ mimeType: string; base64: string } | null>;
	},
	scoped?: RunTools,
): AsyncIterable<AgentEvent> {
	// 关键路径:maxSteps 可配置(见 ADR-004),未传时降级默认值 50。
	const effectiveMaxSteps = maxSteps ?? DEFAULT_MAX_STEPS;
	const onBreadcrumb = req.onBreadcrumb;
	// 请求用量在每次出站时重置，计费字段继续跨步累加。
	let lastUsage: { promptTokens: number; completionTokens: number } | undefined;
	let stepPromptTokensSum: number | undefined;
	let stepCompletionTokensSum: number | undefined;
	let completed = false;
	let localHandoff = false;
	const temporaryTools = new Map(scoped?.tools.map(tool => [tool.definition.name, tool]));
	if (scoped) tools = tools.fork(scoped.tools);
	let usedTemporary = false;
	// 加载或初始化 session,然后把用户消息压入上下文。
	await ctx.load(req.sessionId);
	// 关键路径(S-CHAT-TIME):load 后、addUser 前刷新 env — 间隔行基于上一轮 user,不含本轮
	ctx.refreshEnvContext(new Date(), skipAddUserMessage ? { excludeLatestUser: true } : undefined);
	onBreadcrumb?.('loop.load', ctx.getTranscript().length);
	if (skillActivator) {
		// 关键路径(S-SR-LAYERING):传当前提问做相关性排序,与 main.ask() 注入路径行为一致。
		ctx.setSkillsContext(skillActivator.composeDiscovery(ctx.getOverrides(), req.message), '');
	}
	// 校验需要等待附件加载。首次派发前只构造临时消息，避免下一轮从历史读出被拦下的正文和附件。
	let pendingUser: ChatMessage | undefined = req.resolveReferences && !skipAddUserMessage
		? { role: 'user', content: req.message, attachments: req.attachments }
		: undefined;
	let pendingSave: Promise<void> | undefined;
	if (!skipAddUserMessage && !pendingUser) {
		ctx.addUserMessage(req.message, req.attachments);
		// 关键路径:渲染进程可能在本轮工具执行中被杀掉。用户句先落盘,新会话才不会整场消失。
		await ctx.save();
	}

	// 关键路径:意图分类,判断是否需要 RAG 工作流。无 classifier 时降级 direct(向后兼容)。
	// 关键路径:分类器异常时静默降级 rag(与 classifyIntent 自身降级方向一致,宁可多搜不漏),
	// 不向上抛错以遵守 agentLoop 的 @throws 契约(message.end 与 save 仍由 finally 保证)。
	// 关键路径:已 abort 时跳过分类器 — 分类本身会打 LLM,点停止后不应再发请求。
	let intent: Intent = 'direct';
	if (intentClassifier && !signal?.aborted && !req.resolveReferences) {
		try {
			intent = await intentClassifier(req.message);
		} catch {
			if (signal?.aborted) {
				intent = 'direct';
			} else {
				// 关键路径:分类失败降级 rag,保证主流程继续(search_vault 仍可工作)
				intent = 'rag';
			}
		}
	}

	onBreadcrumb?.('loop.classify');

	try {
		let loopExitedViaBreak = false;
		// 关键路径:本轮用户消息内是否已成功写笔记 — 成功后不再触发短正文续写。
		let wroteNote = false;
		// 关键路径:每轮用户消息最多续写一次。
		let alreadyCarried = false;
		// 关键路径:下一步 llm.chat 出站副本末尾追加 CARRY_SYSTEM,不写入 session。
		let appendCarrySystemOnNextChat = false;
		let sawTool = false;
		let emptyContinued = false;
		let appendEmptyStepOnNextChat = false;

		// 单步循环:每轮产生一段 assistant 回复 + 零到多次工具调用。
		for (let step = 0; step < effectiveMaxSteps; step++) {
			// 关键路径:每轮开始前检查取消信号,中止时 yield error 并退出循环。
			if (signal?.aborted) {
				yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
				loopExitedViaBreak = true;
				break;
			}

			yield { type: 'message.start', payload: { role: 'assistant' as const } };

			let accumulatedText = '';
			// 关键路径:thinking 模式下 tool 轮必须把本轮 reasoning 全文写入 session 并回传 API
			let accumulatedReasoning = '';
			const toolCalls: ToolCall[] = [];
			let finishReason: string | null = null;
			let streamAborted = false;
			let omittedGuidance: ReadonlySet<NonNullable<ChatMessage['noteAgents']>> | undefined;

			try {
				// 让 LLM 流式产出;逐步把 text 投递给 UI,toolCall 全部收集(支持一轮多工具)。
				// 关键路径:signal 穿透到 HTTP 层 — abort 时销毁 socket,首字节 pending 期也能立即停止
				// 关键路径(S-VISION v1.3):出站前把引用解析回 base64 —— 仅内存瞬态副本,
				// session 内消息保持 KB 级引用不被污染;store 未注入时原样直通。
				let sawFirstDelta = false;
				// 取同一份工具清单，确保问答指引也能看到当前会话临时提供的能力。
				const definitions = tools.definitions();
				let chatMessages = overlayLastUserContent(
					await ctx.toMessagesResolved(attachmentStore, intent, pendingUser, scoped ? definitions : undefined),
					req.modelMessage,
				);
				if (appendCarrySystemOnNextChat) {
					chatMessages = [...chatMessages, { role: 'system', content: CARRY_SYSTEM }];
					appendCarrySystemOnNextChat = false;
				}
				if (appendEmptyStepOnNextChat) {
					chatMessages = [...chatMessages, { role: 'system', content: tNow('loop.emptyStep') }];
					appendEmptyStepOnNextChat = false;
				}
				if (shouldAppendWrapUp(step, effectiveMaxSteps)) {
					chatMessages = [...chatMessages, { role: 'system', content: tNow('loop.wrapUp') }];
				}
				// 授权引用必须在最后一次界面让出后才解析，校验与派发之间不能再 yield。
				if (req.resolveReferences) yield { type: 'message.request', payload: { step } };
				lastUsage = undefined;
				// 引用不能跟随记忆、意图分类或附件保存提前外发。多步调用逐次复查。
				if (req.resolveReferences) {
					const references = await req.resolveReferences().catch(() => undefined);
					if (!references || signal?.aborted) {
						localHandoff = true;
						yield { type: 'error', payload: { code: signal?.aborted ? 'CANCELLED' : 'LLM_ERROR', message: tNow('knowledge.expired') } };
						loopExitedViaBreak = true;
						break;
					}
					chatMessages = overlayLastUserContent(chatMessages, req.message + '\n\n' + references);
				}
				// 每个工具步骤都检查最终请求，包括工具定义、图片、临时材料与续写提示。
				const budget = fitRequestBudget(projectToolArgsFailures(chatMessages), definitions,
					req.contextWindow ?? presetToTokens(DEFAULT_CONTEXT_LENGTH_PRESET),
					usageCalibrationRatio(ctx.sessionId), ctx.toolGuidance);
				if (!budget.fits) {
					localHandoff = !!pendingUser;
					// 本地裁剪已用尽，不能进入服务端首步溢出的压缩重试分支。
					yield { type: 'error', payload: { code: 'CONTEXT_BUDGET', message: tNow('loop.contextBudget') } };
					loopExitedViaBreak = true;
					break;
				}
				chatMessages = budget.messages;
				omittedGuidance = budget.omittedGuidance;
				if (!req.resolveReferences) {
					yield { type: 'message.request', payload: { step, estimatedTokens: budget.estimated } };
				}
				if (usedTemporary && scoped && (!await scoped.check().catch(() => false) || signal?.aborted)) {
					yield { type:'error', payload:{code:signal?.aborted ? 'CANCELLED':'LLM_ERROR',message:tNow('knowledge.expired')} };
					loopExitedViaBreak = true;
					break;
				}
				if (signal?.aborted) {
					yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
					loopExitedViaBreak = true;
					break;
				}
				if (pendingUser) {
					ctx.addUserMessage(req.message, req.attachments);
					pendingUser = undefined;
					// 校验通过才提交原稿。不在校验与请求之间等待磁盘。
					pendingSave = ctx.save().catch(() => devLogger.warn('agent', '引用消息首次保存失败，将在本轮结束时重试'));
				}
				if (req.resolveReferences) req.onReferencesDispatched?.(budget.estimated);
				onBreadcrumb?.('llm.request', step);
				const stream = llm.chat({
					messages: chatMessages,
					...(usedTemporary && {singleAttempt:true}),
					tools: definitions,
					signal,
					onRetryWait: req.onRetryWait,
				});

				for await (const delta of stream) {
					if (pendingSave) {
						await pendingSave;
						pendingSave = undefined;
					}
					// 关键路径:流式输出期间也检查取消信号,及时停止。
					if (signal?.aborted) {
						streamAborted = true;
						break;
					}
					if (!sawFirstDelta && (delta.text || delta.reasoning || delta.toolCall)) {
						sawFirstDelta = true;
						onBreadcrumb?.('llm.first-delta', step);
					}
					if (delta.text) {
						accumulatedText += delta.text;
						yield { type: 'message.delta', payload: { text: delta.text } };
					}
					// 关键路径:透传思考过程为 message.delta.reasoning,并累积供入库回传
					if (delta.reasoning) {
						accumulatedReasoning += delta.reasoning;
						yield { type: 'message.delta', payload: { text: '', reasoning: delta.reasoning } };
					}
					if (delta.toolCall) {
						toolCalls.push(delta.toolCall);
					}
					if (delta.finishReason) {
						finishReason = delta.finishReason;
					}
					// 关键路径:捕获 API 真值 token,finally 阶段 yield
					if (delta.usage) {
						stepPromptTokensSum = (stepPromptTokensSum ?? 0) + delta.usage.promptTokens;
						stepCompletionTokensSum = (stepCompletionTokensSum ?? 0) + delta.usage.completionTokens;
						lastUsage = delta.usage;
						recordUsageCalibration(
							ctx.sessionId,
							budget.measured,
							delta.usage.promptTokens,
						);
					}
				}
			} catch (err) {
				// 关键路径:abort 销毁 socket 抛出的错走取消语义(已有部分文本入库),不当 LLM_ERROR 展示
				if (signal?.aborted) {
					ctx.addAssistantMessage(accumulatedText, accumulatedReasoning || undefined);
					yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
					loopExitedViaBreak = true;
					break;
				}
				// 端点可能把请求原文带入错误体，不能写入事件、历史或下一轮上下文。
				const message = usedTemporary ? tNow('loop.privateRequestFailed') : err instanceof Error ? err.message : String(err);
				if (
					req.attachments &&
					req.attachments.length > 0 &&
					isLikelyVisionApiError(message)
				) {
					yield { type: 'error', payload: { code: 'VISION_UNSUPPORTED', message } };
					ctx.addAssistantMessage(accumulatedText || `Error: ${message}`, accumulatedReasoning || undefined);
					loopExitedViaBreak = true;
					break;
				}
				// 关键路径:首轮 LLM 尚未产出工具调用时上下文过长 → 交给 ask 压缩重试,不写 Error assistant。
				if (isPromptTooLong(err) && step === 0 && toolCalls.length === 0) {
					yield { type: 'error', payload: { code: 'CONTEXT_OVERFLOW', message } };
					loopExitedViaBreak = true;
					break;
				}
				// LLM 流中途中断(网络、超时、限流):转 error 事件,把已收到的部分文本作为一条 assistant 消息入库,
				// 然后跳出本轮循环,进入 finally 收尾。
				yield { type: 'error', payload: { code: 'LLM_ERROR', message } };
				ctx.addAssistantMessage(accumulatedText || `Error: ${message}`, accumulatedReasoning || undefined);
				loopExitedViaBreak = true;
				break;
			}

			// 关键路径:流式输出被取消时,把已收到的文本存入 session 后退出。
			if (signal?.aborted || streamAborted) {
				yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
				ctx.addAssistantMessage(accumulatedText, accumulatedReasoning || undefined);
				loopExitedViaBreak = true;
				break;
			}

			// 关键路径:检测 max_tokens 截断。finishReason === 'length' 表示模型输出被 token 上限切断,
			// 此时 accumulatedText 可能不完整,且 toolCalls 中不可解析的参数已在适配器层标记独立失败证据。
			// 策略:追加截断提示入库,并 yield error 让 UI 显示警告;如果有工具调用仍执行,否则 break。
			if (finishReason === 'length') {
				devLogger.warn('agent', `LLM 输出被 max_tokens 截断 (step=${step}),已输出 ${accumulatedText.length} 字符`);
				accumulatedText += TRUNCATION_NOTICE;
				yield { type: 'message.delta', payload: { text: TRUNCATION_NOTICE } };
				// 若截断时无工具调用,通知用户并结束。
				if (toolCalls.length === 0) {
					yield {
						type: 'error',
						payload: {
							code: 'LLM_ERROR',
							message: '模型输出长度达到上限被截断。发送「继续」可让模型接着输出。',
						},
					};
					ctx.addAssistantMessage(accumulatedText, accumulatedReasoning || undefined);
					loopExitedViaBreak = true;
					break;
				}
				// 有工具调用 → 合法参数继续执行，非法参数由下方门控拒绝，然后让下一轮 LLM 续传。
			}

			// 无 toolCall → 纯文本收笔;短正文且思考更长时同一轮再请求一次(见 turn-carry)。
			if (toolCalls.length === 0) {
				if (shouldContinueEmptyStep({
					step,
					sawTool,
					alreadyContinued: emptyContinued,
					text: accumulatedText,
					reasoning: accumulatedReasoning,
					toolCallCount: 0,
				})) {
					emptyContinued = true;
					appendEmptyStepOnNextChat = true;
					continue;
				}
				// 修复:第一步就空不再续请求,但必须让用户看见,不能存一条空助手消息后显示就绪。
				// 后面的空步仍走原收束,避免短回答的续写被这句话盖掉。
				if (step === 0 && !sawTool && isEmptyModelStep(accumulatedText, accumulatedReasoning, 0)) {
					const notice = tNow('loop.emptyReply');
					yield { type: 'message.delta', payload: { text: notice } };
					ctx.addAssistantMessage(notice);
					loopExitedViaBreak = true;
					break;
				}
				ctx.addAssistantMessage(accumulatedText, accumulatedReasoning || undefined);
				// 关键路径:仅正常停笔(null/stop)才续写;tool_calls 等其它 finishReason 不推。
				const finishOk = finishReason === null || finishReason === 'stop';
				if (
					finishOk &&
					shouldCarryShortOutline({
						visibleChars: [...accumulatedText].length,
						reasoningChars: [...accumulatedReasoning].length,
						wroteNote,
						alreadyCarried,
					})
				) {
					alreadyCarried = true;
					appendCarrySystemOnNextChat = true;
					continue;
				}
				completed = finishOk && accumulatedText.trim() !== '';
				loopExitedViaBreak = true;
				break;
			}

			// 批次以追加位置标识，避免供应商在不同步骤复用 toolCallId 时误合并。
			const batchId = 'step:' + ctx.getTranscript().length;
			const turnReasoning = accumulatedReasoning || undefined;
			sawTool = true;

			// 关键路径:一轮内逐个执行工具调用(对 UI 展示为逐条 tool.call/tool.result),
			// 每个工具独立过权限门控与钩子,单个失败不阻断其他工具。
			for (const tc of toolCalls) {
				const scopedTool = temporaryTools.get(tc.name);
				const temporary = !!scopedTool;
				const pathHint = temporary ? undefined : ['path', 'file', 'note', 'filePath']
					.map((key) => tc.args[key])
					.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
				onBreadcrumb?.('loop.tool', pathHint ? `${step}:${tc.name}:${pathHint}` : `${step}:${tc.name}`);
				if (signal?.aborted) {
					yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
					loopExitedViaBreak = true;
					break;
				}
				const argsIssue = getToolArgsIssue(tc.args, tc.argsIssue);
				const checkedCall = { ...tc, argsIssue };
				// 工具卡片和后台事件缓存只需要名称与状态，取证内容和报告草稿只交给本轮模型。
				yield { type:'tool.call', payload:{name:tc.name,args:temporary ? {} : tc.args,argsIssue:temporary ? undefined : argsIssue} };

				// 修复:非法参数必须先拒绝，不能进入权限、钩子或任何工具副作用。
				if (argsIssue) {
					const message = temporary ? tNow('notice.toolRejected') : formatToolArgsModelError(tc.name, argsIssue);
					yield { type: 'tool.result', payload: { name: tc.name, result: `Error: ${message}`, argsIssue:temporary ? undefined : argsIssue } };
					ctx.addAssistantToolCall(checkedCall, accumulatedText, turnReasoning, temporary, batchId);
					ctx.addToolResult(tc.id, `Error: ${message}`);
					accumulatedText = '';
					continue;
				}

				// 权限门控(信任模式/用户确认)
				if (toolPermissionCheck) {
					try {
						await toolPermissionCheck(tc);
					} catch (err) {
						const message = temporary ? tNow('notice.toolRejected') : err instanceof Error ? err.message : String(err);
						yield { type: 'error', payload: { code: 'TOOL_DENIED', message } };
						ctx.addAssistantToolCall(checkedCall, accumulatedText, turnReasoning, temporary, batchId);
						ctx.addToolResult(tc.id, `Error: ${message}`);
						accumulatedText = '';
						continue;
					}
				}

				// pre-tool-use 钩子
				const preDecision = await hooks.run('pre-tool-use', tc);
				if (!preDecision.allowed) {
					const message = temporary ? tNow('notice.toolRejected') : `工具调用被拒绝: ${preDecision.reason ?? '未知原因'}`;
					yield { type: 'error', payload: { code: 'TOOL_DENIED', message } };
					ctx.addAssistantToolCall(checkedCall, accumulatedText, turnReasoning, temporary, batchId);
					ctx.addToolResult(tc.id, `Error: ${message}`);
					accumulatedText = '';
					continue;
				}

				const touched = touchedNotePaths(tc);
				let block: { dirs: string[]; text: string } | undefined;
				if (!signal?.aborted) {
					block = await ctx.loadNoteAgents(touched, omittedGuidance);
				}
				if (signal?.aborted) {
					yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
					loopExitedViaBreak = true;
					break;
				}

				let result: unknown;
				let toolFailed = false;
				try {
					if (temporary) usedTemporary = true;
					result = await withToolDeadline(
						tools.execute(tc, { sessionId: req.sessionId }),
						scopedTool?.timeoutMs ?? TOOL_DEADLINE_MS,
						signal,
						tNow('loop.toolTimeout'),
					);
				} catch (err) {
					const rawCode = (err as Error & { code?: string }).code;
					if (temporary && rawCode === 'TOOL_TIMEOUT') scoped?.close();
					if (rawCode === 'CANCELLED' || signal?.aborted) {
						yield { type: 'error', payload: { code: 'CANCELLED', message: '用户取消' } };
						loopExitedViaBreak = true;
						break;
					}
					toolFailed = true;
					const message = err instanceof Error ? err.message : String(err);
					const code = rawCode === 'INDEX_NOT_READY' ? rawCode : 'TOOL_ERROR';
					yield { type: 'error', payload: { code, message } };
					result = `Error: ${message}`;
					await hooks.runVoid('post-tool-failure', tc);
				}
				if (typeof result === 'string' && result.startsWith('Error:')) {
					toolFailed = true;
				}

				const visibleResult = temporary && !toolFailed ? {temporary:true} : result;
				yield { type:'tool.result', payload:{name:tc.name,result:visibleResult,argsIssue} };

				// 关键路径:activate/deactivate 后只刷新 Discovery(ADR-012:指令已在 messages)。
				if (
					skillActivator &&
					(tc.name === 'activate_skill' || tc.name === 'deactivate_skill') &&
					!toolFailed
				) {
					const overrides = ctx.getOverrides();
					// 关键路径(S-SR-LAYERING):与回合入口注入路径一致传 req.message,
					// 避免刷新后相关 skill 因无 query 排序掉出前 50 截断窗口。
					const discovery = skillActivator.composeDiscovery(overrides, req.message);
					ctx.setSkillsContext(discovery, '');
				}

				// 关键路径:search_vault 返回后用 mapSearchResults 扁平化(逻辑外迁到 search-result-mapper)
				// 成功但不可 map(空/无 path)时也清空 UI 与注入,避免同回合旧来源残留
				if (tc.name === 'search_vault' && !toolFailed) {
					const mapped = mapSearchResults(result);
					if (mapped) {
						yield { type: 'search.result', payload: mapped };
						try {
							// 关键路径:保持 mapped.results 原序,传入真实 index 与 tool/UI 对齐
							ctx.replaceSearchIndexBlock(
								mapped.results.map((r) => ({
									path: r.path,
									content: '',
									index: r.index,
								})),
							);
						} catch (err) {
							devLogger.warn('agent', 'search 索引注入失败', err);
						}
					} else {
						yield {
							type: 'search.result',
							payload: { results: [], reranked: false },
						};
						try {
							ctx.replaceSearchIndexBlock([]);
						} catch (err) {
							devLogger.warn('agent', 'search 索引清空失败', err);
						}
					}
				}

				// 写后钩子:与 pre-tool-use 对称(仅成功时)。
				if (!toolFailed) {
					await hooks.runVoid('post-tool-use', tc);
					if (
						tc.name === 'write_note' ||
						tc.name === 'edit_note' ||
						tc.name === 'append_note'
					) {
						wroteNote = true;
					}
				}

				// 把 assistant tool call + 工具结果写回 session。
				// 第一个工具携带 accumulatedText(模型在工具调用前的文本),后续工具 text 为空,
				// 避免在上下文中重复插入相同文本。
				// 安全路径:turnReasoning 整轮复用,满足 thinking 模式 tool 轮回传契约。
				ctx.addAssistantToolCall(checkedCall, accumulatedText, turnReasoning, temporary, batchId);
				const stale = toolFailed ? undefined : staleAgentsDirs(touched);
				ctx.addToolResult(tc.id, JSON.stringify(result), {
					...(block ? { noteAgents: block } : {}),
					...(stale && stale.length > 0 ? { noteAgentsStale: stale } : {}),
				}, temporary);
				accumulatedText = '';
			}

			if (loopExitedViaBreak) break;

			// 截断后执行完工具,继续下一轮让 LLM 续传(不 break)。
		}

		// 关键路径:for 循环通过 break 退出时 loopExitedViaBreak=true(正常结束、错误、取消都已处理),
		// 只有 for 条件失败(step >= MAX_STEPS)时才会走到这里,说明步数上限被命中。
		// 此时模型在最后一步执行了工具但没机会产出最终回答(用户看到的"跑到一半停了")。
		if (!loopExitedViaBreak) {
			devLogger.warn('agent', `Agent Loop 达到 maxSteps=${effectiveMaxSteps} 上限,强制结束`);
			const notice = `\n\n${tNow('loop.stepLimit')}`;
			yield { type: 'message.delta', payload: { text: notice } };
			ctx.addAssistantMessage(notice);
		}
	} finally {
		if (scoped) ctx.clearTemporaryTools();
		// 关键路径:先落盘再 message.end,避免 UI 在 end 上立刻 get/upsert 标题时读到未保存快照并覆盖正文。
		if (pendingSave) await pendingSave;
		if (!pendingUser) await ctx.save();
		yield {
			type: 'message.end',
			payload: {
				tokens: ctx.tokenCount(),
				completed,
				...(localHandoff || pendingUser ? { localHandoff: true } : {}),
				promptTokens: lastUsage?.promptTokens,
				completionTokens: lastUsage?.completionTokens,
				stepPromptTokens: stepPromptTokensSum,
				stepCompletionTokens: stepCompletionTokensSum,
			},
		};
	}
}
