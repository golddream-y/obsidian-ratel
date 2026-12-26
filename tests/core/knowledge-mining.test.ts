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
		expect(result.links.some(l => l.a === l.b || l.a.slice(0,2) !== l.b.slice(0,2))).toBe(false);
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
