// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-task.test.ts
 * @description 用完整索引读口跑通向量、匿名分组预览和跨组复核
 * @module tests/core/knowledge-task
 */
import { expect,it,vi } from 'vitest';
import { KnowledgeTask } from '../../src/core/knowledge-task';
import type { MiningHost } from '../../src/core/knowledge-session';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';
import { selectReviewLinks } from '../../src/core/knowledge-selection';
import type { LLMClient } from '../../src/ports/llm';
import { sha256 } from '../../src/utils/hash';

async function fixture(body=(i:number)=>'第'+i+'次核验记录。'+'后续工作另行确认。'.repeat(64),questions='核对原句，不合并转述。') {
	const engine=new KnowledgeEngine();
	const paths=Array.from({length:24},(_,i)=>'private/'+i+'.md');
	const texts=new Map(paths.map((path,i)=>[path,body(i)]));
	const records=await Promise.all(paths.map(async path=>({path,inputHash:await sha256(texts.get(path)!),revision:1,chunkCount:1})));
	const read=vi.fn(async (path:string)=>texts.get(path)!);
	const worker={
		prepare:async (...args:Parameters<KnowledgeEngine['prepare']>)=>engine.prepare(...args),
		add:async (rows:Parameters<KnowledgeEngine['add']>[0])=>engine.add(rows),
		discover:()=>engine.discover(),dispose:vi.fn(),
	};
	const host:MiningHost={
		identity:'local',dimensions:2,files:()=>paths,read,allowed:()=>true,stat:()=>({mtime:1,size:600}),
		current:()=>true,busy:()=>false,worker,
		client:{listAnalyzable:async()=>records,openAnalysis:async()=>'c',closeAnalysis:async()=>{},
			pageAnalysis:async()=>({done:true,rows:paths.map((path,i)=>({path,headingPath:['核验'],chunkIndex:0,
				startOffset:0,vector:new Float32Array([1,i%6])}))})},
	};
	const chat=vi.fn<LLMClient['chat']>(async function* (req){
		const lines=JSON.parse(String(req.messages[1]!.content)) as string[];
		const facts=lines.map((line,i)=>({id:'e'+i,source:i+1,quote:line.split('。')[0]+'。',action:'核验',mode:'记录'}));
		yield {text:JSON.stringify({facts,relations:[],unknowns:[]}),finishReason:'stop'};
	});
	const model={label:'test',route:'route',context:8000,client:{chat}};
	const current=vi.fn(async()=>true);
	const task=new KnowledgeTask(host,questions,current,()=>model);
	return {task,chat,read,model,host,current,texts};
}

it('知识任务 - 长中文笔记 - 先本地有限取材，明确授权后再跨组复核',async()=>{
	const {task,chat,read}=await fixture();
	const plan=await task.prepare({});
	expect(plan.overview.files.length).toBe(24);
	expect(plan.groups).toHaveLength(4);
	expect(read.mock.calls.length).toBeLessThanOrEqual(16);
	expect(chat).not.toHaveBeenCalled();
	const out=await task.analyze([0,2],{});
	expect(chat).toHaveBeenCalledTimes(3);
	expect(out.batches.map(b=>b.stage)).toEqual(['extract','extract','synthesis']);
	expect(JSON.stringify(chat.mock.calls)).not.toContain('private/');
	expect(JSON.stringify(chat.mock.calls)).not.toContain(plan.groups[1]![0]!.text.split('。')[0]+'。');
	await expect(task.analyze([0],{})).rejects.toThrow();
});

it.each(['route','scope','aborted','source','selection'])('知识任务 - 预览变化 %s - 不发给模型',async kind=>{
	const {task,chat,model,current,texts}=await fixture();
	const preview=await task.prepare({});
	if (kind==='route') model.route='elsewhere';
	if (kind==='scope') current.mockResolvedValue(false);
	if (kind==='aborted') task.cancel();
	if (kind==='source') texts.set(preview.groups[0]![0]!.path,'变更。');
	await expect(task.analyze(kind==='selection'?[0,0]:[0],{})).rejects.toThrow();
	expect(chat).not.toHaveBeenCalled();
});

it('知识任务 - 零预算 - 不发送材料',async()=>{
	const {task,chat}=await fixture();
	await task.prepare({});
	const result=await task.analyze([0,1],{inputPrice:'1',outputPrice:'1',cap:'0'});
	expect(result.stopped).toBe('budget');
	expect(chat).not.toHaveBeenCalled();
});

it('知识任务 - 授权后修改费率对象 - 点击时的预算仍有约束',async()=>{
	const {task,chat}=await fixture();
	await task.prepare({});
	const limits={inputPrice:'0',outputPrice:'1',cap:'0.0012'};
	const pending=task.analyze([0,1],limits);
	limits.cap='';
	expect((await pending).stopped).toBe('budget');
	expect(chat).toHaveBeenCalledTimes(1);
});
it('知识任务 - 第二组已发生等长变化但时间戳未更新 - 首轮后阻止再次外发',async()=>{
	const {task,chat,texts}=await fixture();
	const preview=await task.prepare({});
	const path=preview.groups[1]![0]!.path;
	chat.mockImplementationOnce(async function*(){
		texts.set(path,texts.get(path)!.replace('核验','撤销'));
		yield {text:'{"facts":[],"relations":[],"unknowns":[]}',finishReason:'stop'};
	});
	await expect(task.analyze([0,1],{})).rejects.toThrow();
	expect(chat).toHaveBeenCalledOnce();
});

it('知识任务 - 上限估算包含最后一轮复核且不占用额度',async()=>{
	const {task,chat}=await fixture();
	await task.prepare({});
	const rates={inputPrice:'1',outputPrice:'2',cap:'0.001'};
	const costs=[0,1].map(index=>task.quote(index,rates)?.cost);
	expect(task.estimate([0],rates)).toBe(costs[0]);
	expect(Number(task.estimate([0,1],rates))).toBeCloseTo(Number(costs[0])+Number(costs[1])+0.0064,6);
	expect(task.estimate([0,1],{})).toBeUndefined();
	expect(task.quote(0,rates)).toMatchObject({requests:0,allowed:false,remaining:'0.001'});
	expect(chat).not.toHaveBeenCalled();
});

it('知识任务 - 调换分组顺序后只发送对应统计，派发与预留使用同一份输入',async()=>{
	const {task,chat,host}=await fixture();
	const cutoff=Date.UTC(2025,3,20);
	host.stat=()=>({mtime:cutoff-10,size:600});
	const plan=await task.prepare({until:cutoff});
	expect(plan.signals).toHaveLength(4);
	expect(Object.isFrozen(plan.signals)).toBe(true);
	const stats=plan.signals![2]!;
	expect(stats.population).toBe(24);
	expect(stats.sources.every(s=>s.recent===s.coverage && s.previous===0)).toBe(true);
	const rates={inputPrice:'1',outputPrice:'1'};
	const cost=Number(task.quote(2,rates)?.cost);
	expect(cost).toBeGreaterThan(Number(task.quote(2,rates,false)?.cost));
	expect(Number(task.estimate([2,0],rates))).toBeGreaterThan(Number(task.estimate([2,0],rates,false)));
	const result=await task.analyze([2,0],rates);
	expect(result.batches.map(batch=>batch.signal)).toEqual([stats,plan.signals![0],undefined]);
	const request=chat.mock.calls[0]![0];
	const {messages}=request;
	const size=new TextEncoder().encode(messages.map(m=>m.content).join('')).byteLength+128;
	expect(size).toBeLessThanOrEqual(4000);
	expect(cost).toBe((size+1200)/1_000_000);
	expect(JSON.parse(String(messages[1]!.content))).toEqual(plan.groups[2]!.map(p=>p.text));
	expect(chat.mock.calls.every(([req])=>String(req.messages[0]!.content).includes('向量线索'))).toBe(true);
	const body=JSON.stringify(chat.mock.calls);
	expect(body).not.toMatch(/private\/|headingPath|vector|chunkIndex|mtime|inputHash/);
	expect(body).not.toContain(String(cutoff-10));
});

it('知识任务 - 关闭向量统计 - 组内和复核轮都只发送原有材料',async()=>{
	const {task,chat}=await fixture();
	const plan=await task.prepare({});
	expect(plan.signals?.length).toBeGreaterThan(0);
	const result=await task.analyze([1,3],{},undefined,false);
	expect(chat).toHaveBeenCalledTimes(3);
	expect(JSON.stringify(chat.mock.calls)).not.toContain('向量线索');
	expect(result.batches.every(batch=>!batch.signal)).toBe(true);
});

it('知识任务 - 未选材料在预览后更改 - 不发送过期的聚合统计',async()=>{
	const {task,host,chat}=await fixture();
	const plan=await task.prepare({});
	const paths=new Set(plan.groups.flat().map(part=>part.path));
	const other=host.files().find(path=>!paths.has(path))!;
	host.stat=path=>({mtime:path===other ? 2 : 1,size:600});
	await expect(task.analyze([0],{})).rejects.toThrow();
	expect(chat).not.toHaveBeenCalled();
});

it('知识任务 - 首个候选过大 - 原文与统计一起跳过，后续组保持对齐',async()=>{
	const {task,host}=await fixture();
	const baseline=await fixture();
	const first=await baseline.task.prepare({});
	const path=first.groups[0]![0]!.path;
	host.stat=p=>({mtime:1,size:p===path ? 10_000_000 : 600});
	const plan=await task.prepare({});
	expect(selectReviewLinks(plan.overview,8)[0]!.a).toBe(path);
	expect(plan.groups[0]).toEqual(first.groups[1]);
	expect(plan.signals?.[0]).toEqual(first.signals?.[1]);
	expect(plan.signals?.[0]).not.toEqual(first.signals?.[0]);
});

it.each([['A',true],['甲',false]] as const)('知识任务 - 320 个 %s 的完整长句 - 按实际字节判断是否能附带统计',async(character,allowed)=>{
	// 旧手选实验的提示预算与当前商店 Skill 独立。
	const questions='核对原句。'.repeat(34);
	const {task,chat}=await fixture(i=>character.repeat(320)+i+'次核验。',questions);
	const plan=await task.prepare({});
	expect(plan.groups).toHaveLength(4);
	expect(plan.signals).toHaveLength(4);
	expect(plan.groups.flat().every(p=>p.text.length>320 && p.text.endsWith('核验。'))).toBe(true);
	expect(task.quote(0,{},true)?.allowed).toBe(allowed);
	expect(task.quote(0,{},false)?.allowed).toBe(true);
	expect(chat).not.toHaveBeenCalled();
	await task.analyze([0],{},undefined,allowed);
	expect(chat).toHaveBeenCalledOnce();
	// 分析方法本身也会提到「向量线索」，检查实际附带的统计行和配对数据。
	const prompt=String(chat.mock.calls[0]![0].messages[0]!.content);
	expect(prompt.includes('向量线索（聚类24篇）。按来源[')).toBe(allowed);
	expect(prompt.includes('原配对[来源,来源,代表块余弦相似度,跨簇重叠篇数]')).toBe(allowed);
});

it.each([26,60])('知识任务 - 标题后有 %i 句正文 - 初选和收缩后均保留正文和行号',async n=>{
	// 旧手选实验的提示预算与当前商店 Skill 独立。
	const questions='核对原句。'.repeat(34);
	const {task,texts}=await fixture(i=>'# 复盘'+i+'\n\n第'+i+'次核验。'+'此次核验资料后通过审批。'.repeat(n),questions);
	const plan=await task.prepare({});
	expect(plan.groups).toHaveLength(4);
	for (const part of plan.groups.flat()) {
		expect(part.text).toMatch(/^第\d+次核验。/);
		expect(part.line).toBe(2);
		expect(texts.get(part.path)!.startsWith(part.text,part.offset)).toBe(true);
	}
});

it('知识任务 - 仅有标题和分隔行 - 不以结构行代替发现依据',async()=>{
	const {task,chat}=await fixture(i=>'# 复盘'+i+'\n\n---\n## 记录\n');
	expect((await task.prepare({})).groups).toHaveLength(0);
	expect(chat).not.toHaveBeenCalled();
});

async function followup(withSignals=true,limits={}) {
	const data=await fixture();
	const {host,chat,task}=data;
	const trace=vi.fn<NonNullable<MiningHost['worker']['trace']>>();
	host.worker.trace=trace;
	const plan=await task.prepare({});
	const remaining=plan.overview.files.map(f=>f.path).filter(path=>!plan.groups.flat().some(p=>p.path===path));
	trace.mockResolvedValue([
		{path:plan.groups[1]![1]!.path,offset:0,similarity:.99},
		{path:remaining[0]!,offset:0,similarity:.8},
		{path:remaining[1]!,offset:0,similarity:.7,via:remaining[0]!},
		{path:remaining[2]!,offset:0,similarity:.6},
	]);
	chat.mockImplementation(async function* (req) {
		const body=JSON.parse(String(req.messages[1]!.content)) as string[]|{passages:string[]};
		const lines=Array.isArray(body)?body:body.passages;
		const facts=lines.map((line,i)=>({id:'e'+i,source:i+1,quote:line.split('。')[0]+'。',action:'核验',mode:'记录'}));
		const probe={factId:'e1',kind:'boundary',question:'哪些情况下核验没有作用？'};
		yield {text:JSON.stringify({facts,relations:[],unknowns:[],probe}),finishReason:'stop'};
	});
	const first=await task.analyze([0],limits,undefined,withSignals);
	return {...data,first,plan,trace,remaining};
}

it('追查 - 仅回查已核实的引文，预览不外发，按新增授权重新编号且只能发送一次',async()=>{
	const {task,chat,plan,trace,remaining,host,first}=await followup();
	expect(trace).not.toHaveBeenCalled();
	expect(host.worker.dispose).not.toHaveBeenCalled();
	const next=await task.prepareProbe();
	expect(next?.anchor.path).toBe(plan.groups[0]![1]!.path);
	expect(next?.anchor.text).toBe(first.batches[0]!.analysis.facts[1]!.quote);
	expect(trace).toHaveBeenCalledWith({path:next!.anchor.path,offset:0,kind:'boundary',exclude:plan.groups.flat().map(p=>p.path)});
	expect(next?.candidates.map(p=>p.path)).toEqual(remaining.slice(0,3));
	expect(Object.isFrozen(next?.candidates[0])).toBe(true);
	expect(chat).toHaveBeenCalledOnce();
	expect(host.worker.dispose).toHaveBeenCalledOnce();
	expect(task.probeQuote([1,0],true)?.allowed).toBe(true);
	const result=await task.probe([1,0],true);
	expect(result.batches.map(b=>b.stage)).toEqual(['extract','probe']);
	expect(result.sentNotes).toBe(4);
	const last=chat.mock.calls[1]![0];
	const payload=JSON.parse(String(last.messages[1]!.content));
	expect(payload.passages).toEqual([next!.anchor.text,next!.candidates[1]!.text,next!.candidates[0]!.text]);
	expect(payload.links).toEqual([{from:1,to:3,similarity:.8},{from:3,to:2,similarity:.7}]);
	expect(JSON.stringify(last)).not.toContain('private/');
	await expect(task.probe([0],true)).rejects.toThrow();
	expect(chat).toHaveBeenCalledTimes(2);
});

it.each(['source','anchor','model','cancel','index','double'])('追查 - %s 失效时不追加请求',async kind=>{
	const {task,chat,texts,model}=await followup();
	const next=(await task.prepareProbe())!;
	if (kind==='source') texts.set(next.candidates[0]!.path,'另一个版本。');
	if (kind==='anchor') texts.set(next.anchor.path,'另一个版本。');
	if (kind==='model') model.route='another';
	if (kind==='cancel') task.cancel();
	await expect(task.probe(kind==='index'?[9]:kind==='double'?[0,0]:[0],true)).rejects.toThrow();
	expect(chat).toHaveBeenCalledOnce();
});

it('追查 - 不得恢复首轮已撤掉的统计或发送未选转接正文',async()=>{
	const {task,chat}=await followup(false);
	const next=(await task.prepareProbe())!;
	expect(next.withSignals).toBe(false);
	await task.probe([1],true);
	const payload=JSON.parse(String(chat.mock.calls[1]![0].messages[1]!.content));
	expect(payload.passages).toEqual([next.anchor.text,next.candidates[1]!.text]);
	expect(payload.links).toBeUndefined();
});

it('追查 - 继承首次预算，没余额时保留首轮且不计新增来源',async()=>{
	const limits={inputPrice:'0',outputPrice:'1',cap:'0.0012'};
	const {task,chat,first}=await followup(true,limits);
	limits.cap='';
	await task.prepareProbe();
	expect(task.probeQuote([0],false)?.allowed).toBe(false);
	expect(await task.probe([0],false)).toEqual({...first,stopped:'budget'});
	expect(chat).toHaveBeenCalledOnce();
});

it.each([false,true])('追查 - 线程故障时仅在授权仍有效时保留已付费首轮（撤权 %s）',async revoked=>{
	const {task,trace,chat,current,host,first}=await followup();
	trace.mockImplementationOnce(async()=>{
		if (revoked) current.mockResolvedValue(false);
		throw new Error('分析线程失去响应');
	});
	if (revoked) await expect(task.prepareProbe()).rejects.toThrow();
	else await expect(task.prepareProbe()).resolves.toBeUndefined();
	expect(first.batches).toHaveLength(1);
	expect(host.worker.dispose).toHaveBeenCalledOnce();
	expect(chat).toHaveBeenCalledOnce();
});

it('追查 - 首轮预览空闲十分钟后释放线程，原预览仍然可以核对',async()=>{
	const {task,host,chat}=await fixture();
	host.worker.trace=vi.fn(async()=>[]);
	vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
	try {
		await task.prepare({});
		vi.advanceTimersByTime(600_000);
		expect(host.worker.dispose).toHaveBeenCalledOnce();
		expect((await task.analyze([0],{})).batches).toHaveLength(1);
		expect(await task.prepareProbe()).toBeUndefined();
		expect(chat).toHaveBeenCalledOnce();
	} finally {vi.useRealTimers();}
});

it('追查 - 候选临时读不到时跳过，未选转接点不补发',async()=>{
	const {task,chat,read,texts,remaining}=await followup();
	read.mockImplementation(async path=>{
		if (path===remaining[0]) throw new Error('读文件失败');
		return texts.get(path)!;
	});
	expect((await task.prepareProbe())?.candidates.map(p=>p.path)).toEqual([remaining[2]]);
	expect(chat).toHaveBeenCalledOnce();
});

it.each(['before','after','revoked'])('追查 - 新来源临时读取失败 %s，首轮有效时保留并计入实际派发',async timing=>{
	const {task,chat,read,texts,current,first}=await followup();
	const next=(await task.prepareProbe())!;
	let times=0;
	read.mockImplementation(async path=>{
		if (path===next.candidates[0]!.path && ++times===(timing==='after'?2:1)) {
			if (timing==='revoked') current.mockResolvedValue(false);
			throw new Error('读文件失败');
		}
		return texts.get(path)!;
	});
	if (timing==='revoked') await expect(task.probe([0],true)).rejects.toThrow();
	else expect(await task.probe([0],true)).toEqual({...first,stopped:'invalid',sentNotes:timing==='after'?3:2});
	expect(chat).toHaveBeenCalledTimes(timing==='after'?2:1);
});

it('追查 - 准备预览只复读一次首轮全文，发送前后各核对一次',async()=>{
	const {task,read,plan,host}=await followup();
	const list=vi.spyOn(host.client!,'listAnalyzable');
	read.mockClear();
	await task.prepareProbe();
	const first=plan.groups[0]![0]!.path;
	const reads=()=>read.mock.calls.filter(([path])=>path===first).length;
	expect(reads()).toBe(1);
	list.mockClear();
	await task.probe([0],false);
	expect(reads()).toBe(3);
	expect(list).toHaveBeenCalledTimes(2);
});
