// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-relations.test.ts
 * @description 用独立临时目录核对本地关系版本、依赖失效和撤权后的行为
 * @module tests/core/knowledge-relations
 */
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeDecisions } from '../../src/adapters/knowledge-storage';
import { KnowledgeController } from '../../src/ui/knowledge/controller';
import { sha256 } from '../../src/utils/hash';
import type { MiningHost } from '../../src/core/knowledge-session';

const first='上线复盘.md', second='门店筹备.md', third='入驻.md';
const a='我先核验回滚预案，再确定上线日期。';
const b='运营团队先核验营业执照，再确定开业日期。';
const c='先确定入驻日期，再核验资质。';
const other='另有同事负责试行。';
const roots:string[]=[];
afterEach(async()=>{
	for (const dir of roots.splice(0)) await rm(dir,{recursive:true,force:true});
});

async function fixture() {
	const root=await mkdtemp(join(tmpdir(),'ratel-practice-'));
	roots.push(root);
	const notes=new Map([[first,a+other],[second,b],[third,c]]);
	const allow=new Set(notes.keys());
	const host:MiningHost={
		identity:'manual',dimensions:512,files:()=>[...notes.keys()],
		read:async path=>notes.get(path)!,allowed:path=>allow.has(path),current:()=>true,
		stat:path=>({mtime:1,size:notes.get(path)?.length??0}),busy:()=>false,
		worker:{prepare:vi.fn(),add:vi.fn(),discover:vi.fn(),dispose:vi.fn()},
	};
	const chat=vi.fn(async function*(){
		const facts=[{source:1,quote:a,action:'核验',mode:'记录'},{source:1,quote:other,action:'试行',mode:'记录'}];
		yield {text:JSON.stringify({facts}),finishReason:'stop' as const};
	});
	const make=()=>new KnowledgeController({
		host:()=>host,check:async()=>true,decisions:new KnowledgeDecisions(root),
		model:()=>({label:'test',context:8000,client:{chat}}),save:vi.fn(),open:vi.fn(),
	});
	const view=async (paths=[first,second])=>{
		const controller=make();
		await controller.scan({},()=>{});
		await controller.compare(paths);
		return controller;
	};
	return {root,notes,allow,chat,view};
}

it('做法关系 - 本地对照和调换原文顺序 - 保留确认且不把原句及路径写到决定文件',async()=>{
	const {view,root,chat}=await fixture();
	const ctrl=await view();
	const [link]=ctrl.relations();
	expect(link?.kind).toBe('practice');
	expect(new Set([link!.left.quote,link!.right.quote])).toEqual(new Set([a,b]));
	await ctrl.reviewRelation(link!,{kind:'confirmed'});
	const reopened=await view([second,first]);
	expect(reopened.relations()[0]?.review?.kind).toBe('confirmed');
	expect((await view([first,third])).relations()[0]?.kind).toBe('contrast');
	expect(chat).not.toHaveBeenCalled();
	const raw=await readFile(join(root,'knowledge-decisions.json'),'utf8');
	for (const text of [a,b,first,second,'回滚预案','营业执照']) expect(raw).not.toContain(text);
});

it('做法关系 - 改动文件其他段落后再对照 - 不沿用旧版本纠正且不覆盖原有版本',async()=>{
	const {view,notes}=await fixture();
	const ctrl=await view();
	const edit={kind:'corrected',text:'上线前还要核对审批记录'} as const;
	await ctrl.reviewRelation(ctrl.relations()[0]!,edit);
	await ctrl.remember(edit.text);
	notes.set(second,b+'\n'+'新'.repeat(700));
	const changed=await view();
	expect((await changed.compare([first,second])).decision).toBe('');
	expect(changed.relations()[0]?.stale).toBe(true);
	expect(JSON.stringify(changed.relations())).not.toContain(edit.text);
	await changed.reviewRelation(changed.relations()[0]!,{kind:'rejected'});
	expect((await view()).relations()[0]?.review?.kind).toBe('rejected');
	notes.set(second,b);
	const original=await view();
	expect(original.relations()[0]?.review).toEqual(edit);
	expect((await original.compare([second,first])).decision).toBe(edit.text);
});

it('兼容整组判断 - 旧记录没有全文版本 - 仅供单独核对，保存新版本不覆盖旧文字',async()=>{
	const {view,root}=await fixture();
	const ctrl=await view();
	const {excerpts}=await ctrl.compare([first,second]);
	const key=await sha256(JSON.stringify(excerpts.map(p=>[p.path,p.offset,p.text]).sort()));
	const store=new KnowledgeDecisions(root);
	await store.write(key,'旧判断',[first,second]);
	expect(await ctrl.compare([second,first])).toMatchObject({decision:'',legacyDecision:'旧判断'});
	await ctrl.remember('重新核实');
	expect((await ctrl.compare([first,second])).decision).toBe('重新核实');
	expect(await store.read(key)).toBe('旧判断');
});

it('做法关系 - 更正依据或其他段落 - 只撤回依赖该句的判断且重开仍需复核',async()=>{
	const {view,chat}=await fixture();
	const ctrl=await view();
	await ctrl.reviewRelation(ctrl.relations()[0]!,{kind:'confirmed'});
	const [support,extra]=await ctrl.analyze();
	await ctrl.reviewFact(extra!,{kind:'rejected'});
	expect(ctrl.relations()[0]?.review?.kind).toBe('confirmed');
	await ctrl.reviewFact(support!,{kind:'corrected',text:'由同事核验'});
	expect(ctrl.relations()[0]?.stale).toBe(true);
	expect(ctrl.relations()[0]?.review).toBeUndefined();
	const reopened=await view();
	expect(reopened.relations()[0]?.stale).toBe(true);
	await reopened.reviewRelation(reopened.relations()[0]!,{kind:'rejected'});
	const one=await view([first]);
	await one.reviewFact((await one.analyze())[0]!,{kind:'rejected'});
	expect((await view()).relations()[0]?.review?.kind).toBe('rejected');
	expect(chat).toHaveBeenCalledTimes(2);
});

it('做法关系 - 三篇并排时纠正两篇的联系 - 不得把第三篇内容带入另一组，撤权后清理',async()=>{
	const {view,allow,root}=await fixture();
	const ctrl=await view([first,second,third]);
	const pair=ctrl.relations().find(r=>r.kind==='practice')!;
	await ctrl.reviewRelation(pair,{kind:'corrected',text:'含第三篇的文字'});
	expect((await view()).relations()[0]?.review).toBeUndefined();
	const reopened=await view([third,second,first]);
	const restored=reopened.relations().find(r=>r.kind==='practice')!;
	expect(restored.review?.kind).toBe('corrected');
	allow.delete(third);
	await expect(reopened.reviewRelation(restored,null)).rejects.toThrow();
	await new KnowledgeDecisions(root).prune([...allow]);
	expect(await readFile(join(root,'knowledge-decisions.json'),'utf8')).not.toContain('第三篇');
});

it('做法关系 - 撤销与过期对象 - 不污染另一次对照，拒绝伪造和重复对象',async()=>{
	const {view}=await fixture();
	const ctrl=await view();
	const [link]=ctrl.relations();
	await expect(ctrl.reviewRelation({...link!},{kind:'confirmed'})).rejects.toThrow();
	await ctrl.reviewRelation(link!,{kind:'rejected'});
	await expect(ctrl.reviewRelation(link!,null)).rejects.toThrow();
	await ctrl.reviewRelation(ctrl.relations()[0]!,null);
	expect((await view()).relations()[0]?.review).toBeUndefined();
	await ctrl.compare([second,third]);
	await expect(ctrl.reviewRelation(link!,{kind:'confirmed'})).rejects.toThrow();
	ctrl.invalidate();
	expect(ctrl.relations()).toEqual([]);
});

it('抽样 - 匹配句在两篇对照的显示预算之外 - 不推荐点开后看不到依据的联系',async()=>{
	const {view,notes}=await fixture();
	notes.set(first,'说明'.repeat(235)+'\n'+a);
	const ctrl=await view();
	expect(ctrl.relations()).toEqual([]);
	const {links}=await ctrl.sample();
	expect(links.some(link=>link.a===first || link.b===first)).toBe(false);
});

it('查看关系 - 权限已收窄但文件通知还未到达 - 隐藏已有原句与纠正',async()=>{
	const {view,allow}=await fixture();
	const ctrl=await view();
	await ctrl.reviewRelation(ctrl.relations()[0]!,{kind:'corrected',text:'限本组的判断'});
	allow.delete(second);
	expect(ctrl.relations()).toEqual([]);
});
