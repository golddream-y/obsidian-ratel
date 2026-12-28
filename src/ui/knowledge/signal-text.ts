/**
 * @file src/ui/knowledge/signal-text.ts
 * @description 在授权预览与静态报告中用同一口径展示成对片段的选材线索
 * @module ui/knowledge/signal-text
 * @depends core/knowledge-signals, i18n
 */
import type { Excerpt } from '../../core/knowledge-evidence';
import type { PairSignal } from '../../core/knowledge-signals';
import type { tNow } from '../../i18n';

/**
 * 以片段顺序对齐每一侧的数值。文件名仅供本地定位，不拼入模型请求。
 * @param signal 本轮授权的数值快照
 * @param excerpts 与两侧特征对应的原文
 * @param t 预览订阅的翻译函数或导出时的翻译函数
 * @returns 本地展示的纯文本，导出时由报告转义
 */
export function signalText(signal: PairSignal, excerpts: Excerpt[], t: typeof tNow) {
	const match = signal.overlap === null ? t('mining.signal.same') : t('mining.signal.shared', { n: signal.overlap });
	const summary = t('mining.signal.similarity', { value: signal.similarity.toFixed(4) }) + ' · ' + match;
	const rows = signal.sources.map((source, i) => {
		const part = excerpts[i]!;
		return {
			label: part.path + ' · ' + t('knowledge.line', { line: part.line + 1 }),
			stats: t('mining.signal.stats', {
				cluster: source.cluster, coverage: source.coverage, population: signal.population,
				distance: source.distance.toFixed(4), peripheral: source.peripheral?.toFixed(4) ?? t('mining.signal.small'),
			}),
			time: t('mining.signal.time', { recent: source.recent, previous: source.previous }),
		};
	});
	return { summary, rows };
}
