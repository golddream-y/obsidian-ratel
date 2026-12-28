/**
 * @file src/core/knowledge-probe.ts
 * @description 从已核实的事实定位向量起点，为追加取材生成可单独授权的预览
 * @module core/knowledge-probe
 */
import { analysisOutputLimit, type Excerpt } from './knowledge-evidence';
import { SourceReadError, type KnowledgeSession, type AnalysisWorker } from './knowledge-session';
import type { TraceHit } from './knowledge-mining';
import { reviewFamily } from './knowledge-selection';
import { probeRoundSize, type ProbeMeta, type RoundResult } from './knowledge-rounds';

export interface ProbePreview extends ProbeMeta {
	anchor:Excerpt;
	candidates:readonly Excerpt[];
	withSignals:boolean;
}

type Seed=Pick<ProbePreview,'anchor'|'question'|'kind'>;

/** 优先用跨组核对后留下的问题，找不到时从最早的有效提取组中选一个。 */
export function probeSeed(result:RoundResult):Seed|undefined {
	if (result.stopped && result.stopped!=='insufficient') return;
	const synthesis=result.batches.find(b=>b.stage==='synthesis');
	for (const batch of synthesis?[synthesis,...result.batches]:result.batches) {
		const probe=batch.analysis.probe;
		if (!probe || !batch.analysis.facts.includes(probe.fact)) continue;
		const {fact,question,kind}=probe;
		const part=batch.excerpts[fact.source-1];
		if (!part || part.start===undefined) continue;
		const pos=part.text.indexOf(fact.quote);
		if (pos<0 || pos!==part.text.lastIndexOf(fact.quote)) continue;
		const line=part.line+part.text.slice(0,pos).split('\n').length-1;
		return {kind,question,anchor:Object.freeze({...part,text:fact.quote,line,offset:part.offset+pos})};
	}
	return undefined;
}

/** 用原始命中块检索，展示时只复用已核实引文。转接点若没进预览就丢弃对应候选。 */
export async function expandSeed(seed:Seed,session:KnowledgeSession,worker:AnalysisWorker,exclude:string[],
	withSignals:boolean,questions:string,context:number):Promise<ProbePreview|undefined> {
	const {anchor,kind,question}=seed;
	if (!worker.trace || anchor.start===undefined) return;
	let hits:TraceHit[];
	try {
		hits=await worker.trace({path:anchor.path,offset:anchor.start,exclude,kind});
	} catch {
		// 仅降级可选的向量查询。调用方仍须复查原有授权与来源，不能吞掉用户撤权。
		return;
	}
	const seen=new Set(exclude.map(reviewFamily));
	const candidates:Excerpt[]=[];
	const links:ProbeMeta['links'][number][]=[];
	for (const hit of hits.slice(0,8)) {
		const family=reviewFamily(hit.path);
		if (seen.has(family) || !Number.isFinite(hit.similarity) || hit.similarity<=0 || hit.similarity>1) continue;
		const from=hit.via===undefined ? 1 : candidates.findIndex(p=>p.path===hit.via)+2;
		if (hit.via!==undefined && !links.some(l=>l.from===1 && l.to===from)) continue;
		let part:Excerpt|undefined;
		try {
			[part]=await session.excerpts([hit.path],1,[hit.offset],undefined,{maxChars:240,skipOversize:true,forReview:true});
		} catch (error) {
			if (error instanceof SourceReadError) continue;
			throw error;
		}
		if (!part || anchor.text===part.text || candidates.some(p=>p.text===part.text)) continue;
		const link=Object.freeze({from,to:candidates.length+2,similarity:hit.similarity});
		const meta={question,kind,links:withSignals?[...links,link]:[]};
		const size=probeRoundSize([anchor,...candidates,part],questions,meta);
		if (!analysisOutputLimit(size,context)) continue;
		seen.add(family);
		candidates.push(Object.freeze(part));
		links.push(link);
		if (candidates.length===3) break;
	}
	if (!candidates.length) return;
	return Object.freeze({...seed,candidates:Object.freeze(candidates),links:Object.freeze(links),withSignals});
}

/** 只给实际勾选的材料编号。不发送未选转接点，也不把转接边误标成直连。 */
export function selectProbe(preview:ProbePreview,indices:number[],withSignals:boolean) {
	if (!indices.length || new Set(indices).size!==indices.length ||
		indices.some(i=>!Number.isSafeInteger(i) || !preview.candidates[i])) return;
	const {question,kind,anchor,candidates}=preview;
	const excerpts=[anchor,...indices.map(i=>candidates[i]!)];
	const order=[1,...indices.map(i=>i+2)];
	const links=withSignals && preview.withSignals ? preview.links.flatMap(link=>{
		const from=order.indexOf(link.from)+1,to=order.indexOf(link.to)+1;
		return from && to ? [{from,to,similarity:link.similarity}] : [];
	}) : [];
	return {excerpts,meta:{question,kind,links}};
}
