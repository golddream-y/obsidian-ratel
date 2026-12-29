/**
 * @file src/core/tool-batches.ts
 * @description 还原同一步工具调用的批次，避免每个调用都重发该步思考。
 * @module core/tool-batches
 */
import type { ChatMessage } from '../ports/llm';

/** 启停技能的副作用可能插在同批工具的两对调用之间。 */
export function isSkillChange(m: ChatMessage | undefined): boolean {
	return m?.role === 'system' && (m.content.startsWith('[skill:') || m.content.startsWith('[skill-off:'));
}

/** 批次只能包含完整配对的调用，不能跨过单独的消息。 */
function isPair(messages: readonly ChatMessage[], i: number): boolean {
	const call = messages[i];
	const result = messages[i + 1];
	return call?.role === 'assistant' && !!call.toolCallId &&
		result?.role === 'tool' && call.toolCallId === result.toolCallId;
}

/**
 * 在出站副本中为同一批调用保留一份思考，保留逐条调用与结果，原始会话不变。
 * 旧版本将同一步思考复制给每个调用，仅第一条可能有正文。
 */
export function dedupeToolReasoning(messages: readonly ChatMessage[]): ChatMessage[] {
	const out = [...messages];
	for (let i = 0; i < messages.length; i++) {
		if (!isPair(messages, i)) continue;
		const first = messages[i]!;
		if (!first.toolBatchId && !first.reasoning) continue;
		const ids = new Set([first.toolCallId]);
		const batch = first.toolBatchId ?? `legacy:${i}:${first.toolCallId}`;
		let next = i + 2;
		for (; isPair(messages, next); next += 2) {
			const call = messages[next]!;
			if (call.toolBatchId !== first.toolBatchId || call.content || ids.has(call.toolCallId)) break;
			if ((!first.toolBatchId || call.reasoning) && call.reasoning !== first.reasoning) break;
			ids.add(call.toolCallId);
			if (!first.toolBatchId || call.reasoning) {
				const { reasoning: _duplicate, ...rest } = call;
				out[next] = { ...rest, toolBatchId: batch };
			}
		}
		if (next > i + 2 && !first.toolBatchId) out[i] = { ...first, toolBatchId: batch };
		i = next - 1;
	}
	return out;
}

type Step = { message: ChatMessage; calls?: ChatMessage[] };

/**
 * 将清理过错误参数的扁平历史还原为一次 assistant 和紧随的多个结果。
 * 批次中参数无效的调用已被投影成纯说明，将其并入本步正文，不回送错误参数。
 */
export function groupToolCalls(messages: readonly ChatMessage[]): Step[] {
	const steps: Step[] = [];
	for (let i = 0; i < messages.length; i++) {
		const first = messages[i]!;
		if (first.role !== 'assistant' || !first.toolBatchId) {
			steps.push({ message: first, calls: first.role === 'assistant' && first.toolCallId ? [first] : undefined });
			continue;
		}
		const calls: ChatMessage[] = [];
		const results: ChatMessage[] = [];
		const changes: ChatMessage[] = [];
		const ids = new Set<string>();
		const content: string[] = [];
		let next = i;
		while (next < messages.length) {
			// 只有显式的同批标识允许跨技能指令合并。原始会话的顺序不变。
			if (isSkillChange(messages[next])) {
				let after = next + 1;
				while (isSkillChange(messages[after])) after++;
				if (messages[after]?.toolBatchId !== first.toolBatchId) break;
				changes.push(...messages.slice(next, after));
				next = after;
			}
			const call = messages[next]!;
			if (call.role !== 'assistant' || call.toolBatchId !== first.toolBatchId) break;
			if (next > i && call.reasoning && call.reasoning !== first.reasoning) break;
			if (call.toolCallId) {
				if (!isPair(messages, next) || ids.has(call.toolCallId)) break;
				ids.add(call.toolCallId);
				calls.push(call);
				results.push(messages[++next]!);
			}
			if (call.content) content.push(call.content);
			next++;
		}
		if (next === i) {
			// 缺少对应结果的残缺记录沿用单条路径，不吞掉后续步骤。
			steps.push({ message: first, calls: [first] });
			continue;
		}
		steps.push({ message: { ...first, content: content.join('\n') }, calls });
		for (const result of results) steps.push({ message: result });
		for (const change of changes) steps.push({ message: change });
		i = next - 1;
	}
	return steps;
}
