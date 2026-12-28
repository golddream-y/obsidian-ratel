/**
 * @file src/core/knowledge-vectors.ts
 * @description 两种本地分析共用的向量归一化和标题词拆分
 * @module core/knowledge-vectors
 */
import type { MiningRow } from './knowledge-mining';

/** 单位向量内积即余弦相似度。 */
export function dot(a: Float32Array, b: Float32Array): number {
	let sum = 0;
	for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
	return sum;
}
/** 错维由入口拒绝，此处额外拒绝零向量和非有限值。 */
export function unit(v: Float32Array): Float32Array {
	const n = Math.sqrt(dot(v,v));
	if (!Number.isFinite(n) || !n) throw new Error('无效的分析向量');
	return v.map(x => x / n);
}

const stop = /^(?:工作|周报|月报|日报|记录|笔记|总结|本周|下周|项目|目录|内容|章节|起点|the|note|notes|weekly|report|and|for|[年月日])$/i;
/** 标题按来源提词。全库统计可传入分词器，旧版探索沿用双字补词。 */
export function terms(row: Pick<MiningRow,'path'|'headingPath'>, splitHan?:(word:string)=>readonly string[]): Set<string> {
	const title = row.path.split('/').pop()!.replace(/\.md$/i,'');
	const words = new Set<string>();
	for (const part of [title,...row.headingPath].join(' ').match(/[\p{Script=Han}]+|[a-z][a-z0-9+#-]*/giu) ?? []) {
		const w = part.toLowerCase();
		if (w.length < 2 || stop.test(w)) continue;
		if (w.length <= 20) words.add(w);
		if (words.size>=64) break;
		if (!/^\p{Script=Han}/u.test(w)) continue;
		// 修复:全库频次不能把两个中文词首尾拼出的碎片当成概念。
		if (splitHan) {
			if (w.length>2) for (const term of splitHan(w)) {
				if (term.length>=2 && term.length<=20 && !stop.test(term)) words.add(term);
				if (words.size>=64) break;
			}
		} else for (let i=0; i<w.length-1 && words.size<64; i++) {
			const pair = w.slice(i,i+2);
			if (!stop.test(pair)) words.add(pair);
		}
		if (words.size >= 64) break;
	}
	return words;
}
