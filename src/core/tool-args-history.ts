/**
 * @file src/core/tool-args-history.ts
 * @description 将失败工具协议节点投影成不含原始参数的模型说明
 * @module core/tool-args-history
 * @depends ports/llm, core/tool-args
 */
import type { ChatMessage } from '../ports/llm';
import { getToolArgsIssue,formatToolArgsModelError } from './tool-args';

/**
 * 创建出站历史副本，保留失败调用正文与思考，移除其工具协议和对应结果。
 *
 * @param messages - 原始会话消息，只读且不回写持久层
 * @returns 幂等的模型出站消息序列，正常调用配对保持原样
 * @example
 *   const safeHistory = projectToolArgsFailures(session.messages);
 */
export function projectToolArgsFailures(messages: readonly ChatMessage[]): ChatMessage[] {
	const out: ChatMessage[] = [];
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		const issue = m.role === 'assistant' && m.toolCallId && getToolArgsIssue(m.toolArgs ?? {}, m.toolArgsIssue);
		if (!issue) {
			out.push(m);
			continue;
		}
		// 供应商可跨步复用 ID，只跳过当前调用紧随的配对结果。
		const result = messages[i + 1];
		if (result?.role === 'tool' && result.toolCallId === m.toolCallId) i++;
		const { toolCallId: _id, toolName, toolArgs: _args, toolArgsIssue: _issue, ...rest } = m;
		const feedback=`[工具调用未执行] ${formatToolArgsModelError(toolName??'unknown',issue)}`;
		out.push({ ...rest, content: [m.content, feedback].filter(Boolean).join('\n') });
	}
	return out;
}
