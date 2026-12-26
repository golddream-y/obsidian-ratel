/**
 * @file src/worker/knowledge-worker.ts
 * @description 只消费已授权的向量，不依赖宿主、文件或网络
 * @module worker/knowledge-worker
 */
import { KnowledgeEngine, type MiningRow, type MiningSource } from '../core/knowledge-mining';

const engine = new KnowledgeEngine();
export type AnalysisRequest =
	| {method:'prepare';identity:string;sources:MiningSource[];dimensions:number}
	| {method:'add';rows:MiningRow[]}
	| {method:'encode';paths:string[]}
	| {method:'restore';page:string}
	| {method:'discover'};

self.onmessage = (event:MessageEvent<AnalysisRequest & {id:number}>)=>{
	const msg=event.data;
	const execute=async () => {
		switch(msg.method) {
			case 'prepare': return engine.prepare(msg.identity,msg.sources,msg.dimensions);
			case 'add': return engine.add(msg.rows);
			case 'encode': return engine.encode(msg.paths);
			case 'restore': return engine.restore(msg.page);
			case 'discover': return engine.discover();
		}
	};
	void execute().then(
		value=>self.postMessage({id:msg.id,ok:true,value}),
		()=>self.postMessage({id:msg.id,ok:false}),
	);
};
