/**
 * @file tests/ui/knowledge-panel.test.ts
 * @description 在隔离文档中挂载真实梳理面板，检验权限、取消与写回边界
 * @module tests/ui/knowledge-panel
 */
import { createRequire } from 'node:module';
import { runInContext, type Context } from 'node:vm';
import { build } from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { beforeAll, expect, it, vi } from 'vitest';
import type { KnowledgeActions } from '../../src/ui/knowledge/actions';
import type { Overview } from '../../src/core/knowledge-session';

// 测试使用项目现有 jsdom，不依赖全局窗口或外部插件。
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
	JSDOM:new (html:string, options: {runScripts:string})=>{window:Window;getInternalVMContext():Context};
};

let bundle: string;
beforeAll(async () => {
	const result = await build({
		stdin: {
			resolveDir:process.cwd(),
			contents:"import Panel from './src/ui/knowledge/KnowledgePanel.svelte'; import { mount, tick } from 'svelte'; export { Panel, mount, tick };",
		},
		plugins:[esbuildSvelte({compilerOptions:{css:'injected'}})],
		conditions:['browser','default'],write:false,bundle:true,format:'iife',globalName:'panelTest',
	});
	bundle=result.outputFiles[0]!.text;
});

const files=['项目/上线复盘.md','门店准备.md'];
const overview: Overview={
	total:2, files:files.map(path=>({path, offsets:[0]})), limited:false, skipped:0,duplicates:0,reused:0,
	topics:[{words:['核验'],paths:files}],links:[{a:files[0]!,b:files[1]!,kind:'semantic'}],
};

function fixture(overrides:Partial<KnowledgeActions>={}) {
	let invalidate=()=>{};
	const actions:KnowledgeActions={
		scan:vi.fn(async ()=>overview), sample:vi.fn(async ()=>({count:2,links:[]})),
		pause:vi.fn(), cancel:vi.fn(),
		onInvalidated(fn){invalidate=fn;return ()=>{};},
		compare:vi.fn(async ()=>({
			model:'试验模型', estimated:900, decision:'只负责试行',
			excerpts:files.map(path=>({path,text:'核验原文',offset:0,line:2})),
		})),
		open:vi.fn(), analyze:vi.fn(async ()=>[]), save:vi.fn(), insert:vi.fn(), forget:vi.fn(),remember:vi.fn(),
		...overrides,
	};
	const dom=new JSDOM('<!doctype html><html><body></body></html>',{runScripts:'outside-only'});
	const {document}=dom.window;
	// 只执行此测试打包的组件，不执行任何材料文本。
	const ui=runInContext(bundle+'\npanelTest',dom.getInternalVMContext()) as {
		mount:(component:unknown,options:{target:HTMLElement;props:{actions:KnowledgeActions}})=>void;
		Panel:unknown;tick:()=>Promise<void>;
	};
	ui.mount(ui.Panel,{target:document.body,props:{actions}});
	const settle=async()=>{await ui.tick();await ui.tick();};
	const click=async(label:string)=>{
		const button=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===label);
		expect(button,label).toBeDefined();
		button!.click();
		await settle();
	};
	return {actions, document, click, settle, invalidate:()=>invalidate()};
}

it('本地梳理 - 点击后开始 - 预览前不分析也不导出',async()=>{
	const {actions,document,click,settle}=fixture();
	await settle();
	expect(actions.scan).not.toHaveBeenCalled();
	await click('开始梳理');
	expect(document.body.textContent).toContain('核验');
	expect(actions.sample).not.toHaveBeenCalled();
	expect(actions.compare).not.toHaveBeenCalled();
	await click('对照原文');
	expect(document.body.textContent).toContain('核验原文');
	expect(document.body.textContent).toContain('试验模型');
	expect(actions.analyze).not.toHaveBeenCalled();
	await click('发送并分析');
	expect(actions.analyze).toHaveBeenCalledTimes(1);
	await click('预览复用内容');
	expect(actions.save).not.toHaveBeenCalled();
	expect(actions.insert).not.toHaveBeenCalled();
	await click('新建 Markdown 笔记');
	expect(actions.save).toHaveBeenCalledWith(expect.stringContaining('[[项目/上线复盘]]'));
	expect(actions.save).not.toHaveBeenCalledWith(expect.stringContaining('核验原文'));
});

it('梳理 - 取消后旧结果抵达 - 不恢复来源',async()=>{
	let resolve!:(data:Overview)=>void;
	const {actions,click,document,settle}=fixture({scan:()=>new Promise(r=>{resolve=r;})});
	await click('开始梳理');
	await click('暂停');
	expect(actions.pause).toHaveBeenCalledWith(true);
	await click('取消');
	expect(actions.cancel).toHaveBeenCalledOnce();
	resolve(overview);
	await settle();
	expect(document.body.textContent).not.toContain('核验');
});

it('对照 - 材料失效 - 清除原文、来源和纠正内容',async()=>{
	const {click,invalidate,document,settle}=fixture();
	await click('开始梳理');
	await click('对照原文');
	expect(document.querySelector('textarea')?.value).toBe('只负责试行');
	invalidate();
	await settle();
	expect(document.querySelector('textarea')).toBeNull();
	expect(document.body.textContent).not.toContain('核验');
	expect(document.body.textContent).not.toContain('上线复盘');
});

it('手动选择 - 跨页对照 - 仍保留上页勾选的来源',async()=>{
	const {click, document, actions,settle}=fixture({
		scan:async()=>({...overview,total:20,limited:true,topics:[],links:[],
			files:Array.from({length:20},(_,index)=>({path:index+'.md',offsets:[0]}))}),
	});
	await click('开始梳理');
	document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
	await settle();
	await click('下一页');
	document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click();
	await settle();
	await click('对照原文');
	expect(actions.compare).toHaveBeenCalledWith(['0.md','13.md']);
});

it('复用 - 文件名包含跳出链接的片段且原文超限 - 禁止写回与外发',async()=>{
	const {click,document}=fixture({
		compare:async()=>({excerpts:[{path:'a]]![[b.md',text:'内容',line:1,offset:6}],decision:'',estimated:5000,model:'模型'}),
	});
	await click('开始梳理');
	await click('对照原文');
	expect(document.body.textContent).not.toContain('发送并分析');
	const preview=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='预览复用内容');
	expect(preview?.disabled).toBe(true);
});

it('查找做法 - 第二段命中 - 按候选顺序预览每份材料的匹配片段',async()=>{
	const [a,b]=[files[1]!,files[0]!];
	const {click,actions,document}=fixture({
		sample:async()=>({count:2,links:[{a,b,kind:'practice',offsets:[76,0]}]}),
		compare:vi.fn(async (paths:string[],offsets?:number[])=>({
			excerpts:paths.map((path,i)=>({
				path,offset:offsets?.[i]??0,line:0,text:offsets?.[i]===76?'第二段实际做法':'其他内容',
			})),
			model:'本地模型',estimated:1500,decision:'',
		})),
	});
	await click('开始梳理');
	await click('联系');
	await click('抽样查找做法');
	await click('对照原文');
	expect(actions.compare).toHaveBeenCalledWith([a,b],[76,0]);
	expect(document.body.textContent).toContain('第二段实际做法');
	expect(document.body.textContent).toContain('仅发送上方选中的 2 段原文');
	expect(actions.analyze).not.toHaveBeenCalled();
});

it('梳理范围 - 缓存默认关闭 - 披露字段与同步边界，区分去重和语义抽样',async()=>{
	const {click,document,actions}=fixture({clearCache:vi.fn()});
	expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
	expect(document.body.textContent).toContain('可能随库同步');
	await click('开始梳理');
	expect(actions.scan).not.toHaveBeenCalledWith(expect.objectContaining({persist:true}),expect.any(Function));
	expect(document.body.textContent).toContain('去重后 2 篇');
	await click('联系');
	expect(document.body.textContent).toContain('最多 512 条语义线索');
});

it('本地分析缓存 - 手动启用再清除 - 不连带清除用户判断',async()=>{
	const clearCache=vi.fn(async()=>{});
	const {click,document,actions,settle}=fixture({clearCache});
	document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
	await settle();
	await click('开始梳理');
	expect(actions.scan).toHaveBeenCalledWith(expect.objectContaining({persist:true}),expect.any(Function));
	await click('调整范围');
	expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
	await click('清除本地分析缓存');
	expect(clearCache).toHaveBeenCalledOnce();
	expect(actions.forget).not.toHaveBeenCalled();
	expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
});
