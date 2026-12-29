/**
 * @file src/core/compact-project.ts
 * @description 上下文投影 — microcompact、全量摘要 head、PTL 检测与自动压断路器
 * @module core/compact-project
 * @depends ports/llm, ports/persistence, tool-message-align
 */

import type { ChatMessage } from '../ports/llm';
import type { CompactMarker } from '../ports/persistence';
import { sanitizeToolMessageOrder } from './tool-message-align';
import { dedupeToolReasoning } from './tool-batches';

/** 保留最近 N 条 tool 结果不折叠 */
export const KEEP_RECENT_TOOL_RESULTS = 5;
/** 摘要区间最多注入的读笔记路径数 */
export const MAX_RESTORED_NOTE_PATHS = 5;
/** 自动压缩触发阈值(上下文占用百分比) */
export const AUTO_COMPACT_THRESHOLD_PCT = 85;
/** 连续失败次数达此值则断路 */
export const AUTO_COMPACT_CIRCUIT_LIMIT = 3;
/** 投影 tail 过短时不做全量摘要 */
export const MIN_TRANSCRIPT_TO_COMPACT = 3;
/** 全量摘要 system 消息前缀 */
export const COMPACT_SUMMARY_PREFIX = '[compact 摘要]\n';

/**
 * 写工具正文字段登记表 — 工具名 → 成功落库后上送时可移出的参数字段。
 *
 * 关键路径:S-COMPACT-V3 R2。新增写工具必须在此登记正文字段,
 * 否则旧轮正文会每轮全量回传且计入 measureOutbound。
 * 不挂进 ToolDefinition:那是发往模型的 schema,不混入客户端元数据。
 */
export const WRITE_BODY_FIELDS_BY_TOOL = {
	write_note: ['content'],
	append_note: ['content'],
	edit_note: ['old_string', 'new_string'],
	apply_patch: ['patch'],
} as const satisfies Record<string, readonly string[]>;

const WRITE_TOOLS = new Set<string>(Object.keys(WRITE_BODY_FIELDS_BY_TOOL));
/** 登记表的宽类型视图:供运行时按任意 toolName 字符串查表,未登记时为 undefined */
const WRITE_BODY_FIELDS_VIEW: Record<string, readonly string[] | undefined> =
	WRITE_BODY_FIELDS_BY_TOOL;

/** 可 microcompact 的工具名 */
export const FOLDABLE_TOOL_NAMES = new Set([
	'search_vault',
	'grep',
	'glob',
	'list_files',
	'search_memory',
]);

/** 投影结果:head 为摘要 system,tail 为 microcompact 后的原文窗口 */
export interface ProjectedTranscript {
	head: ChatMessage[];
	tail: ChatMessage[];
}

const PTL_PATTERN = /prompt too long|context length|maximum context|上下文过长|too many tokens/i;

/**
 * 从 tool 消息下标向前找配对 assistant,取 toolName / toolArgs。
 *
 * @param messages - 完整消息序列
 * @param toolIndex - role=tool 的下标
 * @returns 工具元数据;找不到配对则 null
 */
export function resolveToolMeta(
	messages: ChatMessage[],
	toolIndex: number,
): { name: string; args: Record<string, unknown> } | null {
	const tool = messages[toolIndex];
	if (!tool || tool.role !== 'tool' || !tool.toolCallId) return null;
	const id = tool.toolCallId;
	for (let i = toolIndex - 1; i >= 0; i--) {
		const prev = messages[i]!;
		if (prev.role === 'tool') continue;
		if (prev.role === 'assistant' && prev.toolCallId === id && prev.toolName) {
			return { name: prev.toolName, args: prev.toolArgs ?? {} };
		}
		return null;
	}
	return null;
}

/**
 * 生成折叠后的 tool 占位正文(面向模型,不走 i18n)。
 *
 * @param name - 工具名
 * @param args - 工具参数
 * @param chars - 折叠前 content.length
 */
export function formatCompactedPlaceholder(
	name: string,
	args: Record<string, unknown>,
	chars: number,
): string {
	const path = args.path;
	const pathPart =
		typeof path === 'string' && path.trim() ? ` path=${path.trim()}` : '';
	return `[compacted] ${name}${pathPart} chars=${chars}`;
}

/**
 * 对 tool 结果做 microcompact — 旧的可折叠工具正文换占位,不改其它字段。
 *
 * @param messages - 待处理消息(浅拷贝输出)
 * @param keepRecent - 保留最近几条 tool 不折叠,默认 KEEP_RECENT_TOOL_RESULTS
 */
export function microcompactMessages(
	messages: ChatMessage[],
	keepRecent = KEEP_RECENT_TOOL_RESULTS,
): ChatMessage[] {
	const out = messages.map((m) => ({ ...m }));
	const toolIndices: number[] = [];
	for (let i = 0; i < out.length; i++) {
		if (out[i]!.role === 'tool') toolIndices.push(i);
	}
	const foldCount = Math.max(0, toolIndices.length - keepRecent);
	const toFold = toolIndices.slice(0, foldCount);
	for (const idx of toFold) {
		const msg = out[idx]!;
		if (msg.content.startsWith('Error:')) continue;
		const meta = resolveToolMeta(out, idx);
		if (!meta || !FOLDABLE_TOOL_NAMES.has(meta.name)) continue;
		const chars = msg.content.length;
		out[idx] = { ...msg, content: formatCompactedPlaceholder(meta.name, meta.args, chars) };
	}
	return out;
}

/**
 * 最后一条 user 消息的下标;无 user 则 -1。
 */
function findLastUserIndex(messages: ChatMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]!.role === 'user') return i;
	}
	return -1;
}

/**
 * 从 assistant 下标向后找配对 tool 结果。
 */
function resolveToolResultForward(
	messages: ChatMessage[],
	assistantIndex: number,
): ChatMessage | null {
	const asst = messages[assistantIndex];
	if (!asst || asst.role !== 'assistant' || !asst.toolCallId) return null;
	const id = asst.toolCallId;
	for (let i = assistantIndex + 1; i < messages.length; i++) {
		const next = messages[i]!;
		if (next.role === 'tool' && next.toolCallId === id) return next;
		if (next.role === 'user' || next.role === 'assistant') break;
	}
	return null;
}

/** 写入已成功落库(有 tool 结果且非 Error:) */
function isSuccessfulWrite(messages: ChatMessage[], assistantIndex: number): boolean {
	const asst = messages[assistantIndex];
	if (!asst || asst.role !== 'assistant' || !asst.toolName || !asst.toolCallId) return false;
	if (!WRITE_TOOLS.has(asst.toolName)) return false;
	const result = resolveToolResultForward(messages, assistantIndex);
	if (!result) return false;
	// 执行阶段的错误以 JSON 字符串保存，权限拒绝则是纯文本。
	return !result.content.startsWith('Error:') && !result.content.startsWith('"Error:');
}

/** 告知模型正文在库里。不放进 content，避免被原样写入。面向模型，不走 i18n。 */
const OFFLOAD_WRITE_NOTE = '正文已在笔记中，需要时用 read_note 读取。不要把占位标记写入 content。';

/**
 * 复制 assistant，只删该工具在登记表里声明的正文字段，保留 path 等短字段。
 *
 * @param msg - 已确认成功落库的写工具 assistant 消息
 * @returns 删除登记字段后的消息副本;工具未登记时原样返回(防御,isSuccessfulWrite 已挡)
 */
function stripWriteBody(msg: ChatMessage): ChatMessage {
	if (!msg.toolName) return msg;
	const bodyFields = WRITE_BODY_FIELDS_VIEW[msg.toolName];
	if (!bodyFields) return msg;
	const args = { ...(msg.toolArgs ?? {}) };
	for (const field of bodyFields) {
		delete args[field];
	}
	return { ...msg, toolArgs: args };
}

/**
 * 移出旧轮思考过程与已成功落库的写入参数 — 返回副本,不改事实源。
 *
 * @param messages - 待上送的消息序列
 */
export function offloadStalePayload(messages: ChatMessage[], nextTurn = false): ChatMessage[] {
	// 空闲时下一句尚未入库。以末尾为边界，让刚结束的一轮也按历史处理。
	const lastUser = nextTurn ? messages.length : findLastUserIndex(messages);

	const successfulWriteIndices: number[] = [];
	for (let i = 0; i < messages.length; i++) {
		if (isSuccessfulWrite(messages, i)) successfulWriteIndices.push(i);
	}

	let keepFullBodyIndex = -1;
	for (const idx of successfulWriteIndices) {
		if (idx > lastUser) keepFullBodyIndex = idx;
	}

	const offloadedResults = new Set<ChatMessage>();
	const out: ChatMessage[] = [];
	for (let i = 0; i < messages.length; i++) {
		const msg = messages[i]!;
		if (msg.role !== 'assistant') {
			out.push(msg);
			continue;
		}

		const stripReasoning = i < lastUser && msg.reasoning !== undefined;
		const offloadWrite =
			isSuccessfulWrite(messages, i) && i !== keepFullBodyIndex;

		if (!stripReasoning && !offloadWrite) {
			out.push(msg);
			continue;
		}

		let next: ChatMessage = msg;
		if (stripReasoning) {
			const { reasoning: _r, ...rest } = msg;
			next = rest;
		}
		if (offloadWrite) {
			next = stripWriteBody(next);
			const result = resolveToolResultForward(messages, i);
			if (result) offloadedResults.add(result);
		}
		out.push(next);
	}
	if (offloadedResults.size === 0) return out;
	return out.map((msg) => {
		if (!offloadedResults.has(msg)) return msg;
		if (msg.content.includes(OFFLOAD_WRITE_NOTE)) return msg;
		return { ...msg, content: `${msg.content}\n${OFFLOAD_WRITE_NOTE}` };
	});
}

/**
 * 从区间内提取最近读过的笔记路径(近者优先、去重、最多 MAX_RESTORED_NOTE_PATHS)。
 *
 * @param messages - 完整消息序列
 * @param from - 起始下标(含)
 * @param toInclusive - 结束下标(含)
 */
export function extractRestoredNotePaths(
	messages: ChatMessage[],
	from: number,
	toInclusive: number,
): string[] {
	const seen = new Set<string>();
	const paths: string[] = [];
	for (let i = toInclusive; i >= from; i--) {
		const m = messages[i];
		if (!m || m.role !== 'assistant' || m.toolName !== 'read_note') continue;
		const path = m.toolArgs?.path;
		if (typeof path !== 'string' || !path.trim()) continue;
		const trimmed = path.trim();
		if (seen.has(trimmed)) continue;
		seen.add(trimmed);
		paths.push(trimmed);
		if (paths.length >= MAX_RESTORED_NOTE_PATHS) break;
	}
	return paths;
}

/**
 * 组装投影:最近 marker 摘要进 head,tail 从 afterIndex+1 起再 microcompact。
 *
 * @param messages - UI 事实源 messages
 * @param markers - 全量压缩标记;缺省则投影全文
 */
export function projectView(
	messages: ChatMessage[],
	markers: CompactMarker[] | undefined,
	nextTurn = false,
): ProjectedTranscript {
	const latest = markers?.at(-1);
	if (!latest) {
		return {
			head: [],
			tail: offloadStalePayload(
				dedupeToolReasoning(sanitizeToolMessageOrder(microcompactMessages(messages))), nextTurn,
			),
		};
	}
	const head: ChatMessage[] = [
		{
			role: 'system',
			content: COMPACT_SUMMARY_PREFIX + latest.summary,
		},
	];
	if (latest.restoredNotePaths.length > 0) {
		const lines = latest.restoredNotePaths.map((p) => `- ${p}`).join('\n');
		head.push({
			role: 'system',
			content: `最近读过的笔记（仅当上下文中没有该篇 read_note 全文时再读）:\n${lines}`,
		});
	}
	const tailSlice = messages.slice(latest.afterIndex + 1);
	const tail = offloadStalePayload(
		dedupeToolReasoning(sanitizeToolMessageOrder(microcompactMessages(tailSlice))), nextTurn,
	);
	return { head, tail };
}

/**
 * 判断 LLM 错误是否为上下文过长(413 / 文案匹配)。
 *
 * @param err - 捕获的 unknown 错误
 */
export function isPromptTooLong(err: unknown): boolean {
	if (typeof err === 'object' && err !== null && 'status' in err) {
		if (err.status === 413) return true;
	}
	const message =
		err instanceof Error
			? err.message
			: typeof err === 'object' && err !== null && 'message' in err
				? String(err.message)
				: String(err);
	return PTL_PATTERN.test(message);
}

/**
 * 是否应触发自动压缩。
 *
 * @param percentage - 上下文占用百分比
 * @param enabled - 设置开关
 * @param circuitOpen - 本会话断路器是否已开
 */
export function shouldAutoCompact(
	percentage: number,
	enabled: boolean,
	circuitOpen: boolean,
): boolean {
	return enabled && !circuitOpen && percentage >= AUTO_COMPACT_THRESHOLD_PCT;
}

/**
 * 自动压缩断路器 — 进程内 Map,连续失败达限则 open,succeed 清零。
 */
export class CompactCircuitBreaker {
	private readonly failures = new Map<string, number>();

	/**
	 * 记录一次 compact 失败。
	 *
	 * @param sessionId - 会话 id
	 */
	fail(sessionId: string): void {
		const n = (this.failures.get(sessionId) ?? 0) + 1;
		this.failures.set(sessionId, n);
	}

	/**
	 * compact 成功,清除失败计数。
	 *
	 * @param sessionId - 会话 id
	 */
	succeed(sessionId: string): void {
		this.failures.delete(sessionId);
	}

	/**
	 * 本会话是否已达断路阈值。
	 *
	 * @param sessionId - 会话 id
	 */
	isOpen(sessionId: string): boolean {
		return (this.failures.get(sessionId) ?? 0) >= AUTO_COMPACT_CIRCUIT_LIMIT;
	}
}
