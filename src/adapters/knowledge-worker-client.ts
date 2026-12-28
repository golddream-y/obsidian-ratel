/**
 * @file src/adapters/knowledge-worker-client.ts
 * @description 按需启动浏览器分析线程，最多保留一份在途页
 * @module adapters/knowledge-worker-client
 */
import { KNOWLEDGE_WORKER_CODE } from '@ratel/knowledge-worker-code';
import type { MiningRow, MiningResult, MiningSource, TraceHit, TraceRequest } from '../core/knowledge-mining';
import type { AnalysisWorker } from '../core/knowledge-session';
import type { AnalysisRequest } from '../worker/knowledge-worker';

function createWorker():Worker {
	const url=URL.createObjectURL(new Blob([KNOWLEDGE_WORKER_CODE],{type:'text/javascript'}));
	try { return new Worker(url); } finally { URL.revokeObjectURL(url); }
}

/** 仅在首次扫描时建线程，停止时终止计算并拒绝尚未返回的调用。 */
export class KnowledgeWorkerClient implements AnalysisWorker {
	private worker?:Worker;
	private serial=0;
	private stop?:()=>void;
	constructor(private readonly create:()=>Worker=createWorker) {}

	/** 核对复用范围，返回确实缺少的向量来源。 */
	prepare(identity:string,sources:MiningSource[],dimensions:number,census?:boolean):Promise<MiningSource[]> {
		return this.request({method:'prepare',identity,sources,dimensions,...(census && {census})});
	}
	/** 第一轮样本只用于拟合，随后每批 add 都走全量归属统计。 */
	fitCensus():Promise<void> {return this.request({method:'fitCensus'});}
	/** 仅转移当前页专用的临时缓冲，等待接收后再继续。 */
	add(rows:MiningRow[]):Promise<void> {
		return this.request({method:'add',rows},Array.from(new Set(rows.map(r=>r.vector.buffer as ArrayBuffer))));
	}
	/** 按小页写入本地缓存，避免在界面线程序列化向量。 */
	encode(paths:string[]):Promise<string> {return this.request({method:'encode',paths});}
	/** 复用经分析线程核验通过的来源。 */
	restore(page:string):Promise<string[]> {return this.request({method:'restore',page});}
	/** 返回按来源去重后的主题和匹配线索。 */
	discover():Promise<MiningResult> {return this.request({method:'discover'});}
	/** 沿用当前线程的代表块追查，仅返回候选位置和相似度。 */
	trace(request:TraceRequest):Promise<TraceHit[]> {return this.request({method:'trace',request});}
	/** 及时释放缓存与挂起请求。 */
	dispose():void {
		this.stop?.();
		this.worker?.terminate();
		this.worker=undefined;
	}

	private request<T>(msg:AnalysisRequest, transfer:Transferable[]=[]):Promise<T> {
		if (this.stop) return Promise.reject(new Error('分析线程忙'));
		const target=this.worker??=this.create();
		const id=++this.serial;
		return new Promise<T>((resolve,reject)=>{
			const timer=window.setTimeout(()=>this.dispose(),90_000);
			const finish=()=>{
				window.clearTimeout(timer);
				this.stop=undefined;
				target.onmessage=null;
				target.onmessageerror=null;
				target.onerror=null;
			};
			this.stop=()=>{finish();reject(new Error('分析中断'));};
			target.onerror=target.onmessageerror=()=>this.dispose();
			target.onmessage=(event:MessageEvent<{id:number;ok:boolean;value:T}>)=>{
				if (event.data.id!==id) return;
				if (!event.data.ok) {this.dispose();return;}
				finish();
				resolve(event.data.value);
			};
			try {target.postMessage({...msg,id},transfer);} catch {this.dispose();}
		});
	}
}
