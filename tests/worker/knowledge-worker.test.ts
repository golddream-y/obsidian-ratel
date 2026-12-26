// @vitest-environment jsdom
/**
 * @file tests/worker/knowledge-worker.test.ts
 * @description 浏览器线程回包校验和中止
 * @module tests/worker/knowledge-worker
 */
import { expect,it,vi } from 'vitest';
import { KnowledgeWorkerClient } from '../../src/adapters/knowledge-worker-client';

it('处理分析页 - 乱序响应或中止 - 不接受旧响应并结算请求',async()=>{
	const target={postMessage:vi.fn(),terminate:vi.fn(),onmessage:null as null|((e:{data:unknown})=>void)};
	const client=new KnowledgeWorkerClient(()=>target as unknown as Worker);
	const result=client.prepare('v',[],512);
	const {id}=target.postMessage.mock.calls[0]![0] as {id:number};
	target.onmessage?.({data:{id:id-1,ok:true,value:[1]}});
	target.onmessage?.({data:{id,ok:true,value:[]}});
	expect(await result).toEqual([]);
	const run=client.discover();
	client.dispose();
	await expect(run).rejects.toThrow();
	expect(target.terminate).toHaveBeenCalledOnce();
});
