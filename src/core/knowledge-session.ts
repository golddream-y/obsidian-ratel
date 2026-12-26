/**
 * @file src/core/knowledge-session.ts
 * @description 知识梳理的来源筛选、按页背压和原文复核
 * @module core/knowledge-session
 */
import type { MiningSource, MiningRow, MiningResult } from './knowledge-mining';
import { excerptAt, type Excerpt } from './knowledge-evidence';
import { sha256 } from '../utils/hash';

export interface MiningClient {
	listAnalyzable():Promise<MiningSource[]>;
	openAnalysis(sources:MiningSource[]):Promise<string>;
	pageAnalysis(cursor:string):Promise<{rows:MiningRow[];done:boolean}>;
	closeAnalysis(cursor:string):Promise<void>;
}
export interface AnalysisWorker {
	prepare(identity:string, sources:MiningSource[], dimensions:number):Promise<MiningSource[]>;
	add(rows:MiningRow[]):Promise<void>;
	encode?(paths:string[]):Promise<string>;
	restore?(page:string):Promise<string[]>;
	discover():Promise<MiningResult>;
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
export interface MiningScope { persist?:boolean; folder?:string; since?:number; until?:number }
export interface Overview extends MiningResult { limited:boolean; total:number; reused:number; skipped:number; duplicates:number }
interface Stamp {mtime:number;size:number;hash?:string}
const MAX_SOURCE_BYTES=8*1024*1024;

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
			const files=Array.from(this.stamps.keys(),path=>({path,offsets:[0]}));
			this.files=new Map(files.map(f=>[f.path,f.offsets]));
			return {total,files,limited:true,links:[],topics:[],reused:0,skipped:0,duplicates:0};
		}
		const records=await client.listAnalyzable();
		this.guard(signal);
		const hashes=new Set<string>();
		for (const {path,revision,inputHash,chunkCount} of records.sort((a,b)=>a.path.localeCompare(b.path))) {
			const stamp=this.stamps.get(path);
			if (stamp && inputHash && chunkCount>0 && this.host.verified?.(path)!==false) {
				stamp.hash=inputHash;
				hashes.add(inputHash);
				this.versions.push({path,revision,inputHash,chunkCount});
			}
		}
		if (!this.versions.length && total) {
			const files=Array.from(this.stamps.keys(),path=>({path,offsets:[0]}));
			this.files=new Map(files.map(f=>[f.path,f.offsets]));
			return {total,files,limited:true,links:[],topics:[],reused:0,skipped:total,duplicates:0};
		}
		let missing=await this.host.worker.prepare(this.host.identity,this.versions,this.host.dimensions);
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
		const reused=hashes.size-missing.length;
		const blocks=missing.reduce((n,s)=>n+s.chunkCount,0);
		let done=0;
		progress?.(done,blocks);
		if (missing.length) {
			const cursor=await client.openAnalysis(missing);
			try {
				while (true) {
					this.guard(signal);
					while (this.paused || this.host.busy()) {
						await new Promise(resolve=>window.setTimeout(resolve,120));
						this.guard(signal);
					}
					const page=await client.pageAnalysis(cursor);
					this.guard(signal);
					for (const row of page.rows) this.check(row.path);
					await this.host.worker.add(page.rows);
					this.guard(signal);
					done+=page.rows.length;
					if (done>blocks || (!page.rows.length && !page.done)) fail();
					progress?.(done,blocks);
					if (page.done) break;
				}
			} finally {
				await client.closeAnalysis(cursor);
			}
		}
		if (done!==blocks) fail();
		await this.verify(signal);
		const result=await this.host.worker.discover();
		await this.verify(signal);
		if (cache && worker.encode) {
			await cache.write(result.files.map(f=>f.path),paths=>worker.encode!(paths),signal);
			await this.verify(signal);
		}
		this.files=new Map(result.files.map(f=>[f.path,f.offsets]));
		return {...result,total,reused,limited:false,skipped:total-this.versions.length,duplicates:this.versions.length-hashes.size};
	}

	/** 仅在点击对照或明确允许抽样时读取。读取后按完整文件摘要核对。 */
	async excerpts(paths:string[], perSource=1, chosen?:number[],savedVersions?:readonly string[]):Promise<Excerpt[]> {
		const signal=this.signal;
		const result: Excerpt[]=[];
		const unique=new Set(paths);
		// 抽样命中后按两篇对照打开，避免推荐落在可见原文以外的句子。
		const compared=perSource===1 ? unique.size : 2;
		const limit=Math.min(600,Math.floor(960/compared));
		for (const path of unique) {
			this.guard(signal);
			this.check(path);
			const offsets=this.files.get(path);
			const stamp=this.stamps.get(path);
			if (!offsets || !stamp || stamp.size>MAX_SOURCE_BYTES) fail();
			const body=await this.host.read(path);
			const hash=await sha256(body);
			this.guard(signal);
			this.check(path);
			if (stamp.hash && stamp.hash!==hash) fail();
			stamp.hash=hash;
			const i=paths.indexOf(path);
			const requested=chosen?.[i];
			// 模型回查的旧起点可能已不在代表块中。只有已保存来源的全文摘要完全相同才能复用。
			if (savedVersions && savedVersions[i]!==hash) fail();
			if (chosen && (requested===undefined || !Number.isSafeInteger(requested) || requested<0 ||
				requested>=body.length || (!savedVersions && !offsets.includes(requested)))) fail();
			for (const start of requested===undefined ? offsets.slice(0,perSource) : [requested]) {
				const part=excerptAt(path,body,start,limit);
				if (part && !result.some(r=>r.path===path && r.offset===part.offset)) result.push({...part, start});
			}
		}
		this.guard(signal);
		for (const e of result) this.check(e.path);
		return result;
	}
}
