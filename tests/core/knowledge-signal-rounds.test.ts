/**
 * @file tests/core/knowledge-signal-rounds.test.ts
 * @description 核对逐组和综合请求中的向量线索、来源映射与输入预留
 * @module tests/core/knowledge-signal-rounds
 */
import { expect, it } from 'vitest';
import { KnowledgeBudget } from '../../src/core/knowledge-budget';
import { reviewRoundSize, runKnowledgeRounds } from '../../src/core/knowledge-rounds';
import type { PairSignal } from '../../src/core/knowledge-signals';
import type { ChatRequest } from '../../src/ports/llm';

function pair(first: number, similarity: number): PairSignal {
	return {
		population: 80, similarity, overlap: 1,
		sources: [
			{ cluster: first, distance: 0.5, peripheral: 0.2, coverage: 10, recent: 3, previous: 1 },
			{ cluster: first + 1, distance: 0.8, peripheral: null, coverage: 2, recent: 0, previous: 2 },
		],
	};
}

function job() {
	const requests: ChatRequest[] = [];
	const options: Parameters<typeof runKnowledgeRounds>[0] = {
		groups: [1, 3].map(first => [first, first + 1].map(n => ({
			path: '保密笔记' + n, text: '批次' + n + '核验材料。', line: 1, offset: 0,
		}))),
		signals: [pair(1, 0.9132), pair(3, 0.7328)],
		questions: '比较条件。', context: 8192, limits: {}, budget: new KnowledgeBudget(),
		check: async () => {}, signal: new AbortController().signal,
		client: {
			async *chat(req) {
				const texts = JSON.parse(req.messages[1]!.content) as string[];
				// 首组先选第二篇，次组只取第一篇，综合请求的第三句来自首组第一篇。
				const order = requests.length === 0 ? [2, 1] : requests.length === 1 ? [1] : [];
				requests.push(req);
				const facts = order.map(source => ({
					id: 'f' + source, source, action: '核验', quote: texts[source - 1], mode: '记录',
				}));
				yield { text: JSON.stringify({ facts, relations: [], unknowns: ['勿转交前轮回答'] }), finishReason: 'stop' };
			},
		},
	};
	return { options, requests };
}

function size(req: ChatRequest) {
	return new TextEncoder().encode(req.messages.map(m => m.content).join('')).byteLength + 128;
}

it('逐组向量线索 - 两组顺序变化且仅部分引文入选 - 对齐实际来源且仅保留完整配对', async () => {
	const { options, requests } = job();
	const result = await runKnowledgeRounds(options);
	expect(requests).toHaveLength(3);
	const first = requests[0]!.messages[0]!.content;
	expect(first).toContain('向量线索（聚类80篇）');
	expect(first).toContain('[[1,0.5,0.2,10,3,1],[2,0.8,null,2,0,2]]');
	expect(first).toContain('[[1,2,0.9132,1]]');
	expect(first).not.toContain('0.7328');
	const last = requests[2]!.messages;
	expect(last[0]!.content).toContain('跨组复核。各来源的组号依次为 1,2,1');
	expect(last[0]!.content).toContain('[[2,0.8,null,2,0,2],[3,0.5,0.2,10,3,1],[1,0.5,0.2,10,3,1]]');
	expect(last[0]!.content).toContain('[[1,3,0.9132,1]]');
	expect(last[0]!.content).not.toMatch(/0\.7328|\[4,0\.8/);
	expect(JSON.parse(last[1]!.content)).toEqual(['批次2核验材料。','批次3核验材料。','批次1核验材料。']);
	expect(result.batches.map(b => b.signal)).toEqual([...options.signals!, undefined]);
	expect(JSON.stringify(requests)).not.toMatch(/保密笔记|勿转交前轮回答/);
	for (const i of [0, 1]) {
		expect(size(requests[i]!)).toBe(reviewRoundSize(options.groups[i]!, options.questions, options.signals![i]));
	}
	expect(options.budget.preview(1000, 1200).input).toBe(requests.reduce((sum, r) => sum + size(r), 0));
});

it('授权 - 传入附加字段并在复验时改写统计 - 各轮仅保留获准的数字快照', async () => {
	const { options, requests } = job();
	const second = options.signals![1]!;
	Object.assign(second, { path: '隐藏原件', vector: [1234], toJSON: () => '隐藏原件' });
	Object.assign(second.sources[0], { hidden: '未选标题', toJSON: () => '未选标题' });
	options.check = async () => {
		Object.assign(second.sources[0], { distance: 1.713 });
		Object.assign(second, { similarity: 0.553 });
	};
	const result = await runKnowledgeRounds(options);
	expect(result.batches[1]!.signal).toEqual(pair(3, 0.7328));
	expect(requests[1]!.messages[0]!.content).toContain('0.7328');
	expect(JSON.stringify([requests, result])).not.toMatch(/隐藏原件|未选标题|1234|1\.713|0\.553/);
});

it('授权 - 统计条数、统计总体或数字不合法 - 整个任务在发送前停止', async () => {
	for (const signals of [
		[pair(1, 0.5)], [pair(1, 0.5), pair(3, NaN)], [pair(1, 0.5), { ...pair(3, 0.5), population: 100 }],
	]) {
		const { options, requests } = job();
		options.signals = signals;
		expect(await runKnowledgeRounds(options)).toEqual({ batches: [], sentNotes: 0, stopped: 'invalid' });
		expect(requests).toHaveLength(0);
	}
});

it('预检 - 统计含非有限数字 - 不把无效值序列化为空值后报价', () => {
	const { options } = job();
	const input = reviewRoundSize(options.groups[0]!, options.questions, pair(1, NaN));
	expect(options.budget.preview(input, 1200)).toMatchObject({ allowed: false, reason: 'size' });
});

it('统计授权 - 用户关闭 - 两轮提取及跨组都没有线索', async () => {
	const { options, requests } = job();
	options.signals = undefined;
	const result = await runKnowledgeRounds(options);
	expect(requests).toHaveLength(3);
	expect(JSON.stringify(requests)).not.toMatch(/向量线索|0\.9132|0\.7328/);
	expect(result.batches.every(b => !b.signal)).toBe(true);
});

it('预留 - 只够发送原文和问题 - 不静默删掉已选择的统计', async () => {
	const { options, requests } = job();
	options.context = reviewRoundSize(options.groups[0]!, options.questions) + 256;
	expect(await runKnowledgeRounds(options)).toMatchObject({ stopped: 'budget', sentNotes: 0 });
	expect(requests).toHaveLength(0);
});

it('综合输入 - 两组首选引文长且统计占用预算 - 改选完整短句并省略未入选的配对', async () => {
	const { options, requests } = job();
	options.groups[0]![1]!.text = '甲'.repeat(210) + '核验。';
	options.groups[1]![0]!.text = '乙'.repeat(210) + '核验。';
	options.context = reviewRoundSize(options.groups[0]!, options.questions, options.signals![0]) + 256 + 300;
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBeUndefined();
	const last = requests[2]!;
	expect(last.messages[0]!.content).toContain('[[1,0.5,0.2,10,3,1],[3,0.5,0.2,10,3,1]]');
	expect(last.messages[0]!.content).not.toMatch(/原配对|0\.9132|0\.7328/);
	expect(size(last) + 256).toBeLessThanOrEqual(options.context);
});

it('证据校验 - 把向量线索当作原句 - 不形成关系或跨组材料', async () => {
	const { options } = job();
	options.client.chat = async function* () {
		const facts = [1, 2].map(source => ({
			source, id: 'f' + source, quote: '向量线索（聚类80篇）', action: '聚类', mode: '记录',
		}));
		const relations = [{ kind: 'analogy', support: ['f1','f2'], against: [], claim: '做法相同', difference: '' }];
		yield { text: JSON.stringify({ facts, relations, unknowns: [] }), finishReason: 'stop' };
	};
	const result = await runKnowledgeRounds(options);
	expect(result.stopped).toBe('insufficient');
	expect(result.batches).toHaveLength(2);
	expect(result.batches.flatMap(b => b.analysis.relations)).toEqual([]);
});
