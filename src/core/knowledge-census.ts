/**
 * @file src/core/knowledge-census.ts
 * @description 用本轮索引快照补齐授权覆盖和两期主归属分布
 * @module core/knowledge-census
 * @depends core/knowledge-session, core/knowledge-atlas
 */
import type { Census } from './knowledge-atlas';
import type { Overview } from './knowledge-session';

const PERIOD=30*86_400_000;

/** 候选选材和主归属计数共用左闭右开的最后修改时段。 */
export function censusPeriod(time:number,end:number):'previous'|'recent'|undefined {
	if (time>=end-2*PERIOD && time<end) return time<end-PERIOD?'previous':'recent';
	return undefined;
}

/**
 * 按最后修改时间比较两个连续的 30 天窗口，未归类来源也进入对应分母。
 * @param overview 同一次全量扫描的本地结果
 * @param modified 从扫描快照取毫秒时间，不读取文件正文
 * @param now 两个窗口的右开截止点
 * @returns 不含向量的全量统计，来源和精确时间仍只供本地使用
 */
export function buildCensus(overview:Overview,modified:(path:string)=>number,now=overview.censusEnd??Date.now()):Census {
	const windows={start:now-2*PERIOD,split:now-PERIOD,end:now,previous:0,recent:0};
	const {total,duplicates}=overview;
	// 旧实验的手工清单和代表块抽样均不具备全量归属信息，禁止拿来充当全库分母。
	const snapshot=overview.census;
	const missing=overview.limited && !snapshot ? total : overview.skipped;
	const indexed=snapshot ? overview.files.length : 0;
	const incomplete=total-missing-duplicates-indexed;
	const periods=new Map<string,'previous'|'recent'>();
	if (snapshot) for (const {path} of overview.files) {
		const key=censusPeriod(modified(path),now);
		if (key) {
			windows[key]++;
			periods.set(path,key);
		}
	}
	let unclassified=indexed;
	const clusters=(snapshot?.clusters??[]).map(cluster=>{
		const counts={previous:0,recent:0};
		for (const path of cluster.primaryPaths) {
			const period=periods.get(path);
			if (period) counts[period]++;
			unclassified--;
		}
		return {...cluster,...counts};
	});
	const votes=snapshot?.votes?.map(({path,members})=>({path,members,period:periods.get(path)}));
	return {total,duplicates,missing,indexed,incomplete,unclassified,windows,clusters,votes,
		terms:snapshot?.terms??[],links:snapshot?.links??[]};
}
