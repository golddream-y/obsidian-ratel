/**
 * @file src/core/knowledge-neighbors.ts
 * @description 以指定笔记为起点合并双向候选，不改写原有证据顺序
 * @module core/knowledge-neighbors
 */
import type { MiningLink } from './knowledge-mining';

/**
 * 每个起点只获得有限名额，A 推荐 B 不保证 B 也推荐 A。
 * 在已去重的候选中交替取两个方向，保留各自排名、依据与原文偏移。
 */
export function relatedToSource<T extends {link:MiningLink}>(rows: T[], path:string):T[] {
	if (!path) return rows;
	const outgoing=rows.filter(row=>row.link.a===path);
	const incoming=rows.filter(row=>row.link.b===path);
	const merged:T[]=[];
	for (let i=0;i<Math.max(outgoing.length,incoming.length);i++) {
		if (outgoing[i]) merged.push(outgoing[i]!);
		if (incoming[i]) merged.push(incoming[i]!);
	}
	return merged;
}
