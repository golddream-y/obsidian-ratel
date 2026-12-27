/**
 * @file tests/ui/knowledge-graph.test.ts
 * @description 在隔离文档挂载关系图，检验手工核对、回查与撤销
 * @module tests/ui/knowledge-graph
 */
import { createRequire } from 'node:module';
import { runInContext, type Context } from 'node:vm';
import { build } from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { expect, it, vi } from 'vitest';
import type { KnowledgeItem } from '../../src/core/knowledge-discoveries';

async function fixture() {
	const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
		JSDOM:new (html:string, options:{runScripts:string})=>{window:Window;getInternalVMContext():Context};
	};
	const result = await build({
		stdin: {resolveDir:process.cwd(),contents:"export { default as Panel } from './src/ui/knowledge/KnowledgePanel.svelte'; export { mount, tick } from 'svelte'; export { setLang } from './src/i18n';"},
		plugins:[esbuildSvelte({compilerOptions:{css:'injected'}})],
		conditions:['browser','default'],write:false,bundle:true,format:'iife',globalName:'graphTest',
	});
	const dom = new JSDOM('<!doctype html><html><body></body></html>',{runScripts:'outside-only'});
	const ui=runInContext(result.outputFiles[0]!.text+'\ngraphTest',dom.getInternalVMContext()) as {
		mount:(component:unknown,options:{target:HTMLElement;props:object})=>void;
		Panel:unknown; tick:()=>Promise<void>; setLang:(lang:'zh'|'en')=>void;
	};
	const {document}=dom.window;
	const item:KnowledgeItem={kind:'analogy',claim:'两次项目安排',corrected:true,difference:'',paths:['甲.md','乙.md'],offsets:[0,0],
		nodes:[{action:'核验',side:'support',source:1},{action:'排期',side:'support',source:2}]};
	const inspect=vi.fn(async (retained: KnowledgeItem) => ({
		retained,decision:'',model:'',estimated:0,
		excerpts:item.paths.map(path=>({path,text:'原文片段',line:0,offset:0})),
	}));
	let invalidate=()=>{};
	const actions={
		onInvalidated(fn:()=>void) { invalidate=fn; return ()=>{}; },
		scan:async()=>({limited:true,total:2,files:item.paths.map(path=>({path,offsets:[0]})),topics:[],links:[]}),
		knowledge:async()=>[item],inspect,relations:()=>[],
	};
	ui.mount(ui.Panel,{target:document.body,props:{actions}});
	const click=async(label:string)=>{
		const button=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===label);
		expect(button,label).toBeDefined();
		button!.click();
		await ui.tick();
		await ui.tick();
	};
	const set=async(name:string,value:string)=>{
		const field=document.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
		field.value=value;
		field.dispatchEvent(new document.defaultView!.Event(field.tagName==='INPUT'?'input':'change',{bubbles:true}));
		await ui.tick();
	};
	await click('开始梳理');
	await click('知识模型');
	return {document, ui, click, set, inspect, item, invalidate};
}

it('关系图 - 逐项核对、反例和撤销 - 只有实施后才显示覆盖，回查传回原对象', async () => {
	const {document, ui, click, set, inspect, item} = await fixture();
	expect(document.body.textContent).toContain('暂无已核对实践');
	expect(document.body.textContent).not.toContain('%');
	expect(document.body.textContent).toMatch(/核验.*类比.*排期/s);
	expect(document.body.textContent).not.toContain('先于');
	await click('类比');
	expect(inspect.mock.calls[0]![0]).toBe(item);
	inspect.mockClear();
	await click('← 返回梳理结果');
	await click('核对实践');
	await set('relation','before');
	await set('phase','proposed');
	await click('确认记录');
	expect(document.body.textContent).toContain('提议');
	expect(document.body.textContent).not.toContain('1/1');
	await click('修改记录');
	await set('phase','done');
	await set('event','项目甲');
	await set('vote','against');
	await click('确认记录');
	expect(document.body.textContent).toContain('1/1');
	expect(document.querySelector('.line')?.classList.contains('dashed')).toBe(true);
	expect(document.body.textContent).toContain('支持 0');
	expect(document.body.textContent).toContain('反例 1');
	await click('先于');
	expect(document.body.textContent).toContain('未提及 0');
	await click('核对出处');
	expect(inspect.mock.calls[0]![0]).toBe(item);
	expect(document.body.textContent).toContain('原文片段');
	await click('← 返回梳理结果');
	await click('核对实践');
	expect(document.querySelector<HTMLOptionElement>('datalist option')?.value).toBe('项目甲');
	await set('phase','done');
	await set('event','项目甲');
	await set('relation','before');
	await set('vote','support');
	await click('确认记录');
	await click('先于');
	expect(document.body.textContent).toContain('冲突 1');
	expect(document.body.textContent).not.toContain('2/2');
	await click('撤销记录');
	expect(document.body.textContent).toContain('支持 1');
	await click('撤销记录');
	expect(document.body.textContent).not.toContain('项目甲');
	expect(document.body.textContent).not.toContain('1/1');
	ui.setLang('en');
	await ui.tick();
	expect(document.body.textContent).toContain('No verified practices yet');
});

it('关系图 - 来源失效后重新进入同一材料 - 不再显示临时核对或旧统计', async () => {
	const {document, ui, click, set, invalidate} = await fixture();
	await click('核对实践');
	await set('phase','done');
	await set('event','项目甲');
	await click('确认记录');
	expect(document.body.textContent).toContain('1/1');
	invalidate();
	await ui.tick();
	expect(document.body.textContent).not.toContain('项目甲');
	await click('开始梳理');
	await click('知识模型');
	expect(document.body.textContent).toContain('暂无已核对实践');
	expect(document.body.textContent).not.toContain('项目甲');
});
