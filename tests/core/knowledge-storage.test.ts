/**
 * @file tests/core/knowledge-storage.test.ts
 * @description 验证纠正的本地隔离与撤权
 * @module tests/core/knowledge-storage
 */
import { it,expect } from 'vitest';
import { mkdtemp,readdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeDecisions, KnowledgePolicy } from '../../src/adapters/knowledge-storage';
it('决定写盘 - 临时文件完成后才撤权 - 不替换正式文件并清掉临时文字',async()=>{
	const root=await mkdtemp(join(tmpdir(),'ratel-review-rename-'));
	try {
		let seen=false;
		class DelayedExclusion extends KnowledgePolicy {
			override async unchanged():Promise<boolean> {
				if ((await readdir(root)).some(name=>name.endsWith('.tmp'))) {
					seen=true;
					await writeFile(join(root,'.ratelignore'),'b.md');
				}
				return super.unchanged();
			}
		}
		const key='e'.repeat(64);
		await new KnowledgeDecisions(root).write(key,'原决定',['a.md']);
		const policy=new DelayedExclusion(root);
		await policy.refresh();
		const store=new KnowledgeDecisions(root,policy);
		await expect(store.write(key,'撤权前的文字',['a.md','b.md'])).rejects.toThrow();
		expect(seen).toBe(true);
		expect(await store.read(key)).toBe('原决定');
		expect((await readdir(root)).some(name=>name.endsWith('.tmp'))).toBe(false);
	} finally {await rm(root,{recursive:true,force:true});}
});
it('决定写盘 - 排除规则已经写到磁盘但尚未轮询 - 拒绝提交且不吞掉下一次失效通知',async()=>{
	const root=await mkdtemp(join(tmpdir(),'ratel-review-policy-'));
	try {
		const policy=new KnowledgePolicy(root);
		expect(await policy.refresh()).toBe(true);
		const store=new KnowledgeDecisions(root,policy);
		const key='d'.repeat(64);
		await store.write(key,'原有判断',['a.md']);
		await writeFile(join(root,'.ratelignore'),'b.md');
		expect(policy.allows('b.md')).toBe(true);
		await expect(store.write(key,'新纠正',['a.md','b.md'])).rejects.toThrow();
		expect(await store.read(key)).toBe('原有判断');
		expect(await policy.refresh()).toBe(false);
		expect(policy.allows('b.md')).toBe(false);
		await store.prune(['a.md']);
		expect(await store.read(key)).toBe('原有判断');
	} finally {await rm(root,{recursive:true,force:true});}
});
it('决定写盘 - 正式替换前任务已失效 - 保留上一次决定',async()=>{
	const root=await mkdtemp(join(tmpdir(),'ratel-review-cancel-'));
	try {
		const store=new KnowledgeDecisions(root);
		const key='c'.repeat(64);
		await store.write(key,'原决定',['a.md']);
		let active=true;
		const pending=store.write(key,'过期的替换',['a.md'],()=>active);
		active=false;
		await expect(pending).rejects.toThrow();
		expect(await new KnowledgeDecisions(root).read(key)).toBe('原决定');
	} finally {await rm(root,{recursive:true,force:true});}
});
it('批量读取 - 重开并撤回单篇授权 - 保留其余来源，忽略未请求记录',async()=>{
	const root=await mkdtemp(join(tmpdir(),'ratel-reviews-'));
	try {
		const store=new KnowledgeDecisions(root);
		const [a,b]=['a'.repeat(64),'b'.repeat(64)] as const;
		await store.write(a,'甲',['a.md']);
		await store.write(b,'乙',['b.md']);
		const next=new KnowledgeDecisions(root);
		expect(await next.readMany([a])).toEqual(new Map([[a,'甲']]));
		await next.prune(['b.md']);
		expect(await next.readMany([a,b])).toEqual(new Map([[b,'乙']]));
	} finally {await rm(root,{recursive:true,force:true});}
});
it('保存纠正 - 权限收窄 - 隐藏旧结果并清理受影响决定',async()=>{
	const root=await mkdtemp(join(tmpdir(),'ratel-decisions-'));
	try {
		const key='a'.repeat(64);
		const policy=new KnowledgePolicy(root);
		expect(await policy.refresh()).toBe(true);
		const store=new KnowledgeDecisions(root);
		await store.write(key,'只负责试行',['a.md']);
		expect(await new KnowledgeDecisions(root).read(key)).toBe('只负责试行');
		await writeFile(join(root,'.ratelignore'),'a.md');
		expect(await policy.refresh()).toBe(false);
		expect(policy.allows('a.md')).toBe(false);
		await store.prune(['b.md']);
		expect(await store.read(key)).toBe('');
		await expect(store.write('../x','x',['b.md'])).rejects.toThrow();
	} finally {await rm(root,{recursive:true,force:true});}
});

it('跨次复用 - 缓存写完一篇修改另一篇 - 仅重读变化来源，撤销可清空',async()=>{
	const {KnowledgeCache}=await import('../../src/adapters/knowledge-cache');
	const {KnowledgeEngine}=await import('../../src/core/knowledge-mining');
	const root=await mkdtemp(join(tmpdir(),'ratel-cache-'));
	try {
		const store=new KnowledgeCache(root);
		const sources=['a','b'].map(path=>({path,revision:1,chunkCount:1,inputHash:path}));
		const first=new KnowledgeEngine();
		first.prepare('profile',sources,2);
		first.add(sources.map(s=>({path:s.path,startOffset:0,headingPath:[],chunkIndex:0,vector:new Float32Array([1,0])})));
		await store.write(['a','b'],async paths=>first.encode(paths),new AbortController().signal);
		const next=new KnowledgeEngine();
		next.prepare('profile',[sources[0]!,{...sources[1]!,revision:2}],2);
		const accepted=await store.read(async data=>next.restore(data));
		expect([...accepted]).toEqual(['a']);
		const changed=new KnowledgeEngine();
		changed.prepare('other',sources,2);
		expect((await store.read(async data=>changed.restore(data))).size).toBe(0);
		const abort=new AbortController();
		abort.abort();
		await expect(store.write(['a'],async()=>'',abort.signal)).rejects.toThrow();
		expect((await store.read(async()=>['old'])).size).toBe(1);
		await store.clear();
		expect((await store.read(async()=>['old'])).size).toBe(0);
	} finally {await rm(root,{recursive:true,force:true});}
});

it('重新打开梳理 - 已撤权且没有选择缓存 - 先清除旧数据',async()=>{
	const { KnowledgeCache }=await import('../../src/adapters/knowledge-cache');
	const root=await mkdtemp(join(tmpdir(),'ratel-scope-'));
	try {
		const store=new KnowledgeCache(root);
		await store.scope(['a.md','b.md']);
		await store.write(['a.md'],async()=>'sample',new AbortController().signal);
		const reopened=new KnowledgeCache(root);
		await reopened.scope(['b.md','a.md']);
		expect([...await reopened.read(async data=>[data])]).toEqual(['sample']);
		await new KnowledgeCache(root).scope(['b.md']);
		expect((await reopened.read(async()=>['stale'])).size).toBe(0);
	} finally {await rm(root,{recursive:true,force:true});}
});
