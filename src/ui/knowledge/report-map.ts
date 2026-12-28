/**
 * @file src/ui/knowledge/report-map.ts
 * @description 把单条判断的直接依据按主题和立场聚合，保留可定位的原句
 * @module ui/knowledge/report-map
 * @depends core/knowledge-proposals
 */
import type { Fact, Proposal } from '../../core/knowledge-proposals';

export interface Citation {
	id: number;
	path: string;
	line: number;
	fact: Fact;
}
export interface Finding {
	edge: Proposal;
	crossGroup: boolean;
	/** 追加授权的追查单独标记，图中不能误称为首轮对照。 */
	probe?: boolean;
	support: Citation[];
	against: Citation[];
	context: Citation[];
}
export interface ReportNode {
	label: string;
	coverage: number | null;
	side: 'support' | 'against';
	citations: Citation[];
	count: number;
}
interface Topic {
	title: string;
	paths: ReadonlySet<string>;
}

function mentions(text:string, word:string):boolean {
	if (!word) return false;
	if (!/\p{Script=Latin}/u.test(word)) return text.includes(word);
	// 缩写可以紧邻中文，但 failed 中的 ai 不能把付款记录归入 AI 主题。
	const token=/[\p{Script=Latin}\d_]/u;
	for (let at=text.indexOf(word); at>=0; at=text.indexOf(word,at+1)) {
		if (!token.test(text[at-1]??'') && !token.test(text[at+word.length]??'')) return true;
	}
	return false;
}

function topicFor(path: string, citations: Citation[], topics: readonly Topic[]): Topic | undefined {
	const eligible = topics.filter(t => t.title.trim() && t.paths.has(path));
	if (eligible.length <= 1) return eligible[0];
	// 多主题笔记只在原句明确指向一个主题时归组。标题中的多个代表词以间隔号分隔。
	const matches = eligible.filter(topic => topic.title.toLowerCase().split(' · ').some(word =>
		citations.some(({ fact }) => mentions(fact.quote.toLowerCase(),word.trim()))));
	return matches.length === 1 ? matches[0] : undefined;
}

/**
 * 同一篇笔记在一侧只计一次，保留该笔记的全部不同引文。背景材料不参与计票。
 * @param finding 已核对出处的单条判断
 * @param topics 由本次向量分析的去重来源组成的主题
 * @returns 支持和反例依次排列的节点，组内按证据篇数、主题覆盖降序排列
 */
export function reportNodes(finding: Finding, topics: readonly Topic[]): ReportNode[] {
	const seen = new Set<number>();
	const result: ReportNode[] = [];
	for (const side of ['support', 'against'] as const) {
		const byPath = new Map<string, Citation[]>();
		for (const cite of finding[side]) {
			if (seen.has(cite.id)) continue;
			seen.add(cite.id);
			const list = byPath.get(cite.path);
			if (list) list.push(cite);
			else byPath.set(cite.path, [cite]);
		}

		// 以主题对象或完整来源路径区分同名簇、同名笔记，标签只用于展示。
		const nodes = new Map<Topic | string, ReportNode>();
		for (const [path, citations] of byPath) {
			const topic = topicFor(path, citations, topics);
			const key = topic ?? path;
			const node = nodes.get(key) ?? {
				label: topic?.title ?? path.split(/[\\/]/).pop()!.replace(/\.md$/i, ''),
				coverage: topic?.paths.size ?? null, side, citations: [], count: 0,
			};
			node.citations.push(...citations);
			node.count++;
			nodes.set(key, node);
		}
		result.push(...[...nodes.values()].sort((a, b) => b.count - a.count || (b.coverage ?? 0) - (a.coverage ?? 0)));
	}
	return result;
}
