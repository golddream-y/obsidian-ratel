/**
 * @file tests/core/knowledge-storage.test.ts
 * @description 验证纠正的本地隔离与撤权
 * @module tests/core/knowledge-storage
 */
import { it,expect } from 'vitest';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeDecisions, KnowledgePolicy } from '../../src/adapters/knowledge-storage';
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
