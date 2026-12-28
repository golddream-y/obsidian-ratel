/**
 * @file tests/core/knowledge-trace.test.ts
 * @description 从已核实位置追查新近邻，检查两跳定位、版本排重与范围切换
 * @module tests/core/knowledge-trace
 * @depends core/knowledge-mining
 */
import { expect, it } from 'vitest';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';

function fixture(notes:Record<string,number[][]>) {
	const engine=new KnowledgeEngine();
	const sources=Object.entries(notes).map(([path,vectors])=>({path,inputHash:path,revision:1,chunkCount:vectors.length}));
	engine.prepare('scan',sources,2);
	for (const [path,vectors] of Object.entries(notes)) {
		engine.add(vectors.map((v,chunkIndex)=>({
			path,vector:Float32Array.from(v),chunkIndex,headingPath:['章节'+chunkIndex],startOffset:100*chunkIndex,
		})));
	}
	return {engine,sources};
}

it('追查迁移 - 从指定代表块经新材料转接 - 每条边只返回真实命中位置和对应余弦', async()=>{
	const {engine}=fixture({
		起点:[[0,1],[1,0]], 过渡:[[-1,0],[4,3]], 相邻:[[3,-4]], 另一侧:[[0,1],[7,24]], 背面:[[-1,-1]],
	});
	const hits=await engine.trace({path:'起点',offset:100,exclude:['起点'],kind:'transfer'});
	expect(hits).toStrictEqual([
		{path:'过渡',offset:100,similarity:.8},
		{path:'相邻',offset:0,similarity:.6},
		{path:'另一侧',offset:100,similarity:.8,via:'过渡'},
	]);
});

it('追查迁移 - 只剩两篇且第二篇与首篇更接近 - 优先显示可复核的转接',async()=>{
	const {engine}=fixture({起点:[[1,0]], 过渡:[[4,3]], 另一侧:[[7,24]]});
	expect(await engine.trace({path:'起点',offset:0,exclude:[],kind:'transfer'})).toEqual([
		{path:'过渡',offset:0,similarity:.8},
		{path:'另一侧',offset:0,similarity:.8,via:'过渡'},
	]);
});

it('追查原文 - 档案内存在无法定位的候选 - 不让错误位置占用候选名额',async()=>{
	const engine=new KnowledgeEngine();
	const paths=['起点','无效','有效'];
	engine.prepare('scan',paths.map(path=>({path,inputHash:path,revision:1,chunkCount:1})),2);
	engine.add(paths.map(path=>({path,chunkIndex:0,startOffset:path==='无效'?-1:0,vector:new Float32Array([1,0]),headingPath:[]})));
	for (const kind of ['counterexample','boundary','transfer'] as const) {
		expect(await engine.trace({path:'起点',offset:0,exclude:[],kind})).toEqual([{path:'有效',offset:0,similarity:1}]);
	}
});

it('追查原文 - 来源或定位已失效 - 不用其他章节或旧范围补位', async()=>{
	const {engine,sources}=fixture({起点:[[1,0]], 相邻:[[1,1]]});
	const request={path:'起点',offset:0,kind:'counterexample' as const,exclude:[]};
	expect(await engine.trace({...request,offset:17})).toEqual([]);
	expect(await engine.trace({...request,path:'未知'})).toEqual([]);
	expect(await engine.trace(request)).toEqual([{path:'相邻',offset:0,similarity:.7071}]);
	engine.prepare('scan',sources.slice(0,1),2);
	expect(await engine.trace(request)).toEqual([]);
});

it('追查原文 - 起点、送检材料与候选都有多版本 - 三种追查均去重并保留独立项目', async()=>{
	const {engine}=fixture({
		'起点-v1.md':[[1,0]], '起点-v2.md':[[1,0]], '旧版-v3.md':[[1,0]],
		'候选-v1.md':[[1,1]], '候选-v2.md':[[4,3]], '其他/候选-v1.md':[[1,1]],
	});
	for (const kind of ['counterexample','boundary','transfer'] as const) {
		const hits=await engine.trace({path:'起点-v1.md',offset:0,exclude:['旧版-v1.md'],kind});
		expect(hits.map(h=>h.path)).toEqual(['候选-v2.md','其他/候选-v1.md']);
	}
});

it('追查边界 - 大量近似段落 - 优先补充另一方向并且最多返回八项', async()=>{
	const {engine}=fixture({
		起点:[[1,0]], 另一侧:[[4,-3]],
		...Object.fromEntries(Array.from({length:100},(_,i)=>['文档'+i,[[8,5+i/1000]]])),
	});
	const request={path:'起点',offset:0,exclude:[]};
	const near=await engine.trace({...request,kind:'counterexample'});
	expect(near).toHaveLength(8);
	expect(near.every(h=>h.path.startsWith('文档') && !h.via)).toBe(true);
	const hits=await engine.trace({...request,kind:'boundary'});
	expect(hits).toHaveLength(8);
	expect(hits.slice(0,3)).toContainEqual({path:'另一侧',offset:0,similarity:.8});
});

it('追查反例 - 跨簇材料只略为相近 - 优先同簇但保留原始相似度',async()=>{
	const groups=Object.fromEntries(Array.from({length:9},(_,i)=>['a'+i,[i%2 ? [0,1] : [1,0]]]));
	const {engine,sources}=fixture({...groups,起点:[[72,69]], 同簇:[[1,0]], 异簇:[[.05,1]]});
	const request={path:'起点',offset:0,kind:'counterexample' as const,exclude:Object.keys(groups)};
	await engine.discover();
	const hits=await engine.trace(request);
	expect(hits.map(h=>h.path)).toEqual(['同簇','异簇']);
	expect(hits[0]!.similarity).toBeLessThan(hits[1]!.similarity);
	// 新的范围尚未聚类，不能沿用上次的簇偏好。
	engine.prepare('scan',sources.slice(-3),2);
	expect((await engine.trace(request)).map(h=>h.path)).toEqual(['异簇','同簇']);
});
