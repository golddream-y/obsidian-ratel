/**
 * @file src/adapters/knowledge-cache.ts
 * @description 按用户授权保存少量代表，每页一行，写完才替换上一次结果
 * @module adapters/knowledge-cache
 */
import { lstat,open,rename,unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const MAX_BYTES=48*1024*1024;
const MAX_LINE=512*1024;

/** 可清除的单库分析缓存，不触碰搜索索引。缓存损坏允许读回索引恢复。 */
export class KnowledgeCache {
	private readonly file:string;
	private revision=0;
	private header='';
	constructor(root:string) {this.file=join(root,'knowledge-samples-v1.jsonl');}

	/** 第一次扫描也要核对上次的授权范围，即使本轮不打算复用磁盘数据。 */
	async scope(paths:string[]):Promise<void> {
		const digest=createHash('sha256').update(JSON.stringify([...paths].sort())).digest('hex');
		this.header=JSON.stringify({scope:digest});
		const stat=await lstat(this.file).catch((err:NodeJS.ErrnoException)=>{
			if (err.code!=='ENOENT') throw err;
			return undefined;
		});
		if (!stat) return;
		if (!stat.isFile() || stat.size>MAX_BYTES) return this.clear();
		const file=await open(this.file,'r');
		const prefix=Buffer.alloc(this.header.length+1);
		try {
			await file.read(prefix,0,prefix.length,0);
		} finally {await file.close();}
		if (prefix.toString('utf8')!==this.header+'\n') await this.clear();
	}

	/** 流式读取，仅在分析线程内解码与复核。 */
	async read(accept:(data:string)=>Promise<string[]>):Promise<Set<string>> {
		const accepted=new Set<string>();
		const stat=await lstat(this.file).catch(()=>undefined);
		if (!stat?.isFile() || stat.size>MAX_BYTES) return accepted;
		const file=await open(this.file,'r');
		try {
			let pending='';
			let first=true;
			const stream=file.createReadStream({encoding:'utf8',autoClose:false,highWaterMark:64*1024,end:stat.size});
			for await (const part of stream) {
				pending+=String(part);
				const lines=pending.split('\n');
				pending=lines.pop()!;
				for (const line of lines) {
					if (first && this.header) {
						if (line!==this.header) return accepted;
						first=false;
						continue;
					}
					if (!line.length || line.length>MAX_LINE) continue;
					for (const path of await accept(line)) accepted.add(path);
				}
				if (pending.length>MAX_LINE) break;
			}
		} finally {await file.close();}
		return accepted;
	}

	/** 写入时检查取消和清除操作，老请求不能在清除后恢复旧文件。 */
	async write(paths:string[],encode:(paths:string[])=>Promise<string>,signal:AbortSignal):Promise<void> {
		const version=++this.revision;
		const temp=this.file+'.'+randomUUID()+'.tmp';
		const file=await open(temp,'wx',0o600);
		const check=()=>{if (signal.aborted || version!==this.revision) throw new Error('缓存写入已取消');};
		try {
			let total=0;
			try {
				check();
				if (this.header) {
					total=this.header.length+1;
					await file.writeFile(this.header+'\n','utf8');
				}
				for (let i=0;i<paths.length;i+=12) {
					check();
					const line=await encode(paths.slice(i,i+12));
					check();
					total+=Buffer.byteLength(line)+1;
					if (line.length>MAX_LINE || total>MAX_BYTES) throw new Error('超过分析缓存预算');
					await file.writeFile(line+'\n','utf8');
				}
			} finally {await file.close();}
			check();
			await rename(temp,this.file);
		} finally {await unlink(temp).catch(()=>{});}
	}

	/** 清除缓存，不清除用户决定。 */
	async clear():Promise<void> {
		this.revision++;
		await unlink(this.file).catch((err:NodeJS.ErrnoException)=>{if (err.code!=='ENOENT') throw err;});
	}
}
