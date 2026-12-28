/**
 * @file tests/core/knowledge-selection.test.ts
 * @description 用合成向量核对候选组的范围、主题轮换与复核成本
 * @module tests/core/knowledge-selection
 */
import { describe, expect, it } from 'vitest';
import { KnowledgeEngine, type MiningLink, type MiningResult } from '../../src/core/knowledge-mining';
import { selectReviewLinks } from '../../src/core/knowledge-selection';

const semantic = (a:string,b:string,score:number,bucket=0):MiningLink => ({
	a,b,kind:'semantic',offsets:[0,0],similarity:score,centrality:0.8,clusters:[bucket,bucket],
});
const data = (links:MiningLink[]):MiningResult => ({
	files:[...new Set(links.flatMap(link=>[link.a,link.b]))].map(path=>({path,offsets:[0]})),links,topics:[],
});

describe('知识库复核选材',()=>{
	it('两簇选材 - 只有两个相关主题 - 四组复核中保留两组跨主题对照',async()=>{
		const engine=new KnowledgeEngine();
		const paths=Array.from({length:24},(_,i)=>(i<12?'部署':'开业')+i+'.md');
		engine.prepare('two',paths.map(path=>({path,inputHash:path,chunkCount:1,revision:1})),2);
		engine.add(paths.map((path,i)=>({
			path,vector:Float32Array.from(i<12?[1,0]:[0.6,0.8]),chunkIndex:0,startOffset:0,headingPath:[],
		})));
		const result=await engine.discover();
		const groups=selectReviewLinks(result,4);
		expect(groups.map(g=>g.kind)).toEqual(['semantic','crossTopic','semantic','crossTopic']);
		for (const link of result.links) {
			if (link.kind==='explore') continue;
			expect(link.clusters?.[0]===link.clusters?.[1]).toBe(link.kind==='semantic');
			expect(link.a.slice(0,2)===link.b.slice(0,2)).toBe(link.kind==='semantic');
		}
	});
	it('异簇候选 - 三个相似度不同的向量簇 - 优先比较最近的另一个簇',async()=>{
		const engine=new KnowledgeEngine();
		const vectors=[[1,0],[0.8,0.6],[0.28,0.96]];
		const paths=Array.from({length:24},(_,i)=>String.fromCharCode(65+Math.floor(i/8))+i+'.md');
		engine.prepare('three',paths.map(path=>({path,inputHash:path,chunkCount:1,revision:1})),2);
		engine.add(paths.map((path,i)=>({
			path,vector:Float32Array.from(vectors[Math.floor(i/8)]!),chunkIndex:0,startOffset:0,headingPath:[],
		})));
		const {links}=await engine.discover();
		const fromA=links.find(l=>l.a.startsWith('A')&&l.kind==='crossTopic');
		expect(fromA?.b.startsWith('B')).toBe(true);
	});
	it('大库分组 - 同一宽主题占四成、每篇含多个块 - 按实际支持者命名并限制跨主题候选数量',async()=>{
		const engine=new KnowledgeEngine();
		const titles=['证照核验','开店排期','回滚验证','签收时点','交接清单','索引成本','版本提测'];
		const files=Array.from({length:3000},(_,i)=>({
			path:'AI '+titles[i<1200?i%2:2+i%5]+i+'.md',
			inputHash:'file-'+String((i*197)%3000).padStart(4,'0'),chunkCount:3,revision:1,
		}));
		engine.prepare('large',files,7);
		files.forEach(({path},i)=>{
			const bucket=i<1200 ? 0 : 1+i%5;
			const vector=new Float32Array(7);
			vector[bucket]=1;
			vector[6]=0.25;
			engine.add([0,1,2].map(chunkIndex=>({path,vector,chunkIndex,startOffset:100*chunkIndex,headingPath:['通用标题']})));
		});
		const result=await engine.discover();
		expect(result.files).toHaveLength(3000);
		expect(result.files.every(f=>f.offsets.length<=3)).toBe(true);
		expect(result.topics.find(t=>t.words.includes('证照核验'))?.paths).toHaveLength(600);
		expect(result.topics.every(t=>!t.words.includes('ai')&&!t.words.includes('通用标题'))).toBe(true);
		expect(result.links.length).toBeLessThanOrEqual(64*8);
		expect(new Set(result.links.map(l=>l.a)).size).toBeLessThanOrEqual(64);
		expect(result.links.filter(l=>l.kind!=='explore').every(l=>Number.isFinite(l.similarity)&&Number.isFinite(l.centrality))).toBe(true);
		const groups=selectReviewLinks(result,6);
		expect(groups).toHaveLength(6);
		expect(new Set(groups.flatMap(l=>[l.a,l.b])).size).toBe(12);
		expect(new Set(groups.flatMap(l=>l.clusters)).size).toBe(6);
		expect(new Set(groups.map(l=>l.kind))).toEqual(new Set(['semantic','crossTopic']));
	});
	it('代表选择 - 同簇材料的路径顺序与中心性不同 - 先选中心且不把同一手册的版本当作独立对照',async()=>{
		const engine=new KnowledgeEngine();
		const paths=['A 边缘.md','B 手册-v34.md','B 手册-v35.md','C 中心.md','D 中心.md'];
		engine.prepare('small',paths.map(path=>({path,inputHash:path,chunkCount:1,revision:1})),2);
		engine.add(paths.map((path,i)=>({
			path,vector:Float32Array.from([1,[1,-0.6,-0.4,0,0][i]!]),chunkIndex:0,startOffset:0,headingPath:[],
		})));
		const result=await engine.discover();
		expect(result.links[0]?.a).toMatch(/中心/);
		expect(result.links.some(l=>l.a.includes('手册')&&l.b.includes('手册'))).toBe(false);
	});
	it('选材 - 高相似度重复起点、相邻版本和单主题挤占 - 不同来源轮换，保留跨主题名额',()=>{
		const best=semantic('上线','联调',0.96);
		const cross:MiningLink={...semantic('门店','机房',0.68),kind:'crossTopic',clusters:[1,2]};
		const third=semantic('轮值','交付',0.77,3);
		const result=data([
			semantic('手册-v34.md','手册-v35.md',1),semantic('一','二',0.92),
			semantic('一','三',0.93),best,semantic('联调','上线',0.95),cross,third,
		]);
		expect(selectReviewLinks(result,3)).toEqual([best,cross,third]);
		expect(selectReviewLinks({...result,links:[...result.links].reverse()},3)).toEqual([best,cross,third]);
	});
	it('定位校验 - 旧定位、无授权来源、探索项与相邻版本 - 不以低质材料凑满配额',()=>{
		const ok=semantic('文档 v1.2.md','乙',0.9);
		const result=data([ok,semantic('文档 v1.3.md','丙',0.8),
			{...semantic('丁','戊',1),offsets:[3,0]},{...semantic('己','庚',1),kind:'explore'},
			{...semantic('辛','壬',1),offsets:[-1,0]},semantic('癸','癸',1)]);
		result.links.push(semantic('未知','不在当前范围',1));
		expect(selectReviewLinks(result,8)).toEqual([ok]);
		expect(selectReviewLinks(result,0)).toEqual([]);
		expect(selectReviewLinks(result,NaN)).toEqual([]);
	});
	it('有限名额 - 最强近邻会占用唯一跨主题来源 - 在有余地时优先保留两类',()=>{
		const first=semantic('甲','乙',0.95);
		const alternative=semantic('丙','丁',0.89,1);
		const cross:MiningLink={...semantic('乙','戊',0.7),kind:'crossTopic',clusters:[0,2]};
		const result=data([first,alternative,cross]);
		expect(selectReviewLinks(result,1)).toEqual([first]);
		expect(selectReviewLinks(result,2)).toEqual([alternative,cross]);
	});
	it('主题计数 - 中等大小的杂簇只有局部共词 - 无关来源不计入共同词的支持者',async()=>{
		const engine=new KnowledgeEngine();
		const paths=Array.from({length:40},(_,i)=>i<3 ? '联调'+i : i<10 ? 'A'+i : 'B'+i);
		engine.prepare('v',paths.map(path=>({path,inputHash:path,revision:1,chunkCount:1})),2);
		engine.add(paths.map((path,i)=>({
			path,vector:Float32Array.from(i<10?[1,0]:[0,1]),chunkIndex:0,startOffset:0,headingPath:[],
		})));
		const result=await engine.discover();
		expect(result.topics.find(t=>t.words.includes('联调'))?.paths).toHaveLength(3);
	});
});
