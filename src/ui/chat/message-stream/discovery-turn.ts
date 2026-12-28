/**
 * @file src/ui/chat/message-stream/discovery-turn.ts
 * @description 把一次知识挖掘请求和回复放回发起时的聊天位置，仅供视图渲染
 * @module ui/chat/message-stream/discovery-turn
 * @depends ./types, ./new-message-id
 */
import { newMessageId } from './new-message-id';
import type { Message } from './types';

export interface DiscoveryTurn {
	priorUsers: number;
	prompt?: Message;
	reply: Message;
}

/**
 * 一次请求只分配一次锚点。模型工具交接时用户气泡已经存在，恢复保留的出处时也无需补写请求。
 * @param priorUsers 发起前已有的普通用户消息数
 * @param text 用户直接发送的分析请求
 * @returns 会话内可复用的临时气泡，回复内容由视图订阅
 */
export function createDiscoveryTurn(priorUsers: number, text?: string): DiscoveryTurn {
	// 仅保留出处的历史会话缺少原始时间，避免把重开时间误标成今天的消息。
	const createdAt = text === undefined ? undefined : Date.now();
	return {
		priorUsers,
		prompt: text ? { id: newMessageId(), role: 'user', segments: [{ type: 'text', text }], createdAt } : undefined,
		reply: { id: newMessageId(), role: 'assistant', segments: [], createdAt },
	};
}

/**
 * 修复: 后续消息应排在报告之后。切场还原会重建消息 ID、合并工具段并增删空回复，
 * 因此以普通用户回合数定位，不以易变的列表下标定位。无报告时直接复用原数组。
 * @param messages 普通聊天的 UI 消息
 * @param turn 当前会话内的临时消息
 * @returns 供列表与进度轨使用的消息，保留流式回复对象的引用
 */
export function projectDiscoveryTurn(messages: Message[], turn?: DiscoveryTurn): Message[] {
	if (!turn) return messages;
	let users = 0;
	const next = messages.findIndex(message => message.role === 'user' && users++ === turn.priorUsers);
	const projected = messages.slice();
	projected.splice(next < 0 ? messages.length : next, 0, ...(turn.prompt ? [turn.prompt, turn.reply] : [turn.reply]));
	return projected;
}
