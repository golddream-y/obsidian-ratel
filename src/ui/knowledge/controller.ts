/**
 * @file src/ui/knowledge/controller.ts
 * @description 绑定面板与一次受限梳理，保证用户看到的证据和即将使用的内容一致
 * @module ui/knowledge/controller
 */
import { KnowledgeSession, type MiningHost, type MiningScope, type Overview } from '../../core/knowledge-session';
import { practiceLinks, type MiningLink } from '../../core/knowledge-mining';
import { analyzeEvidence, requestSize, type Excerpt } from '../../core/knowledge-evidence';
import { decodeReview, encodeReview, restoreReview, reviewKeys, type FactReview, type ReviewedFact, type ReviewKeys } from '../../core/knowledge-review';
import { practicePairs } from '../../core/knowledge-practice';
import { factRange, RelationBook, type DecisionEffect, type ReadRelations, type ReviewedRelation } from '../../core/knowledge-relations';
import type { LLMClient } from '../../ports/llm';
import { sha256 } from '../../utils/hash';
import type { Comparison, KnowledgeActions } from './actions';

interface MiningModel { label:string; route?:string; context:number; client:Pick<LLMClient,'chat'> }
interface Services {
	host():MiningHost;
	check():Promise<boolean>;
	clearCache?():Promise<void>;
	model():MiningModel | undefined;
	open(part:Excerpt):Promise<void>;
	save(markdown:string):Promise<void>;
	insert?:(markdown:string)=>void;
	decisions:{
		readMany(keys:string[]):Promise<Map<string,string>>;
		readRelations:ReadRelations;
		write(key:string,value:string,paths:string[],active:()=>boolean,effect?:DecisionEffect):Promise<void>;
		clear():Promise<void>;
	};
}

function expired():never { throw new Error('过期的知识梳理操作'); }

/** 面板只获得用户预览过的资料。标识和模型路由在使用前后分别复查。 */
export class KnowledgeController implements KnowledgeActions {
	private session?:KnowledgeSession;
	private overview?:Overview;
	private selection?: {
		parts:Excerpt[]; scope:string; model:string; route?:string; offsets?:number[];
		factKeys?:Map<ReviewedFact,ReviewKeys>;
		book:RelationBook;
	};
	private seq=0;
	private changed?:()=>void;
	private analyzing=false;
	readonly insert?: (text:string)=>Promise<void>;
	constructor(private readonly services:Services) {
		if (services.insert) this.insert=async text=>{
			await this.revalidate();
			services.insert!(text);
		};
	}

	/** 用当前范围过滤其他笔记的高频保存事件。 */
	includes(path:string):boolean {return this.session?.includes(path)??false;}

	/** 界面订阅撤权和文档失效事件。 */
	onInvalidated(fn:()=>void):()=>void {this.changed=fn;return ()=>{this.changed=undefined;};}
	/** 撤回全部派生信息，包括已缓存的页面和对照。 */
	invalidate(keepRepresentatives=false):void {
		this.cancel(keepRepresentatives && !!this.overview);
		this.changed?.();
	}
	/** 用户主动停止后，不接受迟到的模型或分析结果。 */
	cancel(keepRepresentatives=false):void {
		this.seq++;
		this.selection=undefined;
		this.overview=undefined;
		this.session?.cancel(keepRepresentatives);
		this.session=undefined;
	}
	/** 在当前页结束时让出索引读取。 */
	pause(value:boolean):void {this.session?.pause(value);}

	private async checked(seq:number):Promise<KnowledgeSession> {
		const session=this.session;
		if (!session || !await this.services.check() || seq!==this.seq || session.signal.aborted) expired();
		return session;
	}

	/** 由显式点击启动。稳定范围在当前面板内复用完成的代表块。 */
	async scan(scope:MiningScope,progress:(done:number,total:number)=>void):Promise<Overview> {
		const seq=++this.seq;
		this.overview=undefined;
		this.selection=undefined;
		this.session?.cancel(true);
		const session=this.session=new KnowledgeSession(this.services.host());
		await this.checked(seq);
		const overview=await session.scan(scope,progress);
		await this.checked(seq);
		this.overview=overview;
		return overview;
	}

	/** 每轮从不同主题轮换取代表，补充未分类来源。 */
	async sample():Promise<{links:MiningLink[];count:number}> {
		const seq=this.seq;
		const session=await this.checked(seq);
		const result=this.overview??expired();
		const set=new Set<string>();
		const groups=result.topics.map(t=>t.paths).concat([result.files.map(f=>f.path)]);
		for (let i=0; i<result.files.length && set.size<64;i++) {
			for (const group of groups) {
				if (group[i]) set.add(group[i]!);
				if (set.size>=64) break;
			}
		}
		const parts=await session.excerpts([...set],2);
		await session.verify();
		await this.checked(seq);
		return {links:practiceLinks(parts),count:new Set(parts.map(p=>p.path)).size};
	}

	/** 仅为用户所选内容建立一次有期限的预览。 */
	async compare(paths:string[],offsets?:number[]):Promise<Comparison> {
		const seq=++this.seq;
		this.selection=undefined;
		const session=await this.checked(seq);
		if (!paths.length || paths.length>3) expired();
		const parts=await session.excerpts(paths,1,offsets);
		if (parts.length!==new Set(paths).size) expired();
		const key=await sha256(JSON.stringify(parts.map(p=>[p.path,p.offset,p.text]).sort()));
		const versions=parts.map(p=>[p.path,session.sourceVersion(p.path)]).sort();
		const scope=await sha256(JSON.stringify([key,versions]));
		// 片段外的正文变化也可能推翻整组判断。旧格式没有全文版本，不能自动回填。
		const stored=await this.services.decisions.readMany([scope,key]);
		const book=await RelationBook.load(practicePairs(parts),parts,scope,path=>session.sourceVersion(path),
			requests=>this.services.decisions.readRelations(requests));
		await session.verify();
		await this.checked(seq);
		const target=this.services.model();
		const model=target?.label??'';
		this.selection={parts,scope,model,route:target?.route,offsets,book};
		return {excerpts:parts,decision:stored.get(scope)??'',legacyDecision:stored.get(key),model,estimated:requestSize(parts)};
	}

	/** 只取当前已核验的两处原句，未选中材料或已关闭时不保留旧结果。 */
	relations():ReviewedRelation[] {
		const {selection,session}=this;
		if (!selection || !session) return [];
		try {
			for (const part of selection.parts) session.sourceVersion(part.path);
			return selection.book.list();
		} catch {return [];}
	}

	/** 用户对关系的判断独立于单项事实，不触发模型调用、原文写入或整组草稿变更。 */
	async reviewRelation(row:ReviewedRelation,review:FactReview | null):Promise<void> {
		const {session,current}=await this.revalidate();
		const {book,scope,parts}=current;
		const binding=book.get(row)??expired();
		const value=encodeReview(review,scope);
		const active=()=>this.selection===current && book.get(row)===binding &&
			parts.every(part=>!!session.sourceVersion(part.path));
		if (!active()) expired();
		await this.services.decisions.write(binding.key,value,parts.map(p=>p.path),active,{
			relation:{lineage:binding.lineage,spans:binding.spans,rejected:review?.kind==='rejected'},
		});
		if (!active()) expired();
		book.replace(row,decodeReview(value,scope));
	}

	private async revalidate() {
		const seq=this.seq;
		const current=this.selection??expired();
		const session=await this.checked(seq);
		const now=await session.excerpts(current.parts.map(p=>p.path),1,current.offsets);
		if (JSON.stringify(now)!==JSON.stringify(current.parts)) expired();
		await session.verify();
		await this.checked(seq);
		return {session,current};
	}

	/** 只有显式操作才发送预览的原文。模型变更要求重新预览。 */
	async analyze():Promise<ReviewedFact[]> {
		if (this.analyzing) expired();
		this.analyzing=true;
		try {
			const {session,current}=await this.revalidate();
			current.factKeys=undefined;
			const model=this.services.model();
			if (!model || model.label!==current.model || model.route!==current.route) expired();
			const abort=new AbortController();
			const stop=()=>abort.abort();
			const signal=session.signal;
			signal.addEventListener('abort',stop,{once:true});
			const timer=window.setTimeout(stop,60_000);
			try {
				const facts=await analyzeEvidence(model.client,current.parts,abort.signal,model.context);
				if (signal.aborted || this.selection!==current) expired();
				// 关键路径:不使用模型返回的序号作存储键。同一原句中的不同动作分别复核。
				const entries=await Promise.all(facts.map(async fact=>{
					const part=current.parts[fact.source-1]!;
					const keys=await reviewKeys(fact,part,session.sourceVersion(part.path),current.scope);
					return [keys.fact,{keys,fact}] as const;
				}));
				const unique=new Map(entries);
				if (signal.aborted || this.selection!==current) expired();
				const stored=await this.services.decisions.readMany([...unique.values()].flatMap(({keys})=>[keys.fact,keys.correction]));
				await this.revalidate();
				if (this.selection!==current) expired();
				current.factKeys=new Map();
				for (const {keys,fact} of unique.values()) {
					const review=restoreReview(keys,stored,current.scope);
					const item=Object.freeze(review ? {...fact,review} : fact);
					current.factKeys.set(item,keys);
				}
				return [...current.factKeys.keys()];
			} finally {
				window.clearTimeout(timer);
				signal.removeEventListener('abort',stop);
			}
		} finally {this.analyzing=false;}
	}

	/** 只接受当前分析实际展示的对象。写入与撤销只影响这一来源中的一个动作。 */
	async reviewFact(fact:ReviewedFact,review:FactReview | null):Promise<void | FactReview> {
		const {session,current}=await this.revalidate();
		const keys=current.factKeys?.get(fact)??expired();
		const value=encodeReview(review,current.scope);
		const part=current.parts[fact.source-1]!;
		const changed=review?.kind==='confirmed' ? undefined : await factRange(fact,part,session.sourceVersion(part.path));
		const key=review===null ? keys.selected??expired() : review.kind==='corrected' ? keys.correction : keys.fact;
		const dependencies=key===keys.correction ? current.parts : [current.parts[fact.source-1]!];
		// 写入可能因其他操作排队。不能仅依赖宿主异步派发的撤权通知。
		const active=()=>!this.analyzing && this.selection===current && current.factKeys?.get(fact)===keys
			&& current.parts.every(part=>!!session.sourceVersion(part.path));
		if (!active()) expired();
		await this.services.decisions.write(key,value,dependencies.map(part=>part.path),active,changed ? {changed} : undefined);
		if (!active()) expired();
		if (changed) current.book.invalidate(changed);
		if (!review && key===keys.correction && keys.underlying) {
			const remaining=keys.underlying;
			keys.selected=keys.fact;
			keys.underlying=undefined;
			return remaining;
		}
		keys.selected=review ? key : undefined;
		return undefined;
	}

	/** 定位之前重读原文，拒绝传入未预览过的位置。 */
	async open(part:Excerpt):Promise<void> {
		const {current}=await this.revalidate();
		const found=current.parts.find(p=>p.path===part.path && p.offset===part.offset);
		if (!found) expired();
		await this.services.open(found);
	}
	/** 纠正仅在相同证据组中复用，绝不拼接到外发请求。 */
	async remember(decision:string):Promise<void> {
		const {session,current}=await this.revalidate();
		const active=()=>this.selection===current && current.parts.every(part=>!!session.sourceVersion(part.path));
		await this.services.decisions.write(current.scope,decision.trim(),current.parts.map(p=>p.path),active);
		if (!active()) expired();
	}
	/** 取消当前任务后删除可重建的本地代表。 */
	async clearCache():Promise<void> {
		this.cancel();
		await this.services.clearCache?.();
	}
	/** 即使证据已撤权，也能清理本地决定。 */
	async forget():Promise<void> {
		await this.services.decisions.clear();
		if (this.selection) {
			this.selection.factKeys=undefined;
			this.selection.book.reset();
		}
	}
	/** 保存前再验版本，宿主只能创建新笔记。 */
	async save(markdown:string):Promise<void> {
		await this.revalidate();
		await this.services.save(markdown);
	}
}
