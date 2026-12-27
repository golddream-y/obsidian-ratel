/**
 * @file tests/core/knowledge-budget.test.ts
 * @description 用合成用量核对单组分析的预留、结算和暂缓边界
 * @module tests/core/knowledge-budget
 */
import { expect, it } from 'vitest';
import { KnowledgeBudget } from '../../src/core/knowledge-budget';

const prices = {inputPrice: '5', outputPrice: '20'};
const exact = {...prices, cap: '0.044'};

it('单组报价 - 恰好用完或差一微美元 - 只有足额时才能派发', () => {
	const budget = new KnowledgeBudget();
	expect(budget.preview(4000, 1200, exact)).toMatchObject({
		allowed: true, requests: 0, cost: '0.044', remaining: '0.044',
	});
	expect(budget.reserve(4000, 1200, {...prices, cap: '0.043999'})).toBeUndefined();
	expect(budget.reserve(4000, 1200, exact)).toBeDefined();
});

it('单组报价 - 单价有小数 - 合并后向上取整到微美元且零额度禁止请求', () => {
	const budget = new KnowledgeBudget();
	const tiny = {inputPrice: '0.000001', outputPrice: '0.000001', cap: '0.000001'};
	expect(budget.preview(4000, 1200, tiny)).toMatchObject({cost: '0.000001', allowed: true});
	expect(budget.reserve(4000, 1200, {inputPrice: '0', outputPrice: '0', cap: '0'})).toBeUndefined();
});

it('单组报价 - 缺价 - 仅无金额上限时可发，未计价的历史不能按免费处理', () => {
	const budget = new KnowledgeBudget();
	expect(budget.reserve(4000, 1200, {inputPrice: '5', cap: '1'})).toBeUndefined();
	expect(budget.preview(4000, 1200)).toMatchObject({allowed: true, cost: undefined});
	budget.reserve(4000, 1200)!.settle();
	expect(budget.preview(4000, 1200, exact)).toMatchObject({
		allowed: false, reason: 'unpriced', remaining: undefined,
	});
	expect(budget.reserve(4000, 1200)).toBeDefined();
});

it.each(['NaN', '-1', '1e5', '0.1234567', '0,5', '.'])('单组报价 - 无效金额 %s - 不可绕过上限', cap => {
	const budget = new KnowledgeBudget();
	expect(budget.reserve(4000, 1200, {...prices, cap})).toBeUndefined();
	expect(budget.reserve(4000, 1200, {inputPrice: cap})).toBeUndefined();
});

it.each([[4001, 1200], [4000, 1201], [4000, 0], [4000, 255], [NaN, 256], [0, 256]])(
	'单组报价 - 输入 %s 或输出 %s 不可用 - 不接受预留', (input, output) => {
		expect(new KnowledgeBudget().reserve(input, output)).toBeUndefined();
	},
);

it('派发 - 并发或旧凭据重复释放 - 只允许当前未发送的请求退回额度', () => {
	const budget = new KnowledgeBudget();
	const first = budget.reserve(4000, 1200, exact)!;
	expect(budget.preview(4000, 1200, exact)).toMatchObject({remaining: '0', requests: 1, reason: 'pending'});
	expect(budget.reserve(4000, 1200)).toBeUndefined();
	first.release();
	const next = budget.reserve(4000, 1200, exact)!;
	first.release();
	first.settle();
	expect(budget.reserve(4000, 1200)).toBeUndefined();
	next.settle();
	expect(budget.preview(4000, 1200, exact)).toMatchObject({requests: 1, unknown: 1, remaining: '0'});
});

it('结算 - 完整用量与费率变化 - 只按发出时单价扣一次，释放差额', () => {
	const budget = new KnowledgeBudget();
	const limits = {...exact};
	const ticket = budget.reserve(4000, 1200, limits)!;
	limits.outputPrice = '1';
	ticket.settle({promptTokens: 1000, completionTokens: 100});
	ticket.settle();
	ticket.release();
	expect(budget.preview(4000, 1200, limits)).toMatchObject({
		requests: 1, input: 1000, output: 100, used: '0.007', remaining: '0.037', allowed: true, unknown: 0,
	});
});

it.each([undefined, 0, -1, 1.5, NaN])('结算 - 用量缺失或异常 %s - 保留本组占用并暂停超额请求', completionTokens => {
	const budget = new KnowledgeBudget();
	const ticket = budget.reserve(4000, 1200, exact)!;
	ticket.settle(completionTokens === undefined ? undefined : {promptTokens: 1000, completionTokens});
	expect(budget.preview(4000, 1200, exact)).toMatchObject({
		allowed: false, input: 4000, output: 1200, unknown: 1, used: '0.044', reason: 'exhausted',
	});
	expect(budget.reserve(4000, 1200, exact)).toBeUndefined();
});

it('结算 - 实耗超出预计 - 记录实耗并暂停后续请求', () => {
	const budget = new KnowledgeBudget();
	budget.reserve(4000, 1200, exact)!.settle({promptTokens: 4001, completionTokens: 1200});
	expect(budget.preview(4000, 1200, exact)).toMatchObject({reason: 'overrun', used: '0.044005'});
	expect(budget.reserve(4000, 1200)).toBeUndefined();
});
