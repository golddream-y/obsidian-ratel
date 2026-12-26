/**
 * @file src/core/knowledge-discoveries.ts
 * @description 按引文、方向和主张绑定模型发现，保留用户选中的关系及局部节点
 * @module core/knowledge-discoveries
 */
import { sha256 } from '../utils/hash';
import type { Excerpt, Fact } from './knowledge-evidence';
import type { Proposal } from './knowledge-proposals';
import { affected, factRange, type RelationIndex, type EvidenceSpan, type ReadRelations } from './knowledge-relations';
import { decodeReview, type FactReview } from './knowledge-review';

export interface Discovery extends Proposal {review?:FactReview; stale?:boolean}
export interface KnowledgeNode {
	source:number;
	action:string;
	side:'support'|'against'|'context';
	direction?:'from'|'to';
}
export interface KnowledgeSummary {
	kind:Proposal['kind'];
	claim:string;
	difference:string;
	nodes:KnowledgeNode[];
	corrected:boolean;
}
export interface KnowledgeItem extends KnowledgeSummary {paths:string[];offsets:number[]}
/** 与来源路径摘要同序。路径只在本次授权范围内解析，不落入决定文件。 */
export interface StoredDiscovery extends KnowledgeSummary {versions:string[];offsets:number[];scope:string}
export interface LocatedDiscovery extends StoredDiscovery {key:string;paths:string[]}
interface Binding {key:string;relation:RelationIndex;proposal:Proposal}

const digest=(value:unknown)=>sha256(JSON.stringify(value));

function allFacts(proposal:Proposal):Fact[] {
	return [...proposal.support,...proposal.against,...(proposal.dependencies??[])];
}

/** 从原文提取作用词。方向以事实对象确定，不依据界面的排列次序。 */
export function nodesOf(proposal:Proposal,reverse=false):KnowledgeNode[] {
	const from=reverse ? proposal.to : proposal.from;
	const to=reverse ? proposal.from : proposal.to;
	return allFacts(proposal).map(f=>({
		source:f.source, action:f.action,
		side:proposal.support.includes(f)?'support':proposal.against.includes(f)?'against':'context',
		direction:f===from?'from':f===to?'to':undefined,
	}));
}

async function bind(proposal:Proposal, parts:Excerpt[], scope:string, versions:string[]):Promise<Binding> {
	const facts=allFacts(proposal);
	const spans=await Promise.all(facts.map(f=>factRange(f,parts[f.source-1]!,versions[f.source-1]!)));
	const nodes=nodesOf(proposal);
	const sourceSet=parts.map(p=>p.path).sort();
	const lineage=await digest(['model-relation',1,sourceSet,proposal.kind]);
	// 重新编号和调换展示顺序不改变身份。调换方向或改变证据角色会产生独立判断。
	const positions=spans.map((span,i)=>JSON.stringify([span,nodes[i]!.side,nodes[i]!.direction]));
	// 编号只供单次响应解引用，条件与结果互换也要重新确认。
	const atoms=facts.map((f,i)=>JSON.stringify([positions[i],f.action,f.mode,!!f.concept]));
	const refs=(ids:string[]|undefined)=>(ids??[]).map(id=>atoms[facts.findIndex(f=>f.id===id)]).sort();
	const meanings=facts.map((f,i)=>JSON.stringify([
		atoms[i],refs(f.roleIds),refs(f.conditionIds),refs(f.resultIds),
	])).sort();
	// 引用的角色也决定拒绝的适用范围。只改措辞可沿用拒绝，条件变结果则须重新判断。
	const key=await digest([lineage,scope,meanings]);
	const assertion=await digest([proposal.claim,proposal.difference]);
	return {key,relation:{lineage,spans,assertion},proposal};
}

/** 管理一次分析的复核对象，过期的按钮无权改写新一轮结果。 */
export class DiscoveryBook {
	private rows=new Map<Discovery,Binding>();
	private constructor(readonly questions:string[]) {}

	/** 同一来源的副本、已被用户拒绝或改写的依据，不能用来提出新的关系。 */
	static async load(proposals:Proposal[],questions:string[],parts:Excerpt[],scope:string,versions:string[],
		read:ReadRelations,blocked:Set<Fact>):Promise<DiscoveryBook> {
		const book=new DiscoveryBook(questions);
		const eligible=proposals.filter(proposal=>{
			if (allFacts(proposal).some(f=>blocked.has(f))) return false;
			const witnesses=proposal.from && proposal.to ? [proposal.from,proposal.to] : proposal.support;
			return new Set(witnesses.map(f=>versions[f.source-1])).size>=2;
		});
		if (!eligible.length) return book;
		const items=await Promise.all(eligible.map(p=>bind(p,parts,scope,versions)));
		const stored=await read(items.map(({key,relation})=>({key,lineage:relation.lineage,assertion:relation.assertion})));
		const seen=new Set<string>();
		for (const item of items) {
			if (seen.has(item.key)) continue;
			seen.add(item.key);
			const value=stored.get(item.key);
			const review=value ? decodeReview(value,scope) : undefined;
			book.add(item,review,value!==undefined && !review);
		}
		return book;
	}

	private add(binding:Binding,review?:FactReview,stale=false):void {
		const {proposal}=binding;
		for (const fact of allFacts(proposal)) Object.freeze(fact);
		Object.freeze(proposal.support);
		Object.freeze(proposal.against);
		if (proposal.dependencies) Object.freeze(proposal.dependencies);
		this.rows.set(Object.freeze({...proposal,review,stale}),binding);
	}

	/** 只向面板提供可复核对象，不暴露持久化定位。 */
	list():Discovery[] {return [...this.rows.keys()];}
	/** 限定为当前面板实际展示的对象。 */
	get(row:Discovery):Binding|undefined {return this.rows.get(row);}

	/** 仅在持久化完成后更新界面，保留其他未提交的编辑。 */
	replace(row:Discovery,review?:FactReview):void {
		const binding=this.rows.get(row);
		if (!binding) throw new Error('发现已过期');
		this.rows.delete(row);
		this.add(binding,review);
	}

	/** 依据一旦改变，必须重新分析并核对，不能直接重新确认旧推断。 */
	invalidate(span:EvidenceSpan):void {
		for (const [row,binding] of this.rows) if (affected(binding.relation,span)) this.rows.delete(row);
	}
}
