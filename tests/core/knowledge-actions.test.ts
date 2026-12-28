// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-actions.test.ts
 * @description 用户确认、纠正和重读期间的权限竞争场景
 * @module tests/core/knowledge-actions
 */
import { expect,it,vi } from 'vitest';
import { KnowledgeController } from '../../src/ui/knowledge/controller';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';
import type { MiningHost } from '../../src/core/knowledge-session';

import { requestSize } from '../../src/core/knowledge-evidence';

function fixture(questions?:string) {
	const engine=new KnowledgeEngine();
	const notes=new Map([['a.md','我把检查提前到排期前。'],['b.md','先核验证照，再定开业日期。']]);
	const saved=new Map<string,string>();
	const allow=new Set(notes.keys());
	const beforeWrite=vi.fn();
	const dependencies=new Map<string,string[]>();
	const host:MiningHost={
		identity:'local',dimensions:512,files:()=>Array.from(notes.keys()),
		allowed:p=>allow.has(p),stat:()=>({mtime:1,size:10}),read:async p=>notes.get(p)!,
		current:()=>true,busy:()=>false,worker:{prepare:async(...a)=>engine.prepare(...a),add:async r=>engine.add(r),discover:()=>engine.discover(),dispose:()=>{}},
	};
	const chat=vi.fn(async function*(){yield {text:'{"facts":[]}',finishReason:'stop' as const};});
	const insert=vi.fn();
	const actions=new KnowledgeController({
		host:()=>host,get questions(){return questions;},
		check:async()=>true,
		model:()=>({label:'Test',context:8000,client:{chat}}),
		open:async()=>{},save:async()=>{},insert,
		decisions:{
			readKnowledge:async()=>[],
			readMany:async keys=>new Map([...saved].filter(([k])=>keys.includes(k))),
			readRelations:async()=>new Map(),
			write:async (key,text,paths,active)=>{
				beforeWrite();
				if (!active()) throw new Error('任务过期');
				dependencies.set(key,paths);
				saved.set(key,text);
			},
			clear:async()=>{saved.clear();},
		},
	});
	return {actions,chat,notes,insert,allow,saved,beforeWrite,dependencies,changeQuestions:(next:string)=>{questions=next;}};
}
it('对照 - 用户纠正后再次查看 - 不自动发给模型，纠正仅绑定原始证据',async()=>{
	const {actions,chat,notes}=fixture();
	await actions.scan({},()=>{});
	const parts=await actions.compare(['a.md','b.md']);
	expect(parts.excerpts).toHaveLength(2);
	await actions.remember('只负责试行');
	expect((await actions.compare(['b.md','a.md'])).decision).toBe('只负责试行');
	expect(chat).not.toHaveBeenCalled();
	await actions.analyze();
	expect(chat).toHaveBeenCalledOnce();
	expect(JSON.stringify(chat.mock.calls)).not.toContain('只负责试行');
	notes.set('a.md','内容已修改。');
	await expect(actions.analyze()).rejects.toThrow();
	expect(chat).toHaveBeenCalledOnce();
});
it('使用 - 撤回任一来源 - 不写入草稿和模型',async()=>{
	const {actions,chat,allow,insert}=fixture();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	allow.delete('a.md');
	await expect(actions.insert!('text')).rejects.toThrow();
	await expect(actions.analyze()).rejects.toThrow();
	expect(chat).not.toHaveBeenCalled();
	expect(insert).not.toHaveBeenCalled();
});
it('取消 - 拒绝旧请求 - 不把过期的对照带入新任务',async()=>{
	const {actions,insert}=fixture();
	await actions.scan({},()=>{});
	const late=actions.compare(['a.md']);
	actions.cancel();
	await expect(late).rejects.toThrow();
	await expect(actions.insert!('foo')).rejects.toThrow();
	expect(insert).not.toHaveBeenCalled();
});

function withFacts() {
	const ctx=fixture();
	const quote='我参与试行，由同事提出方案。';
	ctx.notes.set('a.md',quote);
	const respond=(source=1)=>{
		ctx.chat.mockImplementation(async function*(){
			const facts=['试行','提出方案','试行'].map(action=>({source,quote,action,mode:'记录'}));
			yield {text:JSON.stringify({facts}),finishReason:'stop' as const};
		});
	};
	respond();
	return {...ctx,respond,quote};
}

it('逐条核对 - 相同原句中多个动作与重复返回 - 各自可纠正、拒绝和撤销',async()=>{
	const {actions,respond,saved,quote,chat}=withFacts();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	await actions.remember('整组备注');
	const facts=await actions.analyze();
	expect(facts).toHaveLength(2);
	await actions.reviewFact(facts[0]!,{kind:'corrected',text:'  我只负责执行  '});
	await actions.reviewFact(facts[1]!,{kind:'rejected'});
	expect(chat).toHaveBeenCalledOnce();
	expect(saved.size).toBe(3);
	expect(JSON.stringify([...saved])).not.toContain(quote);
	expect(JSON.stringify([...saved])).not.toContain('a.md');
	respond(2);
	expect((await actions.compare(['b.md','a.md'])).decision).toBe('整组备注');
	const next=await actions.analyze();
	expect(next.map(x=>x.review)).toEqual([{kind:'corrected',text:'我只负责执行'},{kind:'rejected'}]);
	expect(JSON.stringify(chat.mock.calls)).not.toContain('我只负责执行');
	await actions.reviewFact(next[0]!,null);
	expect((await actions.analyze()).map(x=>x.review)).toEqual([undefined,{kind:'rejected'}]);
	await actions.forget();
	expect((await actions.analyze()).every(x=>!x.review)).toBe(true);
});

it('逐条核对 - 同句换来源或原文其他位置有修改 - 旧确认不能套给新版本',async()=>{
	const {actions,notes,quote}=withFacts();
	notes.set('b.md',quote);
	await actions.scan({},()=>{});
	await actions.compare(['a.md']);
	const [one]=await actions.analyze();
	await actions.reviewFact(one!,{kind:'confirmed'});
	expect((await actions.analyze())[0]?.review).toEqual({kind:'confirmed'});
	await actions.compare(['b.md']);
	expect((await actions.analyze())[0]?.review).toBeUndefined();
	notes.set('a.md',quote+'\n'+'长'.repeat(700));
	await actions.scan({},()=>{});
	expect((await actions.compare(['a.md'])).excerpts[0]?.text).toBe(quote);
	expect((await actions.analyze())[0]?.review).toBeUndefined();
});

it('逐条核对 - 伪造、过期、空纠正、越界或撤权 - 不写入决定',async()=>{
	const {actions,saved,allow}=withFacts();
	await actions.scan({},()=>{});
	await actions.compare(['a.md']);
	const [old]=await actions.analyze();
	const [now]=await actions.analyze();
	await expect(actions.reviewFact(old!,{kind:'confirmed'})).rejects.toThrow();
	await expect(actions.reviewFact({...now!},{kind:'confirmed'})).rejects.toThrow();
	for (const text of ['  ','长'.repeat(1001)]) {
		await expect(actions.reviewFact(now!,{kind:'corrected',text})).rejects.toThrow();
	}
	allow.clear();
	await expect(actions.reviewFact(now!,{kind:'confirmed'})).rejects.toThrow();
	expect(saved.size).toBe(0);
});

it('纠正原句 - 缩小对照范围或对照笔记变化 - 隐藏可能引用其他来源的文字',async()=>{
	const {actions,notes,dependencies,allow}=withFacts();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	const [a,b]=await actions.analyze();
	await actions.reviewFact(a!,{kind:'corrected',text:notes.get('b.md')!});
	await actions.reviewFact(b!,{kind:'rejected'});
	await actions.compare(['a.md']);
	expect((await actions.analyze()).map(f=>f.review)).toEqual([undefined,{kind:'rejected'}]);
	expect([...dependencies.values()]).toEqual([['a.md','b.md'],['a.md']]);
	notes.set('b.md',notes.get('b.md')+'\n'+'长'.repeat(700));
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	expect((await actions.analyze())[0]?.review).toBeUndefined();
	allow.delete('b.md');
	await actions.scan({},()=>{});
	await actions.compare(['a.md']);
	expect((await actions.analyze())[0]?.review).toBeUndefined();
});

it('纠正原句 - 等待写入时排除其他对照来源且通知未到达 - 拒绝保存',async()=>{
	const {actions,allow,beforeWrite,saved}=withFacts();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	const [one]=await actions.analyze();
	beforeWrite.mockImplementationOnce(()=>allow.delete('b.md'));
	await expect(actions.reviewFact(one!,{kind:'corrected',text:'摘自另一篇的描述'})).rejects.toThrow();
	expect(saved.size).toBe(0);
});

it('纠正原句 - 同一动作在两组材料分别纠正 - 切换及撤销时互不覆盖',async()=>{
	const {actions,notes,allow}=withFacts();
	notes.set('c.md','另一份试行计划。');
	allow.add('c.md');
	await actions.scan({},()=>{});
	const select=async (other:string)=>{
		await actions.compare(['a.md',other]);
		return (await actions.analyze())[0]!;
	};
	const first={kind:'corrected',text:'第一组的角色'} as const;
	const second={kind:'corrected',text:'另一组的角色'} as const;
	await actions.reviewFact(await select('b.md'),first);
	const next=await select('c.md');
	expect(next.review).toBeUndefined();
	await actions.reviewFact(next,second);
	expect((await select('b.md')).review).toEqual(first);
	await actions.reviewFact(await select('c.md'),null);
	expect((await select('c.md')).review).toBeUndefined();
	expect((await select('b.md')).review).toEqual(first);
});

it('撤销 - 本组纠正与其他组的单项拒绝并存 - 立即返回仍有效的拒绝',async()=>{
	const {actions}=withFacts();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	await actions.reviewFact((await actions.analyze())[0]!,{kind:'corrected',text:'在本组中参与试行'});
	await actions.compare(['a.md']);
	await actions.reviewFact((await actions.analyze())[0]!,{kind:'rejected'});
	await actions.compare(['a.md','b.md']);
	const [one]=await actions.analyze();
	expect(one?.review?.kind).toBe('corrected');
	await expect(actions.reviewFact(one!,null)).resolves.toEqual({kind:'rejected'});
	await actions.reviewFact(one!,null);
	expect((await actions.analyze())[0]?.review).toBeUndefined();
});

it('官方问题纳入预览、实际指令和输入上限，旧授权不能随包复用',async()=>{
	const questions='分别找出两份材料中的决定。';
	const {actions,chat,changeQuestions}=fixture(questions);
	await actions.scan({},()=>{});
	const comparison=await actions.compare(['a.md','b.md']);
	expect(comparison.questions).toBe(questions);
	expect(comparison.estimated).toBe(requestSize(comparison.excerpts)+new TextEncoder().encode('\n'+questions).length);
	await actions.analyze();
	const req=(chat.mock.calls as unknown as [{messages:{content:string}[]} ][])[0]![0];
	expect(req.messages[0]!.content).toContain(questions);
	expect(JSON.stringify(req.messages)).not.toContain('a.md');
	changeQuestions('新的技能问题');
	await expect(actions.analyze()).rejects.toThrow();
	expect(chat).toHaveBeenCalledTimes(1);
});

it('对照问题也可能超量，拒绝整组，仍能逐条阅读',async()=>{
	const {actions,chat}=fixture('核验'.repeat(800));
	await actions.scan({},()=>{});
	const comparison=await actions.compare(['a.md']);
	expect(comparison.estimated).toBeGreaterThan(4000);
	await expect(actions.analyze()).rejects.toThrow();
	expect(chat).not.toHaveBeenCalled();
});

it('回填到草稿时每份引用都带着完整来源版本',async()=>{
	const {actions,insert}=fixture();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	await actions.insert!('分享结论');
	expect(insert).toHaveBeenCalledWith('分享结论',[
		{path:'a.md',version:expect.stringMatching(/^[a-f0-9]{64}$/)},
		{path:'b.md',version:expect.stringMatching(/^[a-f0-9]{64}$/)},
	]);
});

it('面板预算检查在派发前执行，发后无用量不能因失败再次花费',async()=>{
	const {actions,chat}=fixture('核对条件');
	await actions.scan({},()=>{});
	const comparison=await actions.compare(['a.md','b.md']);
	await expect(actions.analyze({cap:'1'})).rejects.toThrow();
	expect(chat).not.toHaveBeenCalled();
	const limits={cap:((comparison.estimated+1200)/1000+0.01).toFixed(6),inputPrice:'1000',outputPrice:'1000'};
	chat.mockRejectedValueOnce(new Error('超时'));
	await expect(actions.analyze(limits)).rejects.toThrow();
	expect(actions.previewBudget(limits)?.unknown).toBe(1);
	await expect(actions.analyze(limits)).rejects.toThrow();
	expect(chat).toHaveBeenCalledOnce();
});
