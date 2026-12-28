/**
 * @file src/core/knowledge-signal-prompt.ts
 * @description 把已授权的聚类统计投影到本轮原文编号，不携带笔记标识或原始向量
 * @module core/knowledge-signal-prompt
 * @depends core/knowledge-signals
 */
import { isPairSignal, type PairSignal, type SourceSignal } from './knowledge-signals';

function sourceSnapshot({ cluster, distance, peripheral, coverage, recent, previous }: SourceSignal): SourceSignal {
	return Object.freeze({ cluster, distance, peripheral, coverage, recent, previous });
}

function exactArray(value: unknown, length: number): boolean {
	return Array.isArray(value) && value.length === length;
}

/**
 * 在首次异步复验前锁定全任务统计。显式挑选已知字段，避免额外属性或序列化方法进入请求和报告。
 * @returns 组数不符、数值异常或统计总体不一致时返回空值，调用方须停止发送。
 */
export function snapshotSignals(signals: readonly PairSignal[], count: number): readonly PairSignal[] | undefined {
	if (!exactArray(signals, count)) return;
	const result: PairSignal[] = [];
	for (let i = 0; i < count; i++) {
		const pair = signals[i];
		if (!pair) return;
		const { population, similarity, overlap, sources } = pair;
		if (!exactArray(sources, 2) || !sources[0] || !sources[1]) return;
		const copy = Object.freeze({
			population, similarity, overlap,
			sources: Object.freeze([sourceSnapshot(sources[0]), sourceSnapshot(sources[1])] as const),
		});
		if (!isPairSignal(copy) || (result.length && population !== result[0]!.population)) return;
		result.push(copy);
	}
	return Object.freeze(result);
}

// 组号为本地数组下标。source 是原提取轮的编号，从 1 起，与综合轮中的新编号无关。
interface Origin { group: number; source: number }
const BOTH_SIDES: readonly Origin[] = [{group: 0, source: 1}, {group: 0, source: 2}];

/**
 * 按本轮文本数组顺序附加线索。报价、引文装箱和实际发送共用此格式。
 * @param origins 综合轮入选原句在原分组中的位置。提取轮只传入一组，默认取两侧。
 */
export function signalQuestions(questions: string, signals?: readonly PairSignal[], origins = BOTH_SIDES): string {
	if (!signals) return questions;
	const pairs: (number | null)[][] = [];
	const rows = origins.map(({ group, source }, index) => {
		const pair = signals[group]!;
		const side = pair.sources[source - 1]!;
		// 关键路径:两端同时在场才附带原配对。新来源号按本次引文顺序确定，不能拿不同组重算相似度。
		const next = origins.findIndex((other, i) => i > index && other.group === group && other.source !== source);
		if (next >= 0) pairs.push([index + 1, next + 1, pair.similarity, pair.overlap]);
		return [side.cluster, side.distance, side.peripheral, side.coverage, side.recent, side.previous];
	});
	return questions + '\n向量线索（聚类' + signals[0]!.population + '篇）。按来源[簇号,与中心余弦距离,簇内距中心更近篇数占比,簇篇数,范围末30天修改篇数,再前30天修改篇数]' + JSON.stringify(rows)
		+ (pairs.length ? '\n原配对[来源,来源,代表块余弦相似度,跨簇重叠篇数]' + JSON.stringify(pairs) : '')
		+ '\nnull无值。相近查条件差异，跨簇查共通做法，偏离查反例。仅计范围内最后修改，不推出趋势或事件顺序。统计只供提问，不作证据、置信度或因果依据。';
}
