// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-discoveries.test.ts
 * @description 使用虚构片段和独立目录验证模型提议从复核到撤回的完整流程
 * @module tests/core/knowledge-discoveries
 */
import { afterEach,expect,it,vi } from 'vitest';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeDecisions } from '../../src/adapters/knowledge-storage';
import { KnowledgeController } from '../../src/ui/knowledge/controller';
import type { MiningHost } from '../../src/core/knowledge-session';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';
import { sha256 } from '../../src/utils/hash';

const files=['阅读.md','面试.md','补充.md'];
const a='我合上书复述，再翻书检查漏点。', b='我凭记忆作答，再对照标准答案补漏。';
const quotes=[a,b,'这是另一份授权材料。'];
const claim='先回忆，再找遗漏。';
const roots:string[]=[];
afterEach(async()=>{for (const root of roots.splice(0)) await rm(root,{recursive:true,force:true});});

async function fixture(){
	const root=await mkdtemp(join(tmpdir(),'ratel-model-'));
	roots.push(root);
	const notes=new Map(files.map((p,i)=>[p,quotes[i]!]));
	const allow=new Set(files);
	let paths=files.slice(0,2);
	const response={claim,kind:'analogy',direction:false,difference:'原书与标准答案不同。',link:'',split:false};
	const host:MiningHost={
		identity:'manual',dimensions:512,files:()=>[...files],allowed:path=>allow.has(path),
		read:async path=>notes.get(path)!,stat:path=>({mtime:1,size:notes.get(path)!.length}),
		worker:{prepare:vi.fn(),add:vi.fn(),discover:vi.fn(),dispose:vi.fn()},current:()=>true,busy:()=>false,
	};
	const chat=vi.fn(async function*(){
		const facts=[a,b].map((quote,i)=>({id:'f'+i,source:paths.indexOf(files[i]!)+1,quote,action:i?'作答':'复述',mode:'记录',
			...(!i && response.link ? {[response.link]:['f1']}:{})}));
		const {kind,difference,claim,direction}=response;
		const ids=direction?['f1','f0']:['f0','f1'];
		const rel={kind,difference,claim,support:ids,against:[],...(kind==='analogy'?{}:{from:ids[0],to:ids[1]})};
		const relations=[rel];
		if (response.split) {
			facts.push({...facts[0]!,id:'f2',action:'检查'},{...facts[1]!,id:'f3',action:'对照'});
			relations.push({...rel,claim:'找出差异。',support:['f2','f3']});
		}
		yield {text:JSON.stringify({facts,relations,unknowns:['隔天还能记住多少？']}),finishReason:'stop' as const};
	});
	const view=async (order=files.slice(0,2),compare=true)=>{
		paths=order;
		const ctrl=new KnowledgeController({host:()=>host,check:async()=>true,model:()=>({client:{chat},label:'test',context:8000}),
			decisions:new KnowledgeDecisions(root),open:vi.fn(),save:vi.fn()});
		await ctrl.scan({},()=>{});
		if (compare) await ctrl.compare(order);
		return ctrl;
	};
	return {view,chat,host,notes,allow,response,raw:()=>readFile(join(root,'knowledge-decisions.json'),'utf8')};
}

it('跨主题发现 - 用户确认后才保留 - 重开模型并回查两处引文无需再次推理',async()=>{
	const {view,chat,raw}=await fixture();
	const ctrl=await view();
	expect(ctrl.relations()).toEqual([]);
	await ctrl.analyze();
	expect(ctrl.discoveries()[0]?.claim).toBe(claim);
	expect(ctrl.unknowns()).toEqual(['隔天还能记住多少？']);
	expect(await ctrl.knowledge()).toEqual([]);
	const current=ctrl.discoveries()[0]!;
	await expect(ctrl.reviewDiscovery({...current},{kind:'confirmed'})).rejects.toThrow();
	await ctrl.reviewDiscovery(current,{kind:'confirmed'});
	await expect(ctrl.reviewDiscovery(current,null)).rejects.toThrow();
	const data=await raw();
	for (const text of [...files,a,b,'隔天']) expect(data).not.toContain(text);
	const next=await view(undefined,false);
	const [item]=await next.knowledge();
	expect(item?.claim).toBe(claim);
	expect(item?.nodes.map(n=>n.action)).toEqual(['复述','作答']);
	const reopened=await next.inspect(item!);
	expect(reopened.excerpts.map(e=>e.text)).toEqual([a,b]);
	expect(reopened.retained?.claim).toBe(claim);
	expect(chat).toHaveBeenCalledOnce();
	await next.removeKnowledge(item!);
	expect(await (await view()).knowledge()).toEqual([]);
});

it('复核 - 交换顺序可以恢复，改写不能沿用确认，拒绝不因换词丢失',async()=>{
	const {view,response}=await fixture();
	const ctrl=await view();
	await ctrl.analyze();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'confirmed'});
	const next=await view([files[1]!,files[0]!]);
	await next.analyze();
	expect(next.discoveries()[0]?.review?.kind).toBe('confirmed');
	response.claim='复述结束后再找遗漏。';
	await next.analyze();
	expect(next.discoveries()[0]?.review).toBeUndefined();
	await next.reviewDiscovery(next.discoveries()[0]!,{kind:'rejected'});
	response.claim='作答后才对答案。';
	await next.analyze();
	expect(next.discoveries()[0]?.review?.kind).toBe('rejected');
	expect(await next.knowledge()).toEqual([]);
	await next.reviewDiscovery(next.discoveries()[0]!,null);
	expect(next.discoveries()[0]?.review).toBeUndefined();
});

it('有向关系 - 反转方向 - 不沿用原关系判断',async()=>{
	const {view,response}=await fixture();
	response.kind='depends_on';
	const ctrl=await view();
	await ctrl.analyze();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'confirmed'});
	response.direction=true;
	await ctrl.analyze();
	expect(ctrl.discoveries()[0]?.review).toBeUndefined();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'corrected',text:'反向依赖',reverse:true});
	const reversed=(await ctrl.knowledge()).find(item=>item.corrected);
	expect(reversed?.nodes.find(n=>n.direction==='from')?.action).toBe('复述');
	await ctrl.analyze();
	expect(ctrl.discoveries()[0]?.review).toMatchObject({reverse:true});
});

it('同一句中的两组动作 - 拒绝或纠正其中一项 - 不拒绝另一项或撤回它的依据',async()=>{
	const {view,response}=await fixture();
	response.split=true;
	const ctrl=await view();
	const [one]=await ctrl.analyze();
	expect(ctrl.discoveries()).toHaveLength(2);
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'rejected'});
	await ctrl.reviewDiscovery(ctrl.discoveries().find(d=>d.claim==='找出差异。')!,{kind:'confirmed'});
	await ctrl.reviewFact(one!,{kind:'corrected',text:'这部分由同学负责。'});
	expect((await ctrl.knowledge()).map(item=>item.claim)).toEqual(['找出差异。']);
	const next=await view();
	await next.analyze();
	expect(next.discoveries().map(item=>item.review?.kind)).toEqual(['confirmed']);
});

it('模型回查 - 原始片段是非首段且索引暂不可用 - 按保存位置核对，手选不能随意指定位置',async()=>{
	const {view,notes,host}=await fixture();
	const engine=new KnowledgeEngine();
	const chosen=files.slice(0,2);
	const prefix='这是此前的记录。\n';
	for (const path of chosen) notes.set(path,prefix+notes.get(path)!);
	const records=await Promise.all(chosen.map(async path=>({path,revision:1,inputHash:await sha256(notes.get(path)!),chunkCount:1})));
	host.dimensions=2;
	host.client={listAnalyzable:async()=>records,openAnalysis:async()=>'ok',closeAnalysis:async()=>{},pageAnalysis:async()=>({
		done:true,rows:chosen.map(path=>({path,vector:new Float32Array([1,0]),chunkIndex:0,headingPath:[],startOffset:prefix.length})),
	})};
	host.worker={prepare:async(...args)=>engine.prepare(...args),add:async rows=>engine.add(rows),discover:()=>engine.discover(),dispose:()=>{}};
	const indexed=await view();
	await indexed.analyze();
	await indexed.reviewDiscovery(indexed.discoveries()[0]!,{kind:'confirmed'});
	host.client=undefined;
	const manual=await view(undefined,false);
	await expect(manual.compare(chosen,[prefix.length,prefix.length])).rejects.toThrow();
	const [saved]=await manual.knowledge();
	const comparison=await manual.inspect(saved!);
	expect(comparison.excerpts.map(part=>part.text)).toEqual([a,b]);
	await manual.open(comparison.excerpts[0]!);
});

it('同一组事实 - 结果被重新解释为条件 - 不自动认可新解释',async()=>{
	const {view,response}=await fixture();
	response.link='resultIds';
	const ctrl=await view();
	await ctrl.analyze();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'confirmed'});
	response.link='conditionIds';
	await ctrl.analyze();
	expect(ctrl.discoveries()[0]?.review).toBeUndefined();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'rejected'});
	response.link='resultIds';
	await ctrl.analyze();
	expect(ctrl.discoveries()[0]?.review?.kind).toBe('confirmed');
	expect(await ctrl.knowledge()).toHaveLength(1);
	response.link='conditionIds';
	response.claim='同一条件的另一种表述。';
	await ctrl.analyze();
	expect(ctrl.discoveries()[0]?.review?.kind).toBe('rejected');
});

it('事实否决 - 同步撤回关联发现，重开后不能继续确认被否决的依据',async()=>{
	const {view}=await fixture();
	const ctrl=await view();
	const [fact]=await ctrl.analyze();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'confirmed'});
	await ctrl.reviewFact(fact!,{kind:'rejected'});
	expect(ctrl.discoveries()).toEqual([]);
	const next=await view();
	expect(await next.knowledge()).toEqual([]);
	await next.analyze();
	expect(next.discoveries()).toEqual([]);
});

it('来源撤权或版本变化 - 隐藏全部相关文字并阻止旧对象回查',async()=>{
	const {view,notes,allow}=await fixture();
	const ctrl=await view(files);
	await ctrl.analyze();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'corrected',text:'三篇合看仍需复查。'});
	const [item]=await ctrl.knowledge();
	expect(item?.claim).toBe('三篇合看仍需复查。');
	allow.delete(files[2]!);
	expect(ctrl.discoveries()).toEqual([]);
	expect(ctrl.unknowns()).toEqual([]);
	await expect(ctrl.inspect(item!)).rejects.toThrow();
	expect(await (await view()).knowledge()).toEqual([]);
	allow.add(files[2]!);
	notes.set(files[2]!,'变更后的说明。');
	expect(await (await view()).knowledge()).toEqual([]);
});

it('全部清除 - 当前卡片和磁盘撤销，取消后不再暴露模型内容',async()=>{
	const {view}=await fixture();
	const ctrl=await view();
	await ctrl.analyze();
	await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'confirmed'});
	await ctrl.forget();
	expect(await ctrl.knowledge()).toEqual([]);
	expect(ctrl.discoveries().some(x=>!!x.review)).toBe(false);
	ctrl.cancel();
	expect(ctrl.discoveries()).toEqual([]);
	expect(ctrl.unknowns()).toEqual([]);
});

it('手动回查 - 一份来源超限或暂时读不到 - 仍可查看并移除无关的判断',async()=>{
	const {view,host,notes}=await fixture();
	for (const selection of [files,files.slice(0,2)]) {
		const ctrl=await view(selection);
		await ctrl.analyze();
		await ctrl.reviewDiscovery(ctrl.discoveries()[0]!,{kind:'confirmed'});
	}
	const extra=files[2]!;
	const normal=host.stat;
	host.stat=path=>path===extra?{mtime:2,size:8*1024*1024+1}:normal(path);
	const read=vi.fn(async(path:string)=>{
		if (path===extra) throw new Error('暂不可读');
		return notes.get(path)!;
	});
	host.read=read;
	const large=await view(undefined,false);
	expect(await large.knowledge()).toHaveLength(1);
	expect(read).not.toHaveBeenCalledWith(extra);
	host.stat=normal;
	const next=await view(undefined,false);
	const kept=await next.knowledge();
	expect(kept).toHaveLength(1);
	await next.removeKnowledge(kept[0]!);
	host.read=async path=>notes.get(path)!;
	const restored=await view(undefined,false);
	expect((await restored.knowledge()).map(item=>item.paths)).toEqual([files]);
});
