/**
 * @file src/ui/knowledge/atlas-view.ts
 * @description 汇总报告各层共用的领域分母、关系端点、显示序号与原文引用
 * @module ui/knowledge/atlas-view
 * @depends core/knowledge-atlas, i18n
 */
import type { AtlasDomain, AtlasFinding, AtlasReport } from '../../core/knowledge-atlas';
import { tNow } from '../../i18n';
import { escape } from './report-text';

const colors = ['#137a77', '#bd481f', '#4c64ad', '#996016', '#54733f', '#735599', '#a14161', '#316d88'];

export interface Domain extends AtlasDomain {
	key: string;
	color: string;
	neighbors: Set<number>;
	unclassified?: boolean;
}
export interface Link extends AtlasFinding {
	key: string;
	n: number;
	left: Domain;
	right: Domain;
	directed: boolean;
}

/** 以一位小数显示百分比。缺少分母时保留缺口。 */
export function share(count: number, base: number): string {
	if (!base) return '—';
	const value = Math.round(1000 * count / base) / 10;
	return !value && count > 0 ? '<0.1%' : value + '%';
}

/** 全文使用同一个原文序号，不把模型传回的标识拼到属性中。 */
export function serial(n: number): string {
	return String(n).padStart(2, '0');
}

/** 有向关系才用箭头。此函数返回纯文本，放入 HTML 时需转义。 */
export function endpoints(link: Link): string {
	return link.left.name + (link.directed ? ' → ' : ' · ') + link.right.name;
}

/** 事件标识缺失时无法估计次数，避免把未知显示成零次实践。 */
export function strength(link: Link): string {
	return link.events ? tNow('atlas.events', { n: link.events }) : tNow('atlas.eventsUnknown');
}

/**
 * 聊天与报告共用同一组统计。图上不消费原始相似度、候选或成员路径。
 * @param report 由核心层复核过的本地结果
 * @returns 按主领域篇数排序的完整目录和已解析引用。未引用的片段仅用于精读计数
 */
export function atlasView(report: AtlasReport) {
	const { census, evidence } = report;
	const { windows, unclassified } = census;
	const domains: Domain[] = [...report.domains].sort((a, b) => b.primary - a.primary).map((d, i) => ({
		...d, key: 'd' + (i + 1), color: colors[i % colors.length]!, neighbors: new Set(),
	}));
	const byId = new Map(domains.map(d => [d.id, d]));
	const quotes = new Map(evidence.map(e => [e.id, e]));
	const cited = new Set(report.articleCitations?.filter(id => quotes.get(id)?.quote));
	const links: Link[] = [];
	for (const finding of report.findings) {
		const left = byId.get(finding.from), right = byId.get(finding.to);
		const ids = [...finding.support, ...finding.against];
		// 不能丢掉一条反例后继续展示原判断。
		if (!left || !right || !finding.support.length || ids.some(id => !quotes.has(id))) continue;
		ids.forEach(id => cited.add(id));
		if (left !== right) {
			left.neighbors.add(right.id);
			right.neighbors.add(left.id);
		}
		const directed = finding.kind !== 'analogy' && finding.kind !== 'conflict';
		const n = links.length + 1;
		links.push({ ...finding, left, right, directed, n, key: 'r' + n });
	}

	// 领域归并后仍按主归属分期。各期余数才是未归类篇数。
	if (unclassified) {
		const remainder = (period: 'previous' | 'recent') =>
			Math.max(0, windows[period] - domains.reduce((sum, d) => sum + d[period], 0));
		domains.push({
			id: -1, key: 'other', unclassified: true, name: tNow('atlas.unclassified'),
			primary: unclassified, coverage: unclassified, previous: remainder('previous'), recent: remainder('recent'),
			color: '#696f6d', words: [], clusters: [], neighbors: new Set(),
		});
	}

	const terms = (report.concepts ?? []).map(({ word, coverage, domains, support }, i) => {
		const complete = support.length && support.every(id => quotes.has(id));
		if (complete) support.forEach(id => cited.add(id));
		const confirmed = complete ? [...new Set(domains)].flatMap(id => byId.get(id) ?? []) : [];
		return { word, coverage, confirmed, support: complete ? support : [], key: 'term' + (i + 1) };
	});
	const citations = [...quotes.values()].filter(e => cited.has(e.id)).map((e, i) => ({ ...e, n: i + 1 }));
	const refs = (ids: string[]) => {
		const anchors = citations.filter(c => ids.includes(c.id)).map(c =>
			`<a href="#q${c.n}" title="${escape(c.path)}" aria-label="${tNow('atlas.sources')} ${c.n}">${serial(c.n)}</a>`);
		return anchors.length ? `<span class="refs">${anchors.join('')}</span>` : '';
	};

	const count = tNow('atlas.scope', {
		total: census.total, indexed: census.indexed, duplicates: census.duplicates,
		missing: census.missing, incomplete: census.incomplete,
	});
	const read = tNow('atlas.read', { notes: new Set(evidence.map(e => e.path)).size, parts: new Set(evidence.map(e => e.passageId ?? e.id)).size });
	const stopped = census.missing && census.missing===census.total ? tNow('discovery.noIndex') : report.stopped ? tNow(`atlas.${report.stopped}`) : '';
	const hub = [...domains].sort((a, b) => b.neighbors.size - a.neighbors.size)[0];
	const bridge = hub?.neighbors.size ? hub.name + ' ' + tNow('atlas.connects', { n: hub.neighbors.size }) :
		tNow('atlas.noRelation');
	return { report, domains, links, terms, citations, refs, bridge, hub, count, read, stopped };
}

export type AtlasView = ReturnType<typeof atlasView>;
