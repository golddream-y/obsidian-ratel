// @vitest-environment jsdom
/**
 * @file tests/worker/knowledge-census.test.ts
 * @description 真实分析客户端与线程入口的双阶段消息往返
 * @module tests/worker/knowledge-census
 */
import { expect,it,vi } from 'vitest';
import { KnowledgeWorkerClient } from '../../src/adapters/knowledge-worker-client';

async function withWorker(run:(client:KnowledgeWorkerClient)=>Promise<void>) {
	vi.resetModules();
	const previous=self.onmessage;
	const target={
		onmessage:null as null|((e:{data:unknown})=>void),
		postMessage(data:unknown){self.onmessage?.(new MessageEvent('message',{data}));},
		terminate(){},
	};
	const client=new KnowledgeWorkerClient(()=>target as unknown as Worker);
	const post=vi.spyOn(self,'postMessage').mockImplementation((data:unknown)=>target.onmessage?.({data}));
	try {
		await import('../../src/worker/knowledge-worker');
		await run(client);
	} finally {
		client.dispose();
		post.mockRestore();
		self.onmessage=previous;
	}
}

it('分析线程 - 拟合后逐页全计 - 不回传向量且可从代表候选追查',()=>withWorker(async client=>{
	const paths=['甲.md','乙.md','丙.md'];
	const list=paths.map(path=>({path,inputHash:path,revision:1,chunkCount:1}));
	const row=(path:string)=>({path,vector:new Float32Array([1,0]),startOffset:1,chunkIndex:0,headingPath:[]});
	const sample=await client.prepare('census',list,2,true);
	await client.add(sample.map(s=>row(s.path)));
	await client.fitCensus();
	await client.add(paths.map(row));
	const result=await client.discover();
	expect(result.census?.clusters[0]?.paths).toHaveLength(3);
	expect(JSON.stringify(result)).not.toContain('vector');
	expect((await client.trace({path:'甲.md',offset:1,exclude:[],kind:'counterexample'})).length).toBe(2);
}));

it('近邻追查 - 全局前八均不在目标簇和时间窗 - 先按条件筛选再截断且两跳仍守范围',()=>withWorker(async client=>{
	const paths=[...Array.from({length:11},(_,i)=>'a'+i+'.md'),'b1.md','b2.md'];
	const list=paths.map(path=>({path,inputHash:path,revision:1,chunkCount:1}));
	const row=(path:string)=>({
		path,vector:new Float32Array(path.startsWith('a')?[1,0]:[.6,.8]),
		period:path==='b2.md'?'previous' as const:'recent' as const,
		startOffset:1,chunkIndex:0,headingPath:[],
	});
	const sample=await client.prepare('census',list,2,true);
	await client.add(sample.map(s=>row(s.path)));
	await client.fitCensus();
	await client.add(paths.map(row));
	const result=await client.discover();
	const cluster=result.census!.clusters.find(c=>c.paths.includes('b2.md'))!.id;
	const request={path:'a0.md',offset:1,exclude:[],kind:'counterexample' as const};
	const before=await client.trace(request);
	expect(before).toHaveLength(8);
	expect(before.every(hit=>hit.path.startsWith('a'))).toBe(true);
	expect((await client.trace({...request,cluster})).map(hit=>hit.path)).toEqual(['b1.md','b2.md']);
	expect((await client.trace({...request,period:'previous'})).map(hit=>hit.path)).toEqual(['b2.md']);
	for (const kind of ['counterexample','transfer','boundary'] as const) {
		const filtered=await client.trace({...request,cluster,period:'previous',kind});
		expect(filtered).toEqual([{path:'b2.md',offset:1,similarity:.6}]);
	}
}));
