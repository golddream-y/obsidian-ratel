/**
 * @file tests/core/knowledge-mining-signals.test.ts
 * @description 核对分析线程按来源统计的簇成员、代表块距离和簇内偏离
 * @module tests/core/knowledge-mining-signals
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

it('簇内偏离 - 同篇多块、版本折叠和近似并列 - 只计严格更近的不同来源', async()=>{
	const {engine}=fixture({
		'手册-v1.md':[[1,0]], '手册-v2.md':[[1,0]], '中心.md':[[1,0],[1,0]],
		'边缘甲.md':[[.8,.6]], '边缘乙.md':[[.8,-.59999]],
	});
	const {files,links}=await engine.discover();
	expect(files.map(f=>f.clusters)).toEqual([[0],[0],[0],[0],[0]]);
	const seen=new Set<string>();
	for (const link of links.filter(l=>l.kind==='semantic')) {
		for (const [side,path] of [link.a,link.b].entries()) {
			const edge=path.startsWith('边缘');
			expect(link.distances?.[side]).toBe(edge ? 0.2 : 0);
			expect(link.peripheral?.[side]).toBe(edge ? 0.6 : 0);
			seen.add(path);
		}
	}
	expect(seen.size).toBe(4);
	expect(seen.has('边缘甲.md') && seen.has('边缘乙.md')).toBe(true);
});

it('簇内偏离 - 只有两篇来源 - 保留余弦距离并省略偏离比例', async()=>{
	const {engine}=fixture({甲:[[1,0]],乙:[[.8,.6]]});
	const {links}=await engine.discover();
	expect(links[0]).toMatchObject({kind:'semantic',distances:[.0513,.0513],peripheral:[null,null]});
});

it('簇内偏离 - 三篇笔记中两篇同距 - 最远一篇的偏离比例保留四位小数',async()=>{
	const {engine}=fixture({甲:[[1,0]],乙:[[1,0]],丙:[[1,1]]});
	const {links}=await engine.discover();
	const pair=links.find(l=>l.kind==='semantic' && (l.a==='丙' || l.b==='丙'));
	expect(pair?.peripheral).toEqual(pair?.a==='丙' ? [0.6667,0] : [0,0.6667]);
});

it('跨簇统计 - 同篇跨两个簇且复用缓存 - 按原始两端对齐并排除探索抽样', async()=>{
	const a=[1,.1], b=[.1,1];
	const {engine,sources}=fixture({
		a1:[a],a2:[a],a3:[a],a4:[a],a5:[a],b1:[b],b2:[b],b3:[b],b4:[b],b5:[b],both:[a,b],
	});
	const result=await engine.discover();
	expect(result.files.find(f=>f.path==='both')?.clusters).toEqual([0,1]);
	expect(result.links.some(l=>l.kind==='crossTopic')).toBe(true);
	expect(result.links.some(l=>l.kind==='explore')).toBe(true);
	for (const link of result.links) {
		if (link.kind==='explore') {
			expect(link.distances).toBeUndefined();
			expect(link.peripheral).toBeUndefined();
			continue;
		}
		expect(link.distances).toEqual([0,0]);
		expect(link.peripheral).toEqual([0,0]);
		for (const [side,path] of [link.a,link.b].entries()) {
			const expected=path==='both' ? Number(link.offsets?.[side]===100) : Number(path.startsWith('b'));
			expect(link.clusters?.[side]).toBe(expected);
			expect(result.files.find(f=>f.path===path)?.clusters).toContain(expected);
		}
	}
	const cached=new KnowledgeEngine();
	cached.prepare('scan',sources,2);
	expect(cached.restore(engine.encode(sources.map(s=>s.path)))).toHaveLength(sources.length);
	expect(await cached.discover()).toEqual(result);
});
