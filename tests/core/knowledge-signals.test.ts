/**
 * @file tests/core/knowledge-signals.test.ts
 * @description 对照向量簇的来源、修改窗口与实际获准的数字字段
 * @module tests/core/knowledge-signals
 */
import { expect, it, vi } from 'vitest';
import { isPairSignal, signalLookup } from '../../src/core/knowledge-signals';
import type { MiningLink, MiningResult } from '../../src/core/knowledge-mining';

const days = 86_400_000;
const end = 100 * days;
const ages = [1, 30 * days, 30 * days + 1, 60 * days, 60 * days + 1, 0];
const paths = ['a', 'b', 'c', 'd', 'e', 'f'];
const result: MiningResult = {
	files: [[1], [0], [1, 0], [0, 1], [1], [0]].map((clusters, i) => ({
		path: paths[i]!, offsets: [0, 12], clusters,
	})),
	links: [], topics: [{words: ['无关标题'], paths: ['a', 'e']}],
};
const link: MiningLink = {
	kind: 'crossTopic', a: 'a', b: 'b', clusters: [1, 0], similarity: 0.85679,
	distances: [0.05, 0.18], peripheral: [0, 0.75],
};
const modified = (path: string) => end - ages[paths.indexOf(path)]!;

it('向量线索 - 共享两篇且修改时间跨越边界 - 分母只计入选来源，按半开窗口统计', () => {
	const snapshot = vi.fn(modified);
	const get = signalLookup(result, snapshot, end);
	const pair = get(link)!;
	expect(pair).toEqual({
		population: 6, similarity: 0.8568, overlap: 2,
		sources: [
			{cluster: 2, distance: 0.05, peripheral: 0, coverage: 4, recent: 1, previous: 2},
			{cluster: 1, distance: 0.18, peripheral: 0.75, coverage: 4, recent: 1, previous: 2},
		],
	});
	expect(isPairSignal(pair)).toBe(true);
	expect(Object.isFrozen(pair) && Object.isFrozen(pair.sources) && pair.sources.every(Object.isFrozen)).toBe(true);
	expect(get({...link, b: 'c', kind: 'semantic', clusters: [1, 1]})?.overlap).toBeNull();
	expect(snapshot).toHaveBeenCalledTimes(6);
});

it('向量线索 - 端点不属于该簇、旧候选或探索抽样 - 不构造推测数据', () => {
	const get = signalLookup(result, modified, end);
	expect(get({...link, clusters: [0, 1]})).toBeUndefined();
	expect(get({...link, distances: undefined})).toBeUndefined();
	expect(get({...link, kind: 'explore'})).toBeUndefined();
	expect(get({...link, similarity: NaN})).toBeUndefined();
});

it('向量线索 - 非法数字和不可能的覆盖 - 拒绝装入模型请求', () => {
	const pair = signalLookup(result, modified, end)(link)!;
	for (const changed of [
		{similarity: NaN}, {population: Infinity}, {overlap: 1}, {overlap: null},
		{overlap: 5}, {population: 2}, {similarity: -1.01},
	]) expect(isPairSignal({...pair, ...changed})).toBe(false);
	for (const changed of [
		{cluster: 0}, {distance: -0.2}, {peripheral: null}, {recent: 3}, {previous: -1}, {coverage: 4.2},
	]) expect(isPairSignal({...pair, sources: [{...pair.sources[0], ...changed}, pair.sources[1]]})).toBe(false);
});
