/**
 * @file src/core/knowledge-task.ts
 * @description 把一次局部向量扫描绑定到明确预览过的分组、模型与额度
 * @module core/knowledge-task
 */
import type { LLMClient } from '../ports/llm';
import { KnowledgeSession, SourceReadError, type MiningHost, type MiningScope, type Overview } from './knowledge-session';
import { selectReviewLinks } from './knowledge-selection';
import { signalLookup, type PairSignal } from './knowledge-signals';
import { KnowledgeBudget, sumReviewCosts, type BudgetLimits } from './knowledge-budget';
import { analysisOutputLimit, excerptAt, type Excerpt } from './knowledge-evidence';
import { probeRoundSize, reviewRoundSize, runKnowledgeRounds, runProbeRound, type RoundResult } from './knowledge-rounds';
import { expandSeed, probeSeed, selectProbe, type ProbePreview } from './knowledge-probe';
export type { ProbePreview } from './knowledge-probe';

export interface ReviewModel {
	label:string;
	route:string;
	client:Pick<LLMClient,'chat'>;
	context:number;
}
export interface MiningPreview {
	overview:Overview;
	groups:Excerpt[][];
	readonly signals?:readonly PairSignal[];
	questions:string;
	model?:string;
}

const GROUP_LIMIT=4;
function expired():never { throw new Error('分析预览已失效'); }

/** 在已读片段中收缩到完整句或完整表格。保留命中位置和原文行号，不再读一次笔记。 */
function focused(part:Excerpt):Excerpt {
	if (part.text.split('\n',1)[0]!.includes('|')) return part;
	const start=Math.max(0,Math.min(part.text.length-1,(part.start??part.offset)-part.offset));
	let low=1,high=part.text.length-1;
	let best=part;
	while (low<=high) {
		const limit=Math.floor((low+high)/2);
		const hit=excerptAt(part.path,part.text,start,limit);
		if (!hit) {low=limit+1;continue;}
		best={...part,text:hit.text,offset:part.offset+hit.offset,line:part.line+hit.line};
		high=limit-1;
	}
	return best;
}

/** 用派发时的 UTF-8 口径先尝试完整材料。超限时允许两侧长度不对称。 */
function fitPair(parts:Excerpt[],questions:string,context:number,stats?:PairSignal):Excerpt[]|undefined {
	const fits=(pair:Excerpt[])=>pair[0]!.text!==pair[1]!.text &&
		analysisOutputLimit(reviewRoundSize(pair,questions,stats),context)>0;
	if (fits(parts)) return parts;
	const a=parts[0]!, b=parts[1]!;
	const left=focused(a),right=focused(b);
	return [[a,right],[left,b],[left,right]]
		.sort((x,y)=>y[0]!.text.length+y[1]!.text.length-x[0]!.text.length-x[1]!.text.length).find(fits);
}

/**
 * 首轮和最多一次追加取材分别授权，不把来源正文和包含请求头的模型配置放入对话记录。
 * 扫描、预览与派发绑定到同一来源快照，限制读取候选数，避免逐篇回读整个库。
 */
export class KnowledgeTask {
	private readonly session:KnowledgeSession;
	private readonly budget=new KnowledgeBudget();
	private plan?:MiningPreview;
	private route?:string;
	private context=0;
	private started=false;
	private used=false;
	private released=false;
	private stopIdle?:()=>void;
	private next?:{
		first:RoundResult; limits:BudgetLimits; withSignals:boolean;
		recheck:(metadataOnly?:boolean)=>Promise<void>; preparing?:boolean; preview?:ProbePreview;
	};

	constructor(private readonly host:MiningHost,private readonly questions:string,private readonly current:()=>Promise<boolean>,
		private readonly model:()=>ReviewModel|undefined) {
		// 局部分组只核验已选来源，不把整套选材和写作方法挤进原文预算。
		this.session=new KnowledgeSession(host);
	}

	/** 将失效事件限制到本次范围内。 */
	includes(path:string):boolean {return this.session.includes(path);}

	/** 终止线程、在途请求及所有尚未派发的请求。 */
	cancel():void {
		this.started=true;
		this.release();
		this.next=undefined;
		this.session.cancel(true);
		this.plan=undefined;
	}

	private release():void {
		this.stopIdle?.();
		this.stopIdle=undefined;
		if (!this.released) this.host.worker.dispose();
		this.released=true;
	}

	/** 用户停在首轮预览时最多保留十分钟。过期后仍可复核已经预览的材料。 */
	private waitForTrace():void {
		const timers=typeof window==='undefined'?{setTimeout,clearTimeout}:window;
		const id=timers.setTimeout(()=>this.release(),600_000);
		if (typeof id==='object') id.unref?.();
		this.stopIdle=()=>timers.clearTimeout(id);
	}

	/** 本地扫描只对有限数量的向量候选核对全文版本，不调用模型。 */
	async prepare(scope:MiningScope,progress?:(done:number,total:number)=>void):Promise<MiningPreview> {
		if (this.started) expired();
		this.started=true;
		if (!await this.current() || this.session.signal.aborted) expired();
		const end=Math.min(Date.now(),scope.until??Infinity);
		const overview=await this.session.scan(scope,progress);
		const model=this.model();
		this.route=model?.route;
		this.context=model?.context??0;
		const groups:Excerpt[][]=[];
		const signals:PairSignal[]=[];
		const fallback:{parts:Excerpt[];stats:PairSignal}[]=[];
		const lookup=signalLookup(overview,path=>this.session.sourceModified(path),end);
		const context=model?.context??8000;
		for (const link of selectReviewLinks(overview, GROUP_LIMIT*2)) {
			const stats=lookup(link);
			const parts=await this.session.excerpts([link.a,link.b],1,link.offsets,undefined,{maxChars:480,skipOversize:true,forReview:true});
			if (parts.length!==2 || parts[0]!.text===parts[1]!.text) continue;
			const pair=fitPair(parts,this.questions,context,stats);
			if (!pair) {
				if (stats && !groups.length && fallback.length<GROUP_LIMIT) {
					const plain=fitPair(parts,this.questions,context);
					if (plain) fallback.push({parts:plain,stats});
				}
				continue;
			}
			// 跳过某一组时同步跳过其统计，绝不靠最初的候选序号绑定来源。
			groups.push(pair);
			if (stats) signals.push(stats);
			if (groups.length===GROUP_LIMIT) break;
		}
		// 全部超限时保留可单独发送的原句。报价仍按当前勾选状态，须由用户自行关闭统计。
		if (!groups.length) for (const {parts,stats} of fallback) {
			groups.push(parts);
			signals.push(stats);
		}
		await this.check();
		if (model && groups.length && this.host.worker.trace) this.waitForTrace();
		else this.release();
		// 界面只选组号。冻结每一段，避免预览后替换路径、正文或顺序。
		for (const group of groups) {
			group.forEach(part=>Object.freeze(part));
			Object.freeze(group);
		}
		Object.freeze(groups);
		// 旧分析结果若缺少逐组特征，整个任务回退到已预览的纯原文，避免错配。
		const aligned=signals.length && signals.length===groups.length ? Object.freeze(signals) : undefined;
		this.plan=Object.freeze({overview,groups,signals:aligned,questions:this.questions,model:model?.label});
		return this.plan;
	}

	/** 按第一笔实际派发量显示报价，余下请求按同一额度逐次预留。 */
	quote(index:number,limits:BudgetLimits,withSignals=true) {
		const parts=this.plan?.groups[index];
		if (!parts || !this.context) return;
		const size=reviewRoundSize(parts,this.questions,withSignals ? this.plan?.signals?.[index] : undefined);
		return this.budget.preview(size,analysisOutputLimit(size,this.context),limits);
	}

	/** 选中各组按实际输入报价。跨组原句尚未抽取，按单次上限保守估计，不从额度中扣款。 */
	estimate(indices:number[],limits:BudgetLimits,withSignals=true):string|undefined {
		const costs=indices.map(index=>this.quote(index,limits,withSignals)?.cost);
		if (indices.length>1) costs.push(this.budget.preview(4000,1200,limits).cost);
		return sumReviewCosts(costs);
	}

	/** 输出、发送、加入草稿前复核，失效时不展示迟到结果。 */
	async check():Promise<void> {
		await this.session.verify();
		if (!await this.current() || this.session.signal.aborted) expired();
	}

	/** 只返回已预览原文的内容版本，供原会话发送前再次验证。 */
	version(path:string):string {return this.session.sourceVersion(path);}

	/** 指定预览中的组号，所有轮次只使用这些组的原文。 */
	async analyze(indices:number[],limits:BudgetLimits,progress?:(step:number,total:number)=>void,withSignals=true) {
		const plan=this.plan;
		if (!plan || this.used || !indices.length || new Set(indices).size!==indices.length) expired();
		this.used=true;
		const fixedLimits={...limits};
		const groups=indices.map(index=>{
			if (!Number.isSafeInteger(index)) expired();
			return plan.groups[index]??expired();
		});
		const preview=withSignals ? plan.signals : undefined;
		const signals=preview && indices.map(index=>preview[index]??expired());
		const model=this.model();
		if (!model || model.route!==this.route || model.label!==plan.model || model.context!==this.context) expired();
		const permitted=new Map(groups.flat().map(part=>[part.path,part]));
		const check=async(parts:Excerpt[])=>{
			// 每轮只核对即将发送或刚返回的来源。合并时保持原句和原始偏移之间的对应。
			for (const part of parts) {
				const original=permitted.get(part.path)??expired();
				const pos=part.offset-original.offset;
				if (pos<0 || !original.text.startsWith(part.text,pos)) expired();
			}
			await this.session.verifyExcerpts(parts);
			await this.check();
			const now=this.model();
			if (!now || now.route!==this.route || now.label!==plan.model || now.context!==this.context) expired();
		};
		this.stopIdle?.();
		try {
			const result=await runKnowledgeRounds({groups,signals,limits:fixedLimits,client:model.client,context:this.context,
				budget:this.budget,questions:this.questions,progress,signal:this.session.signal,check});
			const recheck=(metadataOnly=false)=>check(metadataOnly?[]:groups.flat());
			await recheck();
			if (!this.released && probeSeed(result)) {
				// 首轮返回给界面的对象不可成为追加授权的依据，单独保留可信副本。
				this.next={first:structuredClone(result),limits:fixedLimits,withSignals:!!signals,recheck};
				this.waitForTrace();
			}
			return result;
		} finally {
			if (!this.next) this.release();
		}
	}

	/** 每个任务只做一次本地追查。排除整个首轮预览，避免用户取消勾选的来源再次入选。 */
	async prepareProbe():Promise<ProbePreview|undefined> {
		const state=this.next;
		if (!state || state.preparing || this.released || !this.plan) return;
		state.preparing=true;
		this.stopIdle?.();
		const exclude=this.plan.groups.flat().map(part=>part.path);
		try {
			const seed=probeSeed(state.first);
			if (!seed) return;
			// 仅定位时检查权限、版本和路由，展示预览前再统一核对首轮全文。
			await state.recheck(true);
			const preview=await expandSeed(seed,this.session,this.host.worker,exclude,state.withSignals,this.questions,this.context);
			await state.recheck();
			state.preview=preview;
			return preview;
		} finally {
			this.release();
			if (!state.preview) this.next=undefined;
		}
	}

	/** 二次报价沿用最初的单价与余额，按勾选后的实际请求大小计算。 */
	probeQuote(indices:number[],withSignals:boolean) {
		const state=this.next;
		if (!state?.preview) return;
		const selected=selectProbe(state.preview,indices,withSignals);
		if (!selected) return;
		const size=probeRoundSize(selected.excerpts,this.questions,selected.meta);
		return this.budget.preview(size,analysisOutputLimit(size,this.context),state.limits);
	}

	/** 单独确认后最多追加一笔。派发前和展示前同时核对已有与新增证据。 */
	async probe(indices:number[],withSignals:boolean):Promise<RoundResult> {
		const state=this.next;
		if (!state?.preview) expired();
		const selected=selectProbe(state.preview,indices,withSignals)??expired();
		this.next=undefined;
		let passedPreflight=false;
		const check=async()=>{
			await this.session.verifyExcerpts(selected.excerpts.slice(1));
			await state.recheck();
			passedPreflight=true;
		};
		const model=this.model();
		if (!model || model.route!==this.route || model.label!==this.plan?.model || model.context!==this.context) expired();
		let extra:RoundResult;
		try {
			extra=await runProbeRound({...selected,limits:state.limits,client:model.client,context:this.context,
				budget:this.budget,questions:this.questions,signal:this.session.signal,check});
		} catch (error) {
			if (!(error instanceof SourceReadError)) throw error;
			// 新来源读取失败时只保留再次核实的首轮。回复之后复查失败仍按已发送计数。
			const sentNotes=passedPreflight?selected.excerpts.length-1:0;
			await state.recheck();
			return {batches:state.first.batches,sentNotes:(state.first.sentNotes??0)+sentNotes,stopped:'invalid'};
		}
		// sendRound 已在返回前复查来源。仅在输入预检就拒绝时补做检查。
		if (!passedPreflight) await state.recheck();
		return {batches:[...state.first.batches,...extra.batches],
			sentNotes:(state.first.sentNotes??0)+(extra.sentNotes??0),stopped:extra.stopped};
	}
}
