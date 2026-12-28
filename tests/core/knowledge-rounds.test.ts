/**
 * @file tests/core/knowledge-rounds.test.ts
 * @description 用合成材料验证分组抽取、跨组核验、逐次记账与撤权
 * @module tests/core/knowledge-rounds
 */
import { expect, it, vi } from 'vitest';
import { KnowledgeBudget } from '../../src/core/knowledge-budget';
import type { Excerpt } from '../../src/core/knowledge-evidence';
import { reviewRoundSize, runKnowledgeRounds } from '../../src/core/knowledge-rounds';
import type { ChatDelta, ChatRequest } from '../../src/ports/llm';

function part(id: number, text: string): Excerpt {
	return { path: `未外发路径/${id}.md`, line: 5, offset: 35, start: 32, text };
}
function pair(group: number) {
	return [part(2 * group, `背景\n第${group}组先核验。未引用内容。`), part(2 * group + 1, `记录${group}没有核验。`)];
}
function fact(source: number, quote: string) {
	return { id: `f${source}`, source, quote, action: '核验', mode: '记录' };
}
function finding(group: number) {
	return {
		facts: [fact(1, `第${group}组先核验。`), fact(2, `记录${group}没有核验。`)],
		relations: [],
		unknowns: ['不可信模型文本'],
	};
}
function job(respond: (i: number, request: ChatRequest) => unknown, count = 2) {
	const controller = new AbortController();
	const requests: ChatRequest[] = [];
	const client = {
		async *chat(request: ChatRequest): AsyncGenerator<ChatDelta> {
			const reply = respond(requests.push(request) - 1, request);
			yield { text: JSON.stringify(reply), finishReason: 'stop' };
		},
	};
	const options: Parameters<typeof runKnowledgeRounds>[0] = {
		groups: Array.from({ length: count }, (_, n) => pair(n)),
		client, context: 8192, questions: '是否存在反例？', signal: controller.signal,
		limits: {}, budget: new KnowledgeBudget(), check: vi.fn(async () => {}), progress: vi.fn(),
	};
	return { options, requests, controller };
}

it('跨组复核 - 四组已核对原句 - 最多五次匿名派发且原句回溯到正确位置', async () => {
	const { options, requests } = job((n, req) => {
		if (n < 4) return finding(n);
		const quotes = JSON.parse(req.messages[1]!.content) as string[];
		return {
			facts: quotes.map((q, i) => fact(i + 1, q)),
			relations: [{ kind: 'contrast', support: ['f1','f2'], against: [], claim: '核验时机有差异', difference: '条件待核对' }],
			unknowns: [],
		};
	}, 4);
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBeUndefined();
	expect(result.sentNotes).toBe(8);
	expect(requests).toHaveLength(5);
	expect(result.batches.map(b => b.stage)).toEqual(['extract','extract','extract','extract','synthesis']);
	expect(options.progress).toHaveBeenLastCalledWith(5, 5);
	for (const [i, req] of requests.entries()) {
		expect(req.messages.map(m => m.role)).toEqual(['system','user']);
		expect(req.messages[0]!.content).toContain(options.questions);
		expect(req.tools).toBeUndefined();
		expect(JSON.stringify(req)).not.toMatch(/未外发路径|不可信模型文本/);
		const size = new TextEncoder().encode(req.messages.map(m => m.content).join('')).byteLength + 128;
		expect(size).toBeLessThanOrEqual(4000);
		if (i < 4) expect(size).toBe(reviewRoundSize(options.groups[i]!, options.questions));
	}
	const last = result.batches[4]!;
	expect(last.analysis.relations).toHaveLength(1);
	expect(last.excerpts.length).toBeLessThanOrEqual(6);
	expect(new Set(last.excerpts.map(e => e.text.match(/\d/)![0])).size).toBe(4);
	expect(requests[4]!.messages[0]!.content).toContain('跨组');
	expect(requests[4]!.messages[1]!.content).toEqual(JSON.stringify(last.excerpts.map(e => e.text)));
	expect(requests[4]!.messages[1]!.content).not.toMatch(/背景|未引用内容/);
	expect(last.excerpts.some(e => e.text.includes('没有核验'))).toBe(true);
	expect(last.excerpts.find(e => e.text.includes('先核验'))).toMatchObject({ line: 6, offset: 38, start: 32 });
	expect(options.budget.preview(1000, 1200)).toMatchObject({ requests: 5, unknown: 5 });
});

it('跨组复核 - 末轮用同组两篇或虚构句子 - 不生成跨组依据', async () => {
	const { options } = job((n, req) => {
		if (n < 2) return finding(n);
		const quotes = JSON.parse(req.messages[1]!.content) as string[];
		const support = quotes.flatMap((q, i) => q.includes('0') ? [`f${i+1}`] : []);
		const link = {kind:'analogy', claim:'同组不算跨组', support, against:[], difference:''};
		return {
			facts: [...quotes.map((q, i) => fact(i + 1, q)), {...fact(1,'虚构核验。'), id:'f5'}],
			relations: [link, {...link,support:['f1','f5']}], unknowns: [],
		};
	});
	const last = (await runKnowledgeRounds(options)).batches[2]!;
	expect(last.excerpts).toHaveLength(4);
	expect(last.analysis.relations).toEqual([]);
	expect(last.analysis.facts.some(f => f.quote.includes('虚构'))).toBe(false);
});

it('跨组复核 - 第一组引文不匹配 - 留存有效组且不派发综合请求', async () => {
	const { options, requests } = job(n => n === 0 ? finding(99) : finding(n));
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBe('insufficient');
	expect(result.sentNotes).toBe(4);
	expect(result.batches[1]?.analysis.facts).toHaveLength(2);
	expect(requests).toHaveLength(2);
});

it('跨组复核 - 两组只提取出同一句转述 - 不重复计为证据', async () => {
	const { options, requests } = job(() => ({facts:[fact(1, '只做核验。')], relations:[], unknowns:[]}));
	for (const group of options.groups) group[0]!.text += '只做核验。';
	expect((await runKnowledgeRounds(options)).stopped).toBe('insufficient');
	expect(requests).toHaveLength(2);
});

it('共享预算 - 缺少用量且金额仅够两组 - 保留组结果但不发送综合请求', async () => {
	const { options, requests } = job(n => finding(n));
	options.limits = { inputPrice:'0', outputPrice:'1', cap:'0.0024' };
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBe('budget');
	expect(result.sentNotes).toBe(4);
	expect(result.batches).toHaveLength(2);
	expect(requests).toHaveLength(2);
	expect(options.budget.preview(1000, 1200, options.limits)).toMatchObject({used:'0.0024',unknown:2});
});

it('用量结算 - 第二组格式错误 - 记录实际用量且不重试、不发第三组', async () => {
	const { options } = job(() => ({}), 3);
	let calls = 0;
	options.client.chat = async function* () {
		yield {text: calls++ === 0 ? JSON.stringify(finding(0)) : '坏响应', finishReason:'stop'};
		yield {text:'', usage:{promptTokens:125,completionTokens:34}};
	};
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBe('invalid');
	expect(result.sentNotes).toBe(4);
	expect(result.batches).toHaveLength(1);
	expect(calls).toBe(2);
	expect(options.budget.preview(1000, 1200)).toMatchObject({requests:2, input:250, output:68, unknown:0});
});

it('派发复查 - 在响应后撤权 - 丢弃整次结果并保留在途用量', async () => {
	const { options, requests } = job(n => finding(n));
	options.check = async () => { if (requests.length === 2) throw new Error('撤权'); };
	await expect(runKnowledgeRounds(options)).rejects.toThrow('撤权');
	expect(requests).toHaveLength(2);
	expect(options.budget.preview(1000, 1200)).toMatchObject({requests:2,unknown:2});
});

it('派发复查 - 用户在模型未返回时取消 - 传递中止信号并放弃已取回材料', async () => {
	const { options, controller, requests } = job(n => {
		if (n === 1) controller.abort();
		return finding(n);
	});
	await expect(runKnowledgeRounds(options)).rejects.toThrow();
	expect(requests[1]!.signal?.aborted).toBe(true);
	expect(requests).toHaveLength(2);
	expect(options.budget.preview(1000, 1200)).toMatchObject({requests:2, unknown:2});
});

it('授权范围 - 用户核准的两组在执行期间被外部改写 - 材料和限额以开始时为准', async () => {
	const { options, requests } = job(n => finding(n));
	options.limits = {inputPrice:'0', outputPrice:'1', cap:'0.0024'};
	options.check = async () => {
		options.groups[1]![0]!.text = '替换后的材料';
		options.limits.cap = '';
	};
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBe('budget');
	expect(requests[1]!.messages[1]!.content).not.toContain('替换后的材料');
});

it('授权边界 - 空材料、第五组或单篇对照 - 不发送请求', async () => {
	for (const count of [0,5,1]) {
		const { options, requests } = job(n => finding(n), count);
		if (count === 1) options.groups[0]!.pop();
		expect(await runKnowledgeRounds(options)).toMatchObject({batches:[],sentNotes:0});
		expect(requests).toHaveLength(0);
	}
});

it('派发复查 - 请求超过 60 秒 - 中止流且按完整预留结算，不自动补发', async () => {
	vi.useFakeTimers();
	try {
		const { options } = job(() => ({}));
		const requests: ChatRequest[] = [];
		options.client.chat = async function* (request) {
			requests.push(request);
			await new Promise<void>(() => {});
			yield {text:''};
		};
		const result = runKnowledgeRounds(options);
		await vi.advanceTimersByTimeAsync(59_999);
		expect(requests[0]!.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toEqual({batches:[],stopped:'invalid',sentNotes:2});
		expect(requests[0]!.signal?.aborted).toBe(true);
		expect(requests).toHaveLength(1);
		expect(options.budget.preview(1000, 1200)).toMatchObject({requests:1, unknown:1});
	} finally {
		vi.useRealTimers();
	}
});

it('预算 - 首轮上下文不足或金额设限但缺价 - 不触发模型', async () => {
	const { options, requests } = job(n => finding(n));
	options.context = reviewRoundSize(options.groups[0]!, options.questions) + 255;
	expect(await runKnowledgeRounds(options)).toMatchObject({stopped:'budget', sentNotes:0});
	options.context = 8192;
	options.limits = {cap:'0.04'};
	expect(await runKnowledgeRounds(options)).toMatchObject({stopped:'budget', sentNotes:0});
	expect(requests).toHaveLength(0);
});

it('收到用量 - 超出预留 - 保留本组且禁止后续请求', async () => {
	const { options } = job(n => finding(n));
	let calls = 0;
	options.client.chat = async function* () {
		yield {text:JSON.stringify(finding(calls++)),finishReason:'stop',usage:{promptTokens:9900,completionTokens:34}};
	};
	const result = await runKnowledgeRounds(options);
	expect(result.batches).toHaveLength(1);
	expect(result.sentNotes).toBe(2);
	expect(result.stopped).toBe('budget');
	expect(calls).toBe(1);
});

it('逐轮复查 - 提取及综合响应前后 - 使用当轮材料并保持发送内容不可变', async () => {
	const { options, requests } = job(n => n < 2 ? finding(n) : { facts:[], relations:[], unknowns:[] });
	const checks: Array<{sent: number; excerpts: Excerpt[]}> = [];
	options.check = async excerpts => {
		checks.push({sent: requests.length, excerpts: excerpts.map(e => ({...e}))});
		excerpts[0]!.text = '不应进入模型或回查结果';
	};
	const result = await runKnowledgeRounds(options);
	expect(result.sentNotes).toBe(4);
	expect(checks.map(c => c.sent)).toEqual([0,1,1,2,2,3]);
	for (const [index, req] of requests.entries()) {
		const parts = result.batches[index]!.excerpts;
		expect(checks[2 * index]!.excerpts).toEqual(parts);
		expect(checks[2 * index + 1]!.excerpts).toEqual(parts);
		expect(req.messages[1]!.content).toBe(JSON.stringify(parts.map(p => p.text)));
		expect(req.messages[1]!.content).not.toContain('不应进入');
	}
});

it('综合响应异常 - 重用四篇的原句 - 不重复计入送检篇数', async () => {
	const { options, requests } = job(n => n < 2 ? finding(n) : { error:'格式错误' });
	const result = await runKnowledgeRounds(options);
	expect(result).toMatchObject({stopped:'invalid',sentNotes:4});
	expect(requests).toHaveLength(3);
	expect(result.batches).toHaveLength(2);
});

it('综合输入接近上限 - 首条长引文会挤掉整组 - 改用另一条已核实的完整原句', async () => {
	const longA = '甲'.repeat(210) + '先核验。';
	const longB = '乙'.repeat(210) + '再核验。';
	const shortA = '签约前核验。';
	const { options, requests } = job(n => ({
		facts: n === 0 ? [fact(1,longA),fact(2,shortA)] : n === 1 ? [fact(1,longB)] : [],
		relations: [], unknowns: [],
	}));
	options.groups = [[part(1,longA),part(2,shortA)],[part(3,longB),part(4,'未用。')]];
	options.context = reviewRoundSize(options.groups[0]!, options.questions) + 256 + 250;
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBeUndefined();
	expect(requests[2]?.messages[1]?.content).toEqual(JSON.stringify([shortA,longB]));
});
