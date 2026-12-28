/**
 * @file src/core/knowledge-session.ts
 * @description 知识梳理的来源筛选、按页背压和原文复核
 * @module core/knowledge-session
 */
import type { MiningSource, MiningRow, MiningResult, TraceRequest, TraceHit } from './knowledge-mining';
import { censusPeriod } from './knowledge-census';
import { representativeCapacity } from './knowledge-selection';
import { excerptAt, reviewExcerptAt, type Excerpt } from './knowledge-evidence';
import { sha256 } from '../utils/hash';

export interface MiningClient {
	listAnalyzable():Promise<MiningSource[]>;
	openAnalysis(sources:MiningSource[]):Promise<string>;
	pageAnalysis(cursor:string):Promise<{rows:MiningRow[];done:boolean}>;
	closeAnalysis(cursor:string):Promise<void>;
}
export interface AnalysisWorker {
	prepare(identity:string, sources:MiningSource[], dimensions:number, census?:boolean):Promise<MiningSource[]>;
	fitCensus?():Promise<void>;
	add(rows:MiningRow[]):Promise<void>;
	encode?(paths:string[]):Promise<string>;
	restore?(page:string):Promise<string[]>;
	discover():Promise<MiningResult>;
	trace?(request:TraceRequest):Promise<TraceHit[]>;
	dispose():void;
}
export interface MiningHost {
	identity:string;
	dimensions:number;
	files():string[];
	allowed(path:string):boolean;
	read(path:string):Promise<string>;
	stat(path:string):{mtime:number;size:number}|null;
	verified?(path:string):boolean;
	current():boolean;
	busy():boolean;
	cache?:{
		read(accept:(data:string)=>Promise<string[]>):Promise<Set<string>>;
		write(paths:string[],encode:(paths:string[])=>Promise<string>,signal:AbortSignal):Promise<void>;
	};
	client?:MiningClient;
	worker:AnalysisWorker;
}
export interface MiningScope { census?:boolean; persist?:boolean; folder?:string; since?:number; until?:number }
export interface Overview extends MiningResult { limited:boolean; total:number; reused:number; skipped:number; duplicates:number; incomplete?:number; censusEnd?:number; sampledOut?:number }
interface Stamp {mtime:number;size:number;hash?:string}
const MAX_SOURCE_BYTES=8*1024*1024;
const ADJACENT_LIMIT=480;
// 修复:同一索引会话的第二次 open 会使第一个游标失效。只串行化分页读取，不占用模型和聚类时间。
const cursorTails=new WeakMap<MiningClient,Promise<void>>();

async function withCursor(client:MiningClient,signal:AbortSignal,run:()=>Promise<void>):Promise<void> {
	const prior=cursorTails.get(client)??Promise.resolve();
	const active=prior.then(()=>{if (signal.aborted) fail();return run();});
	const settled=active.catch(()=>{ /* 异常仍由当前调用处理，后续任务不受影响。 */ });
	cursorTails.set(client,settled);
	void settled.then(()=>{if (cursorTails.get(client)===settled) cursorTails.delete(client);});
	// 等待者取消后立即退出，前一个任务仍独占游标直到 close 完成。
	await abortable(active,signal);
}

async function abortable<T>(action:Promise<T>,signal:AbortSignal):Promise<T> {
	let stop!:()=>void;
	const aborted=new Promise<never>((_,reject)=>{stop=()=>reject(new Error('分析已失效'));});
	signal.addEventListener('abort',stop,{once:true});
	if (signal.aborted) stop();
	try {return await Promise.race([action,aborted]);}
	finally {signal.removeEventListener('abort',stop);}
}

/** 区分读取故障和版本或权限变化，后者绝不能作为可跳过的候选处理。 */
export class SourceReadError extends Error {}

function fail():never { throw new Error('分析已失效'); }

/**
 * 一次打开窗口对应一个会话。宿主事件使旧请求失效，未验证的结果不离开会话。
 */
export class KnowledgeSession {
	private readonly stamps=new Map<string,Stamp>();
	private versions: MiningSource[]=[];
	private controller=new AbortController();
	private files=new Map<string,number[]>();
	private paused=false;
	private issued?:Map<string,string>;
	constructor(private readonly host:MiningHost) {}

	/** 仅当前范围内的文件和父目录可能使结果失效。 */
	includes(path:string):boolean {
		if (this.stamps.has(path)) return true;
		for (const key of this.stamps.keys()) if (key.startsWith(path+'/')) return true;
		return false;
	}

	/** 取消当前请求，无需等到线程返回。 */
	cancel(keepRepresentatives=false):void {
		this.controller.abort();
		if (!keepRepresentatives) this.host.worker.dispose();
		this.files.clear();
		this.issued?.clear();
	}
	/** 在页边界暂停取数，不占据索引读锁。 */
	pause(value:boolean):void {this.paused=value;}
	/** 仅供当前操作绑定模型请求的信号。 */
	get signal():AbortSignal {return this.controller.signal;}

	/** 仅返回本次已复核来源的版本，手工对照与索引对照使用同一种内容摘要。 */
	sourceVersion(path:string):string {
		this.guard(this.signal);
		this.check(path);
		return this.stamps.get(path)?.hash || fail();
	}

	/** 仅供本地聚合使用。读取扫描时的修改时间，和随后复核的版本共用同一份快照。 */
	sourceModified(path:string):number {
		return this.stamps.get(path)?.mtime ?? fail();
	}

	/** 用户打开已保留的关系后，只为没有可信索引的相关来源补算版本。 */
	async verifySavedSources(paths:string[]):Promise<Set<string>> {
		const signal=this.signal;
		const verified=new Set<string>();
		for (const path of new Set(paths)) {
			this.guard(signal);
			this.check(path);
			const stamp=this.stamps.get(path)!;
			if (stamp.size>MAX_SOURCE_BYTES) continue;
			if (!stamp.hash) {
				let body:string;
				try {
					body=await this.host.read(path);
				} catch {
					// 单篇暂不可读时只隐藏依赖它的判断。撤权、取消或版本变化仍须中止整次回查。
					this.guard(signal);
					this.check(path);
					continue;
				}
				const hash=await sha256(body);
				this.guard(signal);
				this.check(path);
				if (stamp.hash && stamp.hash!==hash) fail();
				stamp.hash=hash;
			}
			verified.add(path);
		}
		return verified;
	}

	private guard(signal:AbortSignal):void {
		if (signal.aborted || !this.host.current()) fail();
	}

	private check(path:string):void {
		const stamp=this.stamps.get(path);
		if (!stamp || !this.host.allowed(path)) fail();
		const stat=this.host.stat(path);
		if (!stat || stat.size!==stamp.size || stat.mtime!==stamp.mtime) fail();
	}

	/** 使用前重新检查权限、时间戳和索引版本，撤权时由宿主同步中止。 */
	async verify(signal=this.signal):Promise<void> {
		this.guard(signal);
		if (this.host.client && this.versions.length) {
			const fresh=new Map((await this.host.client.listAnalyzable()).map(v=>[v.path,v]));
			for (const s of this.versions) {
				const rec=fresh.get(s.path);
				if (this.host.verified?.(s.path)===false || !rec || rec.revision!==s.revision || rec.inputHash!==s.inputHash || rec.chunkCount!==s.chunkCount) fail();
			}
		}
		this.guard(signal);
		for (const path of this.stamps.keys()) this.check(path);
	}

	/** 默认不读正文。没有可信索引时仅列出已授权笔记。 */
	async scan(scope:MiningScope, progress?:(done:number,total:number)=>void):Promise<Overview> {
		this.controller.abort();
		this.controller=new AbortController();
		const signal=this.signal;
		this.paused=false;
		this.guard(signal);
		this.files.clear();
		this.stamps.clear();
		this.issued=scope.census ? new Map() : undefined;
		this.versions=[];
		const folder=scope.folder?.trim().replace(/^\/+|\/+$/g,'');
		for (const path of this.host.files().sort()) {
			if (!path.endsWith('.md') || (folder && !path.startsWith(folder+'/')) || !this.host.allowed(path)) continue;
			const stat=this.host.stat(path);
			if (stat && stat.mtime>=(scope.since??0) && stat.mtime<(scope.until??Infinity)) this.stamps.set(path,{mtime:stat.mtime,size:stat.size});
		}
		const total=this.stamps.size;
		const client=this.host.client;
		if (!client) {
			if (scope.census) return {total,files:[],limited:true,links:[],topics:[],reused:0,skipped:total,duplicates:0};
			const files=Array.from(this.stamps.keys(),path=>({path,offsets:[0]}));
			this.files=new Map(files.map(f=>[f.path,f.offsets]));
			return {total,files,limited:true,links:[],topics:[],reused:0,skipped:0,duplicates:0};
		}
		const records=await client.listAnalyzable();
		this.guard(signal);
		const unique=new Map<string,MiningSource>();
		for (const {path,revision,inputHash,chunkCount} of records.sort((a,b)=>a.path.localeCompare(b.path))) {
			const stamp=this.stamps.get(path);
			if (stamp && inputHash && chunkCount>0 && this.host.verified?.(path)!==false) {
				stamp.hash=inputHash;
				const source={path,revision,inputHash,chunkCount};
				if (!unique.has(inputHash)) unique.set(inputHash,source);
				this.versions.push(source);
			}
		}
		if (scope.census) {
			if (!unique.size) return {total,files:[],limited:true,links:[],topics:[],reused:0,skipped:total,duplicates:0};
			return this.scanCensus(client,[...unique.values()],Math.min(scope.until??Infinity,Date.now()),signal,progress);
		}
		if (!this.versions.length && total) {
			const files=Array.from(this.stamps.keys(),path=>({path,offsets:[0]}));
			this.files=new Map(files.map(f=>[f.path,f.offsets]));
			return {total,files,limited:true,links:[],topics:[],reused:0,skipped:total,duplicates:0};
		}
		// 每篇至少保留一块。容量仍不足时按内容摘要稳定抽样，避免目录顺序左右取样。
		const capacity=representativeCapacity(this.host.dimensions);
		const selected=Array.from(unique.values());
		const sampledOut=Math.max(0,selected.length-capacity);
		if (sampledOut) {
			selected.sort((a,b)=>a.inputHash<b.inputHash?-1:a.inputHash>b.inputHash?1:0);
			selected.length=capacity;
		}
		let missing=await this.host.worker.prepare(this.host.identity,selected,this.host.dimensions);
		this.guard(signal);
		const worker=this.host.worker;
		const cache=scope.persist?this.host.cache:undefined;
		if (cache && worker.restore && missing.length) {
			const restored=await cache.read(data=>{
				this.guard(signal);
				return worker.restore!(data);
			});
			this.guard(signal);
			missing=missing.filter(s=>!restored.has(s.path));
		}
		const reused=selected.length-missing.length;
		const blocks=missing.reduce((n,s)=>n+s.chunkCount,0);
		let done=0;
		progress?.(done,blocks);
		await this.stream(client,missing,signal,false,n=>{
			done+=n;
			if (done>blocks) fail();
			progress?.(done,blocks);
		});
		if (done!==blocks) fail();
		await this.verify(signal);
		const result=await this.host.worker.discover();
		await this.verify(signal);
		if (cache && worker.encode) {
			await cache.write(result.files.map(f=>f.path),paths=>worker.encode!(paths),signal);
			await this.verify(signal);
		}
		this.files=new Map(result.files.map(f=>[f.path,f.offsets]));
		return {...result,total,reused,limited:false,skipped:total-this.versions.length,
			duplicates:this.versions.length-unique.size,sampledOut};
	}

	/** 分两次读同一快照。代表块只用来拟合中心，第二次按完整来源累计，不复用旧试验的单块缓存。 */
	private async scanCensus(client:MiningClient,all:MiningSource[],censusEnd:number,signal:AbortSignal,progress?:(done:number,total:number)=>void):Promise<Overview> {
		const worker=this.host.worker;
		if (!worker.fitCensus) fail();
		const sample=await worker.prepare(this.host.identity,all,this.host.dimensions,true);
		this.guard(signal);
		const count=(rows:MiningSource[])=>rows.reduce((n,s)=>n+s.chunkCount,0);
		const blocks=count(sample)+count(all);
		let done=0;
		const advance=(n:number)=>{done+=n;progress?.(done,blocks);};
		advance(0);
		await this.stream(client,sample,signal,true,advance);
		await this.verify(signal);
		await worker.fitCensus();
		this.guard(signal);
		await this.stream(client,all,signal,true,advance,censusEnd);
		await this.verify(signal);
		const result=await worker.discover();
		await this.verify(signal);
		const requested=new Set(all.map(s=>s.path));
		for (const file of result.files) if (!requested.delete(file.path)) fail();
		if (!result.census) fail();
		this.files=new Map(result.files.map(f=>[f.path,f.offsets]));
		const total=this.stamps.size;
		return {...result,total,censusEnd,reused:0,skipped:total-this.versions.length,duplicates:this.versions.length-all.length,
			limited:!result.files.length,incomplete:requested.size,sampledOut:0};
	}

	/** 只在页边界等待，索引读门已释放。全量扫描遇到断页只保留完整来源，稍后仍须整批复验。 */
	private async stream(client:MiningClient,sources:MiningSource[],signal:AbortSignal,partial:boolean,advance:(n:number)=>void,censusEnd?:number):Promise<void> {
		if (!sources.length) return;
		const ready=async()=>{
			this.guard(signal);
			while (this.paused || this.host.busy()) {
				await new Promise(resolve=>window.setTimeout(resolve,120));
				this.guard(signal);
			}
		};
		await ready();
		await withCursor(client,signal,async()=>{
			this.guard(signal);
			let cursor:string;
			try {cursor=await client.openAnalysis(sources);}
			catch (error) {if (partial) return;throw error;}
			try {
				for (;;) {
					await ready();
					let page:Awaited<ReturnType<MiningClient['pageAnalysis']>>;
					try {page=await abortable(client.pageAnalysis(cursor),signal);}
					catch (error) {if (partial) return;throw error;}
					this.guard(signal);
					for (const row of page.rows) {
						this.check(row.path);
						if (censusEnd!==undefined) row.period=censusPeriod(this.sourceModified(row.path),censusEnd);
					}
					if (!page.rows.length && !page.done) {
						if (partial) return;
						fail();
					}
					await this.host.worker.add(page.rows);
					this.guard(signal);
					advance(page.rows.length);
					if (page.done) break;
				}
			} finally {
				await client.closeAnalysis(cursor);
			}
		});
	}

	private async readSource(path:string):Promise<string> {
		try {return await this.host.read(path);}
		catch {
			this.guard(this.signal);
			this.check(path);
			throw new SourceReadError('暂时无法读取材料');
		}
	}

	/** 对有限的送审来源复算全文摘要，防止修改时间与大小不变时误用旧原文。 */
	async verifyExcerpts(parts:readonly Excerpt[]):Promise<void> {
		const signal=this.signal;
		// 同文件的证据共享本次校验的读取，不跨请求缓存正文。
		const byPath=new Map<string,Excerpt[]>();
		for (const part of parts) {
			const list=byPath.get(part.path)??[];
			list.push(part);
			byPath.set(part.path,list);
		}
		for (const [path,refs] of byPath) {
			this.guard(signal);
			this.check(path);
			const stamp=this.stamps.get(path);
			if (!stamp?.hash || stamp.size>MAX_SOURCE_BYTES) fail();
			const body=await this.readSource(path);
			if (await sha256(body)!==stamp.hash || refs.some(r=>!Number.isSafeInteger(r.offset) || r.offset<0 ||
				!body.startsWith(r.text,r.offset))) fail();
			this.guard(signal);
			this.check(path);
		}
	}

	/** 只向已签发片段的紧邻一侧补读完整行。表格须连同表头，跨越原片段或过长时报告缺口。 */
	async adjacent(part:Excerpt,direction:'before'|'after'):Promise<Excerpt|undefined> {
		const signal=this.signal;
		this.guard(signal);
		this.check(part.path);
		if (!part.text || this.issued?.get(part.path+'\0'+String(part.offset))!==part.text) fail();
		const body=await this.readSource(part.path);
		if (await sha256(body)!==this.stamps.get(part.path)?.hash || !body.startsWith(part.text,part.offset)) fail();
		this.guard(signal);
		this.check(part.path);
		let lo=part.offset, end=lo+part.text.length;
		if (direction==='after') {
			while (end<body.length && /\s/.test(body[end]!)) end++;
			if (end===body.length) return;
			const next=excerptAt(part.path,body,end,ADJACENT_LIMIT);
			if (!next || next.offset<part.offset+part.text.length) return;
			lo=next.offset;
			end=lo+next.text.length;
		} else {
			while (lo>0 && /\s/.test(body[lo-1]!)) lo--;
			if (!lo) return;
			end=lo;
			lo=body.lastIndexOf('\n',end-1)+1;
			if (body.slice(lo,end).includes('|')) {
				while (lo>0 && end-lo<=ADJACENT_LIMIT) {
					const prev=body.lastIndexOf('\n',lo-2)+1;
					if (prev>=lo || !body.slice(prev,lo).includes('|')) break;
					lo=prev;
				}
			}
		}
		if (end-lo>ADJACENT_LIMIT) return;
		const text=body.slice(lo,end).trim();
		if (!text) return;
		const offset=body.indexOf(text,lo);
		this.issued.set(part.path+'\0'+String(offset),text);
		return {path:part.path,offset,text,line:body.slice(0,offset).split('\n').length-1};
	}

	/** 仅在点击对照或明确允许抽样时读取。读取后按完整文件摘要核对。 */
	async excerpts(paths:string[], perSource=1, chosen?:number[],savedVersions?:readonly string[],
		options?:{maxChars:number;skipOversize:boolean;forReview?:boolean}):Promise<Excerpt[]> {
		const signal=this.signal;
		const result: Excerpt[]=[];
		const unique=new Set(paths);
		// 抽样命中后按两篇对照打开，避免推荐落在可见原文以外的句子。
		const compared=perSource===1 ? unique.size : 2;
		const limit=Math.min(options?.maxChars??600,600,Math.floor(960/compared));
		for (const path of unique) {
			this.guard(signal);
			this.check(path);
			const offsets=this.files.get(path);
			const stamp=this.stamps.get(path);
			if (!offsets || !stamp) fail();
			const i=paths.indexOf(path);
			const requested=chosen?.[i];
			// 自主发现只允许本次扫描签发的位置。拒绝时连正文也不读取。
			if (this.issued && (!offsets.length || savedVersions || (chosen && (requested===undefined || !offsets.includes(requested))))) fail();
			if (stamp.size>MAX_SOURCE_BYTES && options?.skipOversize) continue;
			if (stamp.size>MAX_SOURCE_BYTES) fail();
			const body=await this.readSource(path);
			const hash=await sha256(body);
			this.guard(signal);
			this.check(path);
			if (stamp.hash && stamp.hash!==hash) fail();
			stamp.hash=hash;
			// 模型回查的旧起点可能已不在代表块中。只有已保存来源的全文摘要完全相同才能复用。
			if (savedVersions && savedVersions[i]!==hash) fail();
			if (chosen && (requested===undefined || !Number.isSafeInteger(requested) || requested<0 ||
				requested>=body.length || (!savedVersions && !offsets.includes(requested)))) fail();
			for (const start of requested===undefined ? offsets.slice(0,perSource) : [requested]) {
				const part=options?.forReview ? reviewExcerptAt(path,body,start,limit) : excerptAt(path,body,start,limit);
				if (part && !result.some(r=>r.path===path && r.offset===part.offset)) result.push({...part, start});
			}
		}
		this.guard(signal);
		for (const e of result) {
			this.check(e.path);
			this.issued?.set(e.path+'\0'+String(e.offset),e.text);
		}
		return result;
	}
}
