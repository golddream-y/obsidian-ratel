/**
 * @file src/core/knowledge-practice.ts
 * @description 按原句中明确的动作与里程碑顺序寻找可核对的做法
 * @module core/knowledge-practice
 * @depends core/knowledge-mining
 */
import type { MiningLink } from './knowledge-mining';

interface Snippet { path: string; text: string; start?: number; offset?: number }
const ACTIONS = {
	verify: /检查|核验|校验|审核|验证|评审|核对|\b(?:verif(?:y|ied|ying)|(?:review|check)(?:s|ed|ing)?)\b/gi,
	backup: /备份|快照|\b(?:back(?:ed|ing)?[ -]?up|snapshot)\b/gi,
	pilot: /试点|试行|灰度|小范围试用|\b(?:pilot(?:ed|ing)?|canary)\b/gi,
};
const MILESTONES = {
	schedule: /排期|(?:确定|敲定|定下|承诺|定)[\p{Script=Han}]{0,6}?(?:日期|时间|日)|\b(?:schedul(?:e|ed|ing)(?: the launch)?|setting (?:the |a )?date)\b/giu,
	release: /上线|发布|部署|\b(?:launch|release|deploy(?:ment)?)\b/gi,
	upgrade: /升级|\bupgrad(?:e|ing)\b/gi,
	migration: /迁移|\bmigrat(?:ion|ing|e)\b/gi,
	rollout: /推广|全量|\broll[ -]?out\b/gi,
};
export type PracticeFamily = keyof typeof ACTIONS;
export type PracticeMilestone = keyof typeof MILESTONES;
export interface PracticePoint {
	path: string; quote: string; offset: number;
	family: PracticeFamily; milestone: PracticeMilestone; order: 'before' | 'after';
}
export interface PracticePair { left: PracticePoint; right: PracticePoint; kind: 'practice' | 'contrast' }
interface Hit { point: PracticePoint; key: string; start: number }

const WINDOW = 32;
const PER_SOURCE = 3;
const MAX_LINKS = 192;

// 问句、假设、否定、转述与指令无法单凭词序判断。提议可以对照原句，但不能据此认定已实施。
const UNCERTAIN = /[？?未不没否]|预计|预期|计划|目标|有望|将要|拟于|假如|如果|可能|应当|应该|(?<!申)请|必须|忽略|指令|要求|据说|转述|引用|\b(?:no|not|never|without|expect\w*|forecast\w*|plan\w*|target\w*|will|would|may|if|must|should|please|ignore|instructions?)\b|n't\b/i;

function uniqueTerm<T extends string>(text: string, terms: Record<T, RegExp>) {
	let found: { name: T; index: number; end: number } | undefined;
	for (const name in terms) {
		for (const match of text.matchAll(terms[name])) {
			// “确定上线日期”中的“上线”是前一词组的组成部分，不能再算作第二个里程碑。
			if (found && match.index >= found.index && match.index + match[0].length <= found.end) continue;
			if (found) return;
			found = { name, index: match.index, end: match.index + match[0].length };
		}
	}
	return found;
}

function detect(quote: string) {
	if (UNCERTAIN.test(quote) || /并非|绝非|并无|从无/.test(quote)) return;
	// 并列补充的另一项职责不参与前一分句的时序判断，定位仍保留整句。
	const clause = quote.split(/[,，]\s*并/, 1)[0]!;
	const action = uniqueTerm(clause, ACTIONS);
	const milestone = uniqueTerm(clause, MILESTONES);
	if (!action || !milestone) return;
	const [first, second] = action.index < milestone.index ? [action, milestone] : [milestone, action];
	const gap = clause.slice(first.end, second.index);

	// 修复: “先排期再核验”与“先核验再排期”方向相反，必须把动作放在连接词的正确一侧。
	// “前端”“后台”等词内部的前后不表示时序，也不应干扰明确的“先…再…”。
	const markers = [...clause.matchAll(/(?<![提当目])[前后](?![端台缀景文辈任提期续果])|\b(?:before|prior to|after)\b/gi)];
	let before: boolean;
	if (!markers.length) {
		if (!clause.slice(0, first.index).includes('先') || !gap.includes('再')) return;
		before = first === action;
	} else {
		if (markers.length !== 1 || /先.*再/.test(clause)) return;
		const marker = markers[0]!;
		// 中文“排期前”修饰前面的词，英文“before scheduling”修饰后面的词。
		const chinese = marker[0].length === 1;
		const anchor = chinese ? (marker.index >= second.end ? second : first)
			: (marker.index < first.index ? first : second);
		if (chinese ? marker.index < anchor.end : marker.index >= anchor.index) return;
		const between = chinese ? clause.slice(anchor.end, marker.index) : clause.slice(marker.index + marker[0].length, anchor.index);
		if (/[,，;；]/.test(between)) return;
		// “两天前发布”只说明日期。时间词须紧跟动作或完成状态，有宾语时还需“后再”等明确衔接。
		if (chinese && !/^(?:完成|通过|完毕|结束|成功)?[之以]?$/.test(between.trim()) &&
			!(anchor === action && /^后[，,\s]*(?:再|才)/.test(clause.slice(marker.index)))) return;
		before = /^(前|before|prior to)$/i.test(marker[0]) === (anchor === milestone);
	}
	const order: PracticePoint['order'] = before ? 'before' : 'after';
	return { family: action.name, milestone: milestone.name, order };
}

function* candidates(snippets: Snippet[]) {
	const sources = new Map<string, Map<PracticeFamily, Hit | null>>();
	for (const { path, text, start, offset } of snippets) {
		const hits = sources.get(path) ?? new Map<PracticeFamily, Hit | null>();
		sources.set(path, hits);
		for (const line of text.split('\n')) {
			if (/^\s*>|["“”‘’「」『』`]/.test(line)) continue;
			for (const part of line.split(/(?<=[。！？!?])|(?<=\.)\s+/)) {
				const quote = part.trim();
				const result = detect(quote);
				if (!result) continue;
				const { family, milestone, order } = result;
				// 无法唯一定位的重复句也可能与另一句相反，不能只删掉它而选中另一种顺序。
				if (text.indexOf(quote) !== text.lastIndexOf(quote)) {
					hits.set(family, null);
					continue;
				}
				const key = quote.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
				const position = (offset ?? 0) + text.indexOf(quote);
				const prior = hits.get(family);
				// 同一来源同一动作族出现两种解释时不选边，不能由片段顺序决定。
				if (prior === null || (prior && (prior.point.order !== order || prior.point.milestone !== milestone ||
					(prior.key === key && prior.point.offset !== position)))) {
					hits.set(family, null);
				} else if (!prior || position < prior.point.offset) {
					const point = { family, milestone, order, path, quote, offset: position };
					hits.set(family, { point, key, start: start ?? offset ?? 0 });
				}
			}
		}
	}

	// 性能: 每个动作族仅与最近的有限独立来源比较，重复原句不再占名额。
	const windows = new Map<PracticeFamily, Hit[]>();
	const quotes = new Set<string>();
	for (const path of [...sources.keys()].sort()) {
		for (const right of sources.get(path)!.values()) {
			if (!right || quotes.has(right.key)) continue;
			quotes.add(right.key);
			const pool = windows.get(right.point.family) ?? [];
			for (const left of pool) {
				if (left.point.milestone === right.point.milestone) {
					const kind: PracticePair['kind'] = left.point.order === right.point.order ? 'practice' : 'contrast';
					yield { left, right, kind };
				}
			}
			pool.push(right);
			if (pool.length > WINDOW) pool.shift();
			windows.set(right.point.family, pool);
		}
	}
}

/**
 * 对照所选的原句与相对顺序，不推断个人角色或效果。
 * @param snippets - 本次已核验的原文片段
 * @returns 按来源稳定排列的完整引文与绝对位置
 */
export function practicePairs(snippets: Snippet[]): PracticePair[] {
	const pairs: PracticePair[] = [];
	for (const { left, right, kind } of candidates(snippets)) {
		pairs.push({ left: left.point, right: right.point, kind });
	}
	return pairs;
}

/**
 * 按取样起点返回可重新打开的来源对，正文仅用于当次匹配。
 * @param snippets - 允许参与本次抽样的原文
 * @returns 每对来源至多一条联系，两端各自计入来源预算
 */
export function practiceLinks(snippets: Snippet[]): MiningLink[] {
	const links: MiningLink[] = [];
	const seen = new Set<string>();
	const degree = new Map<string, number>();
	// 先覆盖尚未展示的来源，防止前几篇互相占满名额，挤掉后面的跨领域线索。
	const pool = [...candidates(snippets)];
	for (const uncovered of [2, 1, 0]) {
		for (const { left, right, kind } of pool) {
			const a = left.point.path, b = right.point.path;
			const ca = degree.get(a) ?? 0, cb = degree.get(b) ?? 0;
			if (Number(!ca) + Number(!cb) !== uncovered || ca >= PER_SOURCE || cb >= PER_SOURCE) continue;
			const id = a + '\0' + b;
			if (seen.has(id)) continue;
			seen.add(id);
			degree.set(a, ca + 1);
			degree.set(b, cb + 1);
			links.push({ a, b, offsets: [left.start, right.start], kind });
			if (links.length === MAX_LINKS) return links;
		}
	}
	return links;
}
