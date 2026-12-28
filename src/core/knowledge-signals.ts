/**
 * @file src/core/knowledge-signals.ts
 * @description 从已获准的局部聚类快照提取可供用户核对和模型比较的数字线索
 * @module core/knowledge-signals
 * @depends core/knowledge-mining
 */
import type { MiningLink, MiningResult } from './knowledge-mining';

/** 编号从 1 起，仅在本次扫描内有意义。修改分布只覆盖扫描范围内的来源。 */
export interface SourceSignal {
	readonly cluster: number;
	readonly distance: number;
	readonly peripheral: number | null;
	readonly coverage: number;
	readonly recent: number;
	readonly previous: number;
}

/** 两侧顺序与原文相同。同簇不计算交集，小簇不推断偏离程度。 */
export interface PairSignal {
	readonly population: number;
	readonly similarity: number;
	readonly overlap: number | null;
	readonly sources: readonly [SourceSignal, SourceSignal];
}

const PERIOD = 30 * 86_400_000;

function count(n: number): boolean {
	return Number.isSafeInteger(n) && n >= 0;
}

function validSource(source: SourceSignal, population: number): boolean {
	return !!source && count(source.cluster) && source.cluster > 0 &&
		Number.isFinite(source.distance) && source.distance >= 0 && source.distance <= 2 &&
		count(source.coverage) && source.coverage >= 1 && source.coverage <= population &&
		count(source.recent) && count(source.previous) && source.recent + source.previous <= source.coverage &&
		(source.coverage < 3 ? source.peripheral === null :
			source.peripheral !== null && Number.isFinite(source.peripheral) &&
			source.peripheral >= 0 && source.peripheral <= 1);
}

/** 在报价、序列化前拒绝非数字及不可能的计数，避免 JSON 把非法浮点数转成未知值。 */
export function isPairSignal(value: PairSignal): boolean {
	if (!value || !count(value.population) || value.population < 2 ||
		!Number.isFinite(value.similarity) || Math.abs(value.similarity) > 1 ||
		!Array.isArray(value.sources) || value.sources.length !== 2) return false;
	const [a, b] = value.sources;
	if (!validSource(a, value.population) || !validSource(b, value.population)) return false;
	if (a.cluster === b.cluster) {
		return value.overlap === null && a.coverage >= 2 && a.coverage === b.coverage &&
			a.recent === b.recent && a.previous === b.previous;
	}
	return value.overlap !== null && count(value.overlap) &&
		value.overlap <= Math.min(a.coverage, b.coverage) &&
		a.coverage + b.coverage - value.overlap <= value.population;
}

interface Cluster {
	paths: Set<string>;
	recent: number;
	previous: number;
}

function intersection(a: Set<string>, b: Set<string>): number {
	const [small, large] = a.size <= b.size ? [a, b] : [b, a];
	let overlap = 0;
	for (const path of small) if (large.has(path)) overlap++;
	return overlap;
}

/**
 * 先汇总每篇的簇归属，再仅对少量候选求交集。路径、标题、原始时间戳均留在此函数内。
 * @param result 代表块实际覆盖的来源，已按全文去重
 * @param modified 读取扫描时的快照，不重新读文件或请求嵌入
 * @param end 最近 30 天窗口的右开边界，单位为毫秒
 * @returns 按原始候选顺序构造的只读统计，旧结果缺字段时不猜测
 */
export function signalLookup(result: MiningResult, modified: (path: string) => number, end: number) {
	const bins = new Map<number, Cluster>();
	for (const {path, clusters} of result.files) {
		if (!clusters?.length) continue;
		const time = modified(path);
		for (const id of clusters) {
			let bin = bins.get(id);
			if (!bin) {
				bin = {paths: new Set(), recent: 0, previous: 0};
				bins.set(id, bin);
			}
			if (bin.paths.has(path)) continue;
			bin.paths.add(path);
			if (time >= end - PERIOD && time < end) bin.recent++;
			else if (time >= end - 2 * PERIOD && time < end - PERIOD) bin.previous++;
		}
	}
	return (link: MiningLink): PairSignal | undefined => {
		const {clusters, distances, peripheral, similarity} = link;
		if ((link.kind !== 'semantic' && link.kind !== 'crossTopic') ||
			!clusters || !distances || !peripheral || similarity === undefined || !Number.isFinite(similarity)) return;
		const a = bins.get(clusters[0]), b = bins.get(clusters[1]);
		if (!a?.paths.has(link.a) || !b?.paths.has(link.b)) return;
		const source = (bin: Cluster, i: 0 | 1): SourceSignal => Object.freeze({
			cluster: clusters[i] + 1, distance: distances[i], peripheral: peripheral[i],
			coverage: bin.paths.size, recent: bin.recent, previous: bin.previous,
		});
		const pair: PairSignal = {
			population: result.files.length,
			similarity: Math.round(Math.min(1, Math.max(-1, similarity)) * 10_000) / 10_000,
			overlap: a === b ? null : intersection(a.paths, b.paths),
			sources: Object.freeze([source(a, 0), source(b, 1)] as const),
		};
		return isPairSignal(pair) ? Object.freeze(pair) : undefined;
	};
}
