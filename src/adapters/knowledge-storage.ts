/**
 * @file src/adapters/knowledge-storage.ts
 * @description 本地授权检查与用户主动保存的判断，分开管理以便清除
 * @module adapters/knowledge-storage
 */
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import ignore from 'ignore';

async function optional(path:string):Promise<string> {
	try {return await readFile(path,'utf8');}
	catch (e) {if ((e as NodeJS.ErrnoException).code==='ENOENT') return '';throw e;}
}

/** 额外检查磁盘上的排除规则，不依赖启动时读取的版本。读取失败即拒绝。 */
export class KnowledgePolicy {
	private prior?:string;
	private rules?:ReturnType<typeof ignore>;
	constructor(private readonly root:string) {}
	/** 初次加载和规则未变时返回真。改变后先撤回结果再允许重扫。 */
	async refresh():Promise<boolean> {
		try {
			const value=await optional(join(this.root,'.ratelignore'));
			const ok=this.prior===undefined || value===this.prior;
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

interface Entry { key:string; sources:string[]; text:string }
const digest=(p:string)=>createHash('sha256').update(p).digest('hex');

/** 只保存用户主动确认的文字和单向摘要，不落原始引文与外部模型输入。 */
export class KnowledgeDecisions {
	private readonly file:string;
	private queue:Promise<void>=Promise.resolve();
	constructor(root:string,private readonly policy?:KnowledgePolicy) {this.file=join(root,'knowledge-decisions.json');}

	private async entries():Promise<Entry[]> {
		const text=await optional(this.file);
		if (!text) return [];
		const rows:unknown=JSON.parse(text);
		if (!Array.isArray(rows) || !rows.every((x:Entry)=>typeof x?.text==='string' &&
			Array.isArray(x.sources) && x.sources.length>0 && /^[a-f0-9]{64}$/.test(x.key))) throw new Error('无效的纠正记录');
		return rows as Entry[];
	}
	private update(fn:(rows:Entry[])=>Entry[],active?:()=>boolean):Promise<void> {
		const pending=this.queue.then(async()=>{
			const old=await this.entries();
			// 撤权清理必须能继续执行，只限制来自对照页的决定写入。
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
		this.queue=pending.catch(()=>{});
		return pending;
	}
	/** 仅在当前证据组已通过判权时调用。 */
	async read(key:string):Promise<string> {
		await this.queue;
		return (await this.entries()).find(x=>x.key===key)?.text??'';
	}
	/** 同一批判断只解析一次决定文件，不向面板返回其他来源的内容。 */
	async readMany(keys:string[]):Promise<Map<string,string>> {
		if (!keys.length) return new Map();
		await this.queue;
		const requested=new Set(keys);
		return new Map((await this.entries()).filter(x=>requested.has(x.key)).map(x=>[x.key,x.text]));
	}
	/** 保存或删除单条纠正。 */
	async write(key:string,text:string,paths:string[],active:()=>boolean=()=>true):Promise<void> {
		if (!/^[a-f0-9]{64}$/.test(key) || !paths.length || text.length>4000) throw new Error('无效的判断');
		await this.update(rows=>{
			const next=rows.filter(v=>v.key!==key);
			if (text) next.push({key,sources:paths.map(digest),text});
			return next;
		},active);
	}
	/** 撤权或文件删除后清理相关决定，保留其他来源。 */
	async prune(allowed:string[]):Promise<void> {
		await this.update(rows=>{
			if (!rows.length) return rows;
			const hashes=new Set(allowed.map(digest));
			const retained=rows.filter(r=>r.sources.every(key=>hashes.has(key)));
			return retained.length===rows.length?rows:retained;
		});
	}
	/** 清理所有纠正。 */
	async clear():Promise<void> {
		const pending=this.queue.then(()=>unlink(this.file).catch((e:NodeJS.ErrnoException)=>{
			if (e.code!=='ENOENT') throw e;
		}));
		this.queue=pending.catch(()=>{});
		await pending;
	}
}
