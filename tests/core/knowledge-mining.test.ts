/**
 * @file tests/core/knowledge-mining.test.ts
 * @description 用可控的小向量隔离聚类、去重与跨领域候选行为
 * @module tests/core/knowledge-mining
 */
import { describe, expect, it } from 'vitest';
import { KnowledgeEngine, practiceLinks } from '../../src/core/knowledge-mining';

const source = (path: string, inputHash = path, chunkCount = 1) => ({ path, inputHash, chunkCount, revision: 1 });
const row = (path: string, v: number[], chunkIndex = 0) => ({
	path, vector: Float32Array.from(v), chunkIndex, startOffset: 100 * chunkIndex, headingPath: ['起点' + chunkIndex],
});

describe('本地知识梳理', () => {
	it('生成主题 - 长文件和相同副本 - 每来源一次且标题可解释', async () => {
		const engine = new KnowledgeEngine();
		const paths = Array.from({ length: 20 }, (_, i) => (i < 10 ? '部署' : '阅读') + i + '.md');
		const scope = [...paths.map((p, i) => source(p, p, i ? 1 : 40)), source('重印.md', paths[0])];
		expect(engine.prepare('v', scope, 2)).toHaveLength(20);
		paths.forEach((p, i) => engine.add(Array.from({ length: i ? 1 : 40 }, (_, j) => row(p, i < 10 ? [1,0] : [0,1], j))));
		const result = await engine.discover();
		expect(result.files).toHaveLength(20);
		expect(result.files[0]!.offsets.length).toBeLessThanOrEqual(3);
		expect(result.topics.map(t => t.words[0]).sort()).toEqual(['部署','阅读'].sort());
		for (const topic of result.topics) expect(new Set(topic.paths).size).toBe(topic.paths.length);
		expect(result.links.some(l => l.a === l.b || (l.kind==='semantic' && l.a.slice(0,2) !== l.b.slice(0,2)))).toBe(false);
		expect(result.links.some(l => l.kind==='explore' && l.a.slice(0,2)!==l.b.slice(0,2))).toBe(true);
		expect(engine.prepare('v', scope, 2)).toEqual([]);
		expect(engine.prepare('v', [source(paths[1]!, 'change')], 2)).toHaveLength(1);
	});
	it('恢复扫描 - 部分、错维与未授权向量 - 拒绝混合且不复用半份来源', async () => {
		const e = new KnowledgeEngine();
		const scope = [source('a', 'x', 2)];
		e.prepare('v', scope, 2);
		expect(() => e.add([row('b',[1,0])])).toThrow();
		for (const v of [[0,0],[NaN,1],[1,2,3]]) expect(() => e.add([row('a',v)])).toThrow();
		e.add([row('a',[1,2])]);
		await expect(e.discover()).rejects.toThrow();
		expect(e.prepare('v',scope,2)).toEqual(scope);
		e.add([row('a',[1,0]),row('a',[0,1],1)]);
		await e.discover();
		expect(e.prepare('v2',scope,2)).toEqual(scope);
	});
	it('跨领域候选 - 相反顺序、相同动作与同源 - 并列对照、独立取样', () => {
		const links = practiceLinks([
			{path:'a',text:'我把回滚预案检查提前到排期前。'},
			{path:'b',text:'运营团队先核验营业执照，再确定开业日期。',offset:235},
			{path:'c',text:'改为排期后检查。'},
			{path:'a',text:'再次排期前检查。'},
			{path:'d',text:'排期前，发布报告。'},
		]);
		expect(links.some(l=>l.kind==='practice' && l.a==='a' && l.b==='b')).toBe(true);
		expect(links.some(l=>l.kind==='contrast' && l.b==='c')).toBe(true);
		expect(links.some(l=>l.a===l.b || l.a==='d' || l.b==='d')).toBe(false);
		expect(links.find(l=>l.a==='a'&&l.b==='b')?.offsets).toEqual([0,235]);
	});
});
it('候选分配 - 同主题近邻足够 - 首篇仍有两个跨主题和两个不依赖词表的探索名额',async()=>{
	const paths=Array.from({length:48},(_,i)=>String.fromCharCode(65+Math.floor(i/8))+i+'.md');
	const engine=new KnowledgeEngine();
	engine.prepare('v',paths.map(p=>source(p)),7);
	engine.add(paths.map((p,i)=>({...row(p,[0.15,...Array.from({length:6},(_,j)=>+(j===Math.floor(i/8)))]),startOffset:i})));
	const {links}=await engine.discover();
	const first=links.filter(l=>l.a===links[0]!.a);
	expect(first.filter(l=>l.kind==='semantic')).toHaveLength(4);
	expect(first.filter(l=>l.kind==='crossTopic')).toHaveLength(2);
	expect(first.filter(l=>l.kind==='explore')).toHaveLength(2);
	expect(links.every(l=>l.a!==l.b && l.offsets?.[0]===paths.indexOf(l.a) && l.offsets?.[1]===paths.indexOf(l.b))).toBe(true);
	expect(new Set(links.map(l=>JSON.stringify([l.a,l.b].sort()))).size).toBe(links.length);
	for (const path of paths) expect(links.filter(l=>l.a===path).length).toBeLessThanOrEqual(8);
});
it('没有相近的向量 - 不同主题的小库 - 仍可手动对照但不声称语义接近',async()=>{
	const engine=new KnowledgeEngine();
	engine.prepare('v',[source('甲'),source('乙')],2);
	engine.add([row('甲',[1,0]),row('乙',[0,1])]);
	const {links}=await engine.discover();
	expect(links).toHaveLength(1);
	expect(links[0]).toMatchObject({offsets:[0,0],kind:'explore'});
	expect(new Set([links[0]!.a,links[0]!.b])).toEqual(new Set(['甲','乙']));
});
it('候选补位 - 多份相近材料已先展示 - 不把排名靠后的条目说成语义近邻',async()=>{
	const engine=new KnowledgeEngine();
	const paths=Array.from({length:11},(_,i)=>String.fromCharCode(65+i));
	engine.prepare('v',paths.map(p=>source(p)),2);
	engine.add(paths.map((path,i)=>row(path,[Math.cos(i/10),Math.sin(i/10)])));
	const {links}=await engine.discover();
	for (const {a,b,kind} of links) {
		if (kind!=='semantic') continue;
		const distance=Math.abs(paths.indexOf(a)-paths.indexOf(b));
		const nearer=paths.filter(p=>p!==a && Math.abs(paths.indexOf(p)-paths.indexOf(a))<distance);
		expect(nearer.length).toBeLessThan(5);
	}
});
it('候选补位 - 同一主题的九份来源 - 其余名额作为探索提供',async()=>{
	const paths=Array.from('abcdefghi');
	const engine=new KnowledgeEngine();
	engine.prepare('v',paths.map(p=>source(p)),2);
	engine.add(paths.map(p=>row(p,[1,0])));
	const {links}=await engine.discover();
	expect(links.filter(l=>l.a===links[0]?.a)).toHaveLength(8);
	expect(links.slice(0,8).filter(l=>l.kind==='explore').length).toBeGreaterThanOrEqual(3);
});
it('小集合 - 仅共同词来源成组 - 无关笔记不跟随首个标签',async()=>{
	const paths=['部署1','部署2','阅读3','阅读4','甲','乙','丙'];
	const e=new KnowledgeEngine();
	e.prepare('v',paths.map(p=>source(p)),2);
	e.add(paths.map(p=>row(p,p.startsWith('部署')?[1,0]:[0,1])));
	const result=await e.discover();
	expect(result.topics.find(t=>t.words.includes('部署'))?.paths.sort()).toEqual(['部署1','部署2']);
	expect(result.topics.find(t=>t.words.includes('阅读'))?.paths.sort()).toEqual(['阅读3','阅读4']);
});
it('候选截断 - 两组各三百篇 - 轮流展示且不越界',async()=>{
	const paths=Array.from({length:600},(_,n)=>(n<300?'部署':'阅读')+n);
	const e=new KnowledgeEngine();
	e.prepare('v',paths.map(p=>source(p)),2);
	e.add(paths.map(p=>row(p,p.startsWith('部署')?[1,0]:[0,1])));
	const result=await e.discover();
	expect(result.links.length).toBeLessThanOrEqual(512);
	expect(result.links.some(l=>l.a.startsWith('阅读'))).toBe(true);
});

it.each([[5000,2],[10000,1]])('大库 - %i 篇 512 维笔记 - 保留全部来源并按容量缩减代表数', (size,expected)=>{
	const engine=new KnowledgeEngine();
	const files=Array.from({length:size},(_,i)=>source(i+'.md',String(i),3));
	expect(engine.prepare('v',files,512)).toHaveLength(size);
	const path=files[0]!.path;
	engine.add(Array.from({length:3},(_,i)=>row(path, Array.from({length:512},(_,k)=>Number(i===k)),i)));
	const sample=JSON.parse(engine.encode([path])) as {samples:{rows:unknown[]}[]};
	expect(sample.samples[0]!.rows).toHaveLength(expected);
});
