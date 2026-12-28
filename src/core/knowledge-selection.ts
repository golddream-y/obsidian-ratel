/**
 * @file src/core/knowledge-selection.ts
 * @description 从有限向量候选中轮选不重复的原文对，供多轮复核
 * @module core/knowledge-selection
 * @depends core/knowledge-mining
 */
import type { MiningLink, MiningResult } from './knowledge-mining';

/** 原有 56 MiB 代表块预算。每行预留向量和 2 KiB 的定位、标题开销。 */
export function representativeCapacity(dimensions:number):number {
	if (!Number.isSafeInteger(dimensions) || dimensions<1) throw new Error('无效的分析维度');
	const capacity=Math.floor(56*1024*1024/(dimensions*4+2048));
	if (!capacity) throw new Error('超出分析预算');
	return capacity;
}

/** 只折叠同目录下显式标注的版本。保留普通日期、序号和不同项目的同名记录。 */
export function reviewFamily(path:string):string {
	const name=path.normalize('NFKC').toLowerCase().replace(/\.md$/,'');
	const stem=name.replace(/(?:[\s._(-]+|(?<=\p{Script=Han}))(?:v(?:ersion)?|版本)\s*\d+(?:\.\d+)*\)?$/u,'');
	return stem.endsWith('/') ? name : stem;
}

/**
 * 轮选近邻与跨主题对照。每个版本家族只取一篇，优先覆盖尚未看过的向量簇。
 * @param result 本轮索引返回的来源、定位与候选
 * @param limit 可送审组数。模型调用与费用仍由宿主另行限制
 * @returns 已核对代表块定位的向量候选，不将随机探索当成关系证据
 */
export function selectReviewLinks(result:MiningResult, limit:number):MiningLink[] {
	if (!Number.isSafeInteger(limit) || limit<1) return [];
	const offsets=new Map(result.files.map(f=>[f.path,f.offsets]));
	const selected:MiningLink[]=[];
	const used=new Set<string>();
	const visits=new Map<number,number>();
	// 关键路径:缺失定位时不能用文件开头代替原来命中的代表块。
	const candidates=result.links.flatMap(link=>{
		if (link.kind!=='semantic' && link.kind!=='crossTopic') return [];
		const positions=link.offsets;
		if (positions?.length!==2 || !positions.every((v,i)=>Number.isSafeInteger(v) && v>=0 &&
			offsets.get(i===0?link.a:link.b)?.includes(v))) return [];
		const a=reviewFamily(link.a), b=reviewFamily(link.b);
		if (a===b) return [];
		// 排序仅供选材。相似度不能当作关系可信度，也不能替换原句核验。
		const score=(link.similarity??0)+(link.centrality??0);
		if (!Number.isFinite(score)) return [];
		return [{a,b,link,score}];
	});
	const semantic=candidates.filter(c=>c.link.kind==='semantic');
	const cross=candidates.filter(c=>c.link.kind==='crossTopic');
	// 修复:最相近的两篇可能刚好占用唯一跨主题来源。若预算可容纳两组，首组优先给后者留位。
	const first=limit>1 && cross.length ? semantic.filter(({a,b})=>
		cross.some(c=>c.a!==a && c.b!==a && c.a!==b && c.b!==b)) : [];
	const pick=(pool:typeof candidates)=>{
		let best:typeof candidates[number]|undefined;
		let least=Infinity;
		for (const item of pool) {
			if (used.has(item.a) || used.has(item.b)) continue;
			const [left,right]=item.link.clusters??[];
			const repeats=(left===undefined?0:visits.get(left)??0)+(right===undefined?0:visits.get(right)??0);
			if (best && (repeats>least || (repeats===least && item.score<=best.score))) continue;
			best=item;
			least=repeats;
		}
		return best;
	};
	// 性能:只在最多 64 × 8 条已有候选上轮选，不回扫原始向量或配对全部文件。
	while (selected.length<limit) {
		const near=selected.length===0 && first.length ? first : semantic;
		const best=selected.length%2===0 ? pick(near)??pick(cross) : pick(cross)??pick(near);
		if (!best) break;
		selected.push(best.link);
		used.add(best.a);
		used.add(best.b);
		for (const bucket of new Set(best.link.clusters)) visits.set(bucket,(visits.get(bucket)??0)+1);
	}
	return selected;
}
