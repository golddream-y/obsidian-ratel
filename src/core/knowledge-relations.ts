/**
 * @file src/core/knowledge-relations.ts
 * @description 对照原句的版本定位、用户复核和依据变更后的撤回
 * @module core/knowledge-relations
 */
import { sha256 } from '../utils/hash';
import type { Excerpt, Fact } from './knowledge-evidence';
import type { PracticePair } from './knowledge-practice';
import type { StoredDiscovery } from './knowledge-discoveries';
import { decodeReview, type FactReview } from './knowledge-review';

export interface EvidenceSpan { source:string; start:number; end:number; fact?:string }
export interface RelationId { key:string; lineage:string; assertion?:string }
export interface RelationIndex {
	lineage:string;
	spans:EvidenceSpan[];
	assertion?:string;
	discovery?:StoredDiscovery;
	rejected?:boolean;
	stale?:boolean;
}
export type DecisionEffect = { relation:RelationIndex } | { changed:EvidenceSpan };
export interface ReviewedRelation extends PracticePair { review?:FactReview; stale?:boolean }
export type ReadRelations = (requests:RelationId[])=>Promise<Map<string,string|null>>;

/** 结构化发现按具体动作匹配，本地顺序只有原句范围，沿用区间判断。 */
export function affected(relation:RelationIndex, change:EvidenceSpan):boolean {
	return !relation.rejected && relation.spans.some(span=>span.source===change.source &&
		(!span.fact || span.fact===change.fact) && span.start<change.end && change.start<span.end);
}

async function range(path:string,version:string,start:number,quote:string):Promise<EvidenceSpan> {
	const source=await sha256(JSON.stringify([path,version]));
	return {source,start,end:start+quote.length};
}

/** 模型引文和本地原句都使用文件内的绝对字符范围，句子标点略有差异仍能失效。 */
export async function factRange(fact:Fact,part:Excerpt,version:string):Promise<EvidenceSpan> {
	const at=part.text.indexOf(fact.quote);
	if (at<0 || at!==part.text.lastIndexOf(fact.quote)) throw new Error('无法定位复核范围');
	const span=await range(part.path,version,part.offset+at,fact.quote);
	return {...span,fact:await sha256(JSON.stringify([fact.action,fact.mode,!!fact.concept]))};
}

interface Binding extends RelationId { pair:PracticePair; spans:EvidenceSpan[] }

/** 同一对照组的相同来源及做法可提示旧版存在。只有片段与来源版本完全相同时才读回文字。 */
async function bind(pair:PracticePair,paths:string[],scope:string,version:(path:string)=>string):Promise<Binding> {
	const points=[pair.left,pair.right].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
	const lineage=await sha256(JSON.stringify(['practice',1,paths,points.map(p=>p.path),pair.left.family,pair.left.milestone]));
	const spans=await Promise.all(points.map(p=>range(p.path,version(p.path),p.offset,p.quote)));
	const key=await sha256(JSON.stringify([lineage,scope,spans,points.map(p=>p.order)]));
	return {key,lineage,spans,pair};
}

/**
 * 只持有当前对照页的关系和写入凭据。每次替换对象后旧按钮立即失效。
 * 持久化层只接收定位摘要和区间，不接收候选原句。
 */
export class RelationBook {
	private readonly rows=new Map<ReviewedRelation,Binding>();

	/** 无候选时不读取关系记录，也不增加正文或模型请求。 */
	static async load(pairs:PracticePair[],parts:Excerpt[],scope:string,version:(path:string)=>string,
		read:ReadRelations):Promise<RelationBook> {
		const book=new RelationBook();
		if (!pairs.length) return book;
		const paths=parts.map(p=>p.path).sort();
		const bindings=await Promise.all(pairs.map(pair=>bind(pair,paths,scope,version)));
		const stored=await read(bindings.map(({key,lineage})=>({key,lineage})));
		for (const binding of bindings) {
			const value=stored.get(binding.key);
			const review=value ? decodeReview(value,scope) : undefined;
			book.add(binding,review,value!==undefined && !review);
		}
		return book;
	}

	private add(binding:Binding,review?:FactReview,stale=false):void {
		const {pair}=binding;
		Object.freeze(pair.left);
		Object.freeze(pair.right);
		this.rows.set(Object.freeze({...pair,review,stale}),binding);
	}

	/** 按原先的候选次序返回对象，复核不会让其他行跳动。 */
	list():ReviewedRelation[] {
		return [...this.rows.keys()].sort((a,b)=>a.left.path.localeCompare(b.left.path) ||
			a.right.path.localeCompare(b.right.path) || a.left.family.localeCompare(b.left.family));
	}

	/** 绑定对象身份，忽略界面传回的路径和版本参数。 */
	get(row:ReviewedRelation):Binding | undefined {return this.rows.get(row);}

	/** 确认持久化成功后再替换本次结果。 */
	replace(row:ReviewedRelation,review?:FactReview,stale=false):void {
		const binding=this.rows.get(row);
		if (!binding) throw new Error('关系已过期');
		this.rows.delete(row);
		this.add(binding,review,stale);
	}

	/** 与落盘失效使用同一判定，未复核的线索无需撤回决定。 */
	invalidate(change:EvidenceSpan):void {
		for (const [row,binding] of [...this.rows]) {
			if (row.review && row.review.kind!=='rejected' && affected(binding,change)) this.replace(row,undefined,true);
		}
	}

	/** 全部清除后保留当前候选，旧对象和决定都不能复用。 */
	reset():void {
		for (const row of [...this.rows.keys()]) this.replace(row);
	}
}
