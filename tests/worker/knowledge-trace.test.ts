// @vitest-environment jsdom
/**
 * @file tests/worker/knowledge-trace.test.ts
 * @description 将客户端接到分析线程的真实消息入口，核对追查请求与回包
 * @module tests/worker/knowledge-trace
 * @depends adapters/knowledge-worker-client, worker/knowledge-worker
 */
import { expect,it,vi } from 'vitest';
import { KnowledgeWorkerClient } from '../../src/adapters/knowledge-worker-client';

it('线程协议 - 追查已加载来源 - 双端保留请求编号与位置且不返回向量',async()=>{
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
		const paths=['甲','乙','丙'];
		await client.prepare('trace',paths.map(path=>({path,inputHash:path,revision:1,chunkCount:1})),2);
		await client.add(paths.map(path=>({path,vector:new Float32Array([1,0]),startOffset:1,chunkIndex:0,headingPath:[]})));
		const hits=await client.trace({path:'甲',offset:1,exclude:['乙'],kind:'counterexample'});
		expect(hits).toStrictEqual([{path:'丙',offset:1,similarity:1}]);
		expect(post).toHaveBeenLastCalledWith({id:3,ok:true,value:hits});
	} finally {
		client.dispose();
		post.mockRestore();
		self.onmessage=previous;
	}
});
