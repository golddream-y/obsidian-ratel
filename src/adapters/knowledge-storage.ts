/**
 * @file src/adapters/knowledge-storage.ts
 * @description 本地授权检查与用户主动保存的判断，分开管理以便清除
 * @module adapters/knowledge-storage
 */
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import ignore from 'ignore';
import { affected, type DecisionEffect, type RelationId, type RelationIndex } from '../core/knowledge-relations';

async function optional(path:string):Promise<string> {
	try {return await readFile(path,'utf8');}
	catch (e) {if ((e as NodeJS.ErrnoException).code==='ENOENT') return '';throw e;}
}

/** 额外检查磁盘上的排除规则，不依赖启动时读取的版本。读取失败即拒绝。 */
export class KnowledgePolicy {
	private prior?:string;
	private rules?:ReturnType<typeof ignore>;
	private revision=0;
	constructor(private readonly root:string) {}
	/** 没有成功加载规则时无法确定哪些来源真正被撤回。 */
	get loadedRevision():number | undefined {return this.rules ? this.revision : undefined;}
	/** 初次加载和规则未变时返回真。改变后先撤回结果再允许重扫。 */
	async refresh():Promise<boolean> {
		try {
			const value=await optional(join(this.root,'.ratelignore'));
			const ok=this.prior===undefined || value===this.prior;
			if (!ok || !this.rules) this.revision++;
			this.rules=ignore().add(value);
			this.prior=value;
			return ok;
		} catch {this.rules=undefined;return false;}
	}
	/** 提交前只读比对，不更新轮询基线，也不在写队列里触发清理。 */
	async unchanged():Promise<boolean> {
		if (!this.rules) return false;
		const snapshot=this.prior;
		try {
			const latest=await optional(join(this.root,'.ratelignore'));
			return !!this.rules && snapshot===this.prior && latest===snapshot;
		} catch {return false;}
	}
	/** 以相对路径作判断，不允许从列表以外注入路径。 */
	allows(path:string):boolean {
		return !!this.rules && !path.split('/').some(x=>!x||x.startsWith('.')) && !this.rules.ignores(path);
	}
}

interface Entry { key:string; sources:string[]; text:string; relation?:RelationIndex }
const digest=(p:string)=>createHash('sha256').update(p).digest('hex');
const isDigest=(value:unknown):value is string=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);

function validRelation(index:RelationIndex):boolean {
	return isDigest(index?.lineage) && Array.isArray(index.spans) && index.spans.length===2 &&
		index.spans.every(span=>isDigest(span?.source) && Number.isSafeInteger(span.start) && span.start>=0 &&
			Number.isSafeInteger(span.end) && span.end>span.start) &&
		(index.rejected===undefined || typeof index.rejected==='boolean') &&
		(index.stale===undefined || typeof index.stale==='boolean');
}

/** 只保存用户主动确认的文字和单向摘要，不落原始引文与外部模型输入。 */
export class KnowledgeDecisions {
	// 快速重开会更换面板和存储实例。旧面板仍可能在清理撤权记录，必须按文件排队。
	private static readonly queues=new Map<string,Promise<void>>();
	private readonly file:string;
	constructor(root:string,private readonly policy?:KnowledgePolicy) {this.file=join(root,'knowledge-decisions.json');}

	private get queue():Promise<void> {
		return KnowledgeDecisions.queues.get(this.file)??Promise.resolve();
	}

	private enqueue(work:()=>Promise<void>):Promise<void> {
		const pending=this.queue.then(work);
		// 失败交给原调用者处理，不能阻塞下一次读写。最后一项完成后释放目录引用。
		const tail=pending.catch(()=>{});
		const queues=KnowledgeDecisions.queues;
		queues.set(this.file,tail);
		void tail.then(()=>{if (queues.get(this.file)===tail) queues.delete(this.file);});
		return pending;
	}

	private async entries():Promise<Entry[]> {
		const text=await optional(this.file);
		if (!text) return [];
		const rows:unknown=JSON.parse(text);
		if (!Array.isArray(rows) || !rows.every((x:Entry)=>typeof x?.text==='string' &&
			Array.isArray(x.sources) && x.sources.length>0 && x.sources.every(isDigest) && isDigest(x.key) &&
			(x.relation===undefined || validRelation(x.relation)))) throw new Error('无效的纠正记录');
		return rows as Entry[];
	}
	private update(fn:(rows:Entry[])=>Entry[],active?:()=>boolean):Promise<void> {
		return this.enqueue(async()=>{
			const old=await this.entries();
			// 排队期间规则可能再次变化，对照页写入与撤权清理都要复查。
			if (active && ((this.policy && !await this.policy.unchanged()) || !active())) throw new Error('判断已失效');
			const next=fn(old);
			if (next===old) return;
			const tmp=this.file+'.'+randomUUID()+'.tmp';
			try {
				await writeFile(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});
				// 关键路径:排队或写临时文件期间可能发生撤权，替换正式文件前再检查一次。
				if (active && ((this.policy && !await this.policy.unchanged()) || !active())) throw new Error('判断已失效');
				await rename(tmp,this.file);
			} finally {await unlink(tmp).catch(()=>{});}
		});
	}
	/** 仅在当前证据组已通过判权时调用。 */
	async read(key:string):Promise<string> {
		await this.queue;
		return (await this.entries()).find(x=>!x.relation && x.key===key)?.text??'';
	}
	/** 同一批判断只解析一次决定文件，不向面板返回其他来源的内容。 */
	async readMany(keys:string[]):Promise<Map<string,string>> {
		if (!keys.length) return new Map();
		await this.queue;
		const requested=new Set(keys);
		return new Map((await this.entries()).filter(x=>!x.relation && requested.has(x.key)).map(x=>[x.key,x.text]));
	}
	/** 旧版和已撤回的记录只返回待复核信号。其他组的内容不离开本地存储。 */
	async readRelations(requests:RelationId[]):Promise<Map<string,string|null>> {
		await this.queue;
		const rows=(await this.entries()).filter(x=>x.relation);
		const lineages=new Set(rows.map(x=>x.relation!.lineage));
		const records=new Map(rows.map(x=>[x.key,x]));
		const result=new Map<string,string|null>();
		for (const {key,lineage} of requests) {
			const current=records.get(key);
			if (current?.relation?.lineage===lineage && !current.relation.stale) result.set(key,current.text);
			else if (lineages.has(lineage)) result.set(key,null);
		}
		return result;
	}
	/** 保存或删除单条纠正。 */
	async write(key:string,text:string,paths:string[],active:()=>boolean=()=>true,effect?:DecisionEffect):Promise<void> {
		const relation=effect && 'relation' in effect ? effect.relation : undefined;
		if (!isDigest(key) || !paths.length || text.length>4000 || (relation && !validRelation(relation))) throw new Error('无效的判断');
		await this.update(rows=>{
			const next=rows.filter(v=>v.key!==key);
			// 事实改变与依赖它的关系失效必须同时落盘，防止中途重启后旧判断重新生效。
			if (effect && 'changed' in effect) {
				for (const row of next) {
					if (row.relation && affected(row.relation,effect.changed)) row.relation.stale=true;
				}
			}
			if (text) next.push({key,sources:paths.map(digest),text,relation});
			return next;
		},active);
	}
	/** 撤权或文件删除后清理相关决定，保留其他来源。 */
	async prune(allowed:string[]):Promise<void> {
		const revision=this.policy?.loadedRevision;
		if (this.policy && revision===undefined) return;
		await this.update(rows=>{
			if (!rows.length) return rows;
			const hashes=new Set(allowed.map(digest));
			const retained=rows.filter(r=>r.sources.every(key=>hashes.has(key)));
			return retained.length===rows.length?rows:retained;
		},()=>this.policy?.loadedRevision===revision);
	}
	/** 清理所有纠正。 */
	async clear():Promise<void> {
		await this.enqueue(()=>unlink(this.file).catch((e:NodeJS.ErrnoException)=>{
			if (e.code!=='ENOENT') throw e;
		}));
	}
}
