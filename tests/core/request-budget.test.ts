/**
 * @file tests/core/request-budget.test.ts
 * @description 出站请求的整轮裁剪、不可拆字段和输出余量
 * @module tests/core/request-budget
 */

import { describe, expect, it } from 'vitest';
import { outputReserve } from '../../src/core/context-budget';
import { measureOutbound } from '../../src/core/outbound-measure';
import { fitRequestBudget } from '../../src/core/request-budget';
import type { ChatMessage } from '../../src/ports/llm';

function pair(id: string, result: string, reasoning = ''): ChatMessage[] {
	return [
		{ role: 'assistant', content: '', toolName: 'read_note', toolCallId: id, toolArgs: { path: id }, reasoning },
		{ role: 'tool', content: result, toolCallId: id },
	];
}

const user: ChatMessage = { role: 'user', content: '核对最新进展' };

describe('fitRequestBudget', () => {
	it('已去重的多工具请求 - 纳入思考、参数、附件和定义 - 仅在总额上应用一次保守校准', () => {
		const definitions = [{ name: 'read_note', description: '读取笔记' }];
		const image = { id: 'image', mimeType: 'image/png', estimatedTokens: 915, base64: 'a'.repeat(20_000) };
		const messages: ChatMessage[] = [
			{ ...user, attachments: [image] },
			...pair('a', '内容', '想'.repeat(54_000)),
			...pair('b', '另一条内容'),
		];
		const total = measureOutbound(messages, definitions).total;
		expect(total).toBeGreaterThan(36_915);
		for (const ratio of [0.6, 1, 1.35]) {
			const result = fitRequestBudget(messages, definitions, 200_000, ratio);
			expect(result.fits).toBe(true);
			expect(result.messages).toEqual(messages);
			expect(result.measured).toBe(total);
			expect(result.estimated).toBe(Math.ceil(total * Math.max(1, ratio)));
		}
	});

	it('历史超预算 - 先移除最旧整轮 - 留下系统前缀、摘要、近轮及本轮工具结果', () => {
		const prefix: ChatMessage[] = [{ role: 'system', content: '要求' }, { role: 'system', content: '摘要' }];
		const recent: ChatMessage[] = [{ role: 'user', content: '历史' }, ...pair('recent', '来源')];
		const active: ChatMessage[] = [user, ...pair('current', '证据'.repeat(1600)), { role: 'system', content: '收尾' }];
		const messages = [...prefix, user, ...pair('first', '旧'.repeat(5000)), ...recent, ...active];
		const result = fitRequestBudget(messages, [], 4096, 1);
		expect(result.fits).toBe(true);
		expect(result.messages).toEqual([...prefix, ...recent, ...active]);
		expect(result.estimated).toBe(measureOutbound(result.messages, []).total);
	});

	it('移除旧轮时保留其间激活的技能指令', () => {
		const skill: ChatMessage = { role: 'system', content: '[skill:demo] 内容' };
		const result = fitRequestBudget([user, ...pair('a', 'x'.repeat(16000)), skill, user], [], 4096, 1);
		expect(result.messages).toEqual([skill, user]);
		expect(result.estimated).toBe(measureOutbound(result.messages, []).total);
	});

	it('本轮大结果 - 优先裁最大项，同等大小优先旧项 - 保留工具配对且不修改原文', () => {
		const messages = [user, ...pair('small', '短'), ...pair('big', '😀'.repeat(6000)), ...pair('new', '界'.repeat(3000))];
		const before = structuredClone(messages);
		const result = fitRequestBudget(messages, [], 4096, 1);
		expect(result.fits).toBe(true);
		expect(result.messages).toEqual([user, ...pair('small', '短'), ...pair('big', '[truncated] chars=6000'), ...pair('new', '界'.repeat(3000))]);
		expect(result.estimated).toBe(measureOutbound(result.messages, []).total);
		expect(messages).toEqual(before);
	});

	it('预留输出空间 - 刚好容纳输入时通过 - 多一个 token 时拦截', () => {
		const limit = 4096;
		const maxInput = limit - outputReserve(limit);
		const text = 'x'.repeat((maxInput - measureOutbound([], []).total) * 4);
		expect(fitRequestBudget([{ ...user, content: text }], [], limit, 1).fits).toBe(true);
		expect(fitRequestBudget([{ ...user, content: text + 'x' }], [], limit, 1).fits).toBe(false);
	});

	it('工具和附件消耗额外预算 - 仅正文可放入窗口 - 不隐式删除必要字段', () => {
		const call = pair('a', '短');
		const large = 'x'.repeat(16_000);
		const image = { id: 'image', mimeType: 'image/png', estimatedTokens: 4000 };
		const args = { ...call[0]!, toolArgs: { content: large } };
		expect(fitRequestBudget([user], [{ description: large }], 4096, 1).fits).toBe(false);
		expect(fitRequestBudget([{ ...user, attachments: [image] }], [], 4096, 1).fits).toBe(false);
		expect(fitRequestBudget([user, args, call[1]!], [], 4096, 1)).toMatchObject({
			fits: false, messages: [user, args, call[1]],
		});
	});

	it('无法通过裁剪容纳 - 超大系统前缀或本轮思考 - 保留必需字段并拒绝发送', () => {
		const large = '界'.repeat(9000);
		for (const [system, reasoning] of [[large, ''], ['', large]] as const) {
			const active: ChatMessage[] = [{ role: 'system', content: system }, user, ...pair('a', '短', reasoning), { role: 'system', content: '提示' }];
			const result = fitRequestBudget(active, [], 4096, 1);
			expect(result.fits).toBe(false);
			expect(result.messages).toEqual(active);
			expect(result.estimated).toBe(measureOutbound(active, []).total);
		}
	});

	it('缺少 user 边界 - 只有系统上下文 - 不删除系统消息', () => {
		const messages: ChatMessage[] = [{ role: 'system', content: '词'.repeat(9000) }];
		expect(fitRequestBudget(messages, [], 4096, 1)).toMatchObject({ fits: false, messages });
	});
});
