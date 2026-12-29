/**
 * @file src/core/request-budget.ts
 * @description 每步请求发送前，以完整消息和工具定义核对输入预算。
 * @module core/request-budget
 * @depends core/context-budget, core/outbound-measure
 */

import type { ChatMessage } from '../ports/llm';
import { outputReserve } from './context-budget';
import { measureOutbound } from './outbound-measure';

type Guidance = NonNullable<ChatMessage['noteAgents']>;

interface RequestBudget {
	messages: ChatMessage[];
	/** 原始测量用于 API 校准，不能把已经校准的估值再次当分母。 */
	measured: number;
	estimated: number;
	fits: boolean;
	omittedGuidance?: ReadonlySet<Guidance>;
}

/**
 * 优先移除旧轮，其次缩短本轮工具结果。只调整出站副本，保留当前问题和调用配对。
 *
 * @param messages - 已按工具批次去重并注入所有动态内容的请求消息
 * @param definitions - 本次实际发送的工具定义
 * @param window - 模型上下文上限
 * @param ratio - 会话校准系数，预算检查仅采用向上校准
 * @param guidance - 工具正文后追加的目录约束，缩短结果时必须保留
 * @returns 调整后的消息、输入占用估算，以及预留回复空间后能否发送
 */
export function fitRequestBudget(
	messages: ChatMessage[],
	definitions: readonly unknown[],
	window: number,
	ratio: number,
	guidance?: Pick<WeakMap<ChatMessage, Guidance>, 'get'>,
): RequestBudget {
	const limit = window - outputReserve(window);
	const scale = Math.max(1, ratio);
	// 性能:分项只扫描一次。后续每次裁剪仅更新差值，避免反复序列化工具参数。
	const costs = messages.map(m => measureOutbound([m]));
	let total = costs.reduce((sum, cost) => sum + cost.total, measureOutbound([], definitions).total);
	const estimate = () => Math.ceil(total * scale);
	if (estimate() <= limit) return { messages, measured: total, estimated: estimate(), fits: true };

	// 前缀可能含系统指令、摘要和技能。旧历史可能已被截至轮中，按下一条 user 找回边界。
	const current = messages.findLastIndex(m => m.role === 'user');
	if (current < 0) return { messages, measured: total, estimated: estimate(), fits: false };
	const omittedGuidance = new Set<Guidance>();
	let start = 0;
	while (start < current && estimate() > limit) {
		do {
			// 技能启停指令也可能出现在两轮之间。
			const message = messages[start]!;
			if (message.role !== 'system') total -= costs[start]!.total;
			const block = guidance?.get(message);
			if (block) omittedGuidance.add(block);
			start++;
		} while (start < current && messages[start]!.role !== 'user');
	}

	const out = messages.slice();
	if (estimate() > limit) {
		// 相同大小的结果先裁旧项。仅用占位符替换工具正文，不删推理、调用 ID、参数或系统消息。
		const tools: number[] = [];
		for (let i = current + 1; i < messages.length; i++) {
			if (messages[i]!.role === 'tool') tools.push(i);
		}
		tools.sort((a, b) => costs[b]!.content - costs[a]!.content);
		for (const index of tools) {
			const tool = messages[index]!;
			const block = guidance?.get(tool);
			const suffix = block ? '\n\n' + block.text : '';
			const body = tool.content.slice(0, tool.content.length - suffix.length);
			const content = `[truncated] chars=${Array.from(body).length}${suffix}`;
			const saved = costs[index]!.content - measureOutbound([{ content }]).content;
			if (saved <= 0) continue;
			out[index] = { ...tool, content };
			total -= saved;
			if (estimate() <= limit) break;
		}
	}
	const estimated = estimate();
	return {
		messages: out.filter((m, i) => i >= start || m.role === 'system'),
		measured: total, estimated, fits: estimated <= limit, omittedGuidance,
	};
}
