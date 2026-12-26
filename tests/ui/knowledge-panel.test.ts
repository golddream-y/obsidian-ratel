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
import type { KnowledgeActions, ReviewedFact } from '../../src/ui/knowledge/actions';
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
		open:vi.fn(), analyze:vi.fn(async ()=>[]), reviewFact:vi.fn(), save:vi.fn(), insert:vi.fn(), forget:vi.fn(),remember:vi.fn(),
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
	const button=(label:string, root:ParentNode=document)=>{
		const found=Array.from(root.querySelectorAll('button')).find(b=>b.textContent.trim()===label);
		expect(found,label).toBeDefined();
		return found!;
	};
	const click=async(label:string, root?:ParentNode)=>{
		button(label,root).click();
		await settle();
	};
	const input=async(field:HTMLTextAreaElement, text:string)=>{
		field.value=text;
		field.dispatchEvent(new document.defaultView!.Event('input',{bubbles:true}));
		await settle();
	};
	return {actions, document, click, button, input, settle, invalidate:()=>invalidate()};
}

const proposed:ReviewedFact={source:1,mode:'记录',quote:'我提出提前检查。',action:'提出'};
const tested:ReviewedFact={source:2,mode:'预期',quote:'计划下周试行。',action:'试行'};

async function analyzed(overrides:Partial<KnowledgeActions>={}) {
	const ui=fixture({
		compare:async()=>({
			model:'试验模型', estimated:900, decision:'只负责试行',
			excerpts:files.map((path,i)=>({path,text:'核验原文\n'+(i===0?proposed:tested).quote,offset:0,line:2})),
		}),
		analyze:vi.fn(async()=>[proposed,tested]),
		...overrides,
	});
	await ui.click('开始梳理');
	await ui.click('对照原文');
	await ui.click('发送并分析');
	const row=(index:number)=>ui.document.querySelectorAll<HTMLElement>('[role="group"]')[index]!;
	return {...ui,row};
}

it('逐条核对 - 撤销本组纠正后原有拒绝仍然生效 - 立即显示原拒绝且不重新请求模型',async()=>{
	const {click,row,actions}=await analyzed({
		analyze:vi.fn(async()=>[{...proposed,review:{kind:'corrected' as const,text:'本组纠正'}}]),
		reviewFact:async()=>({kind:'rejected' as const}),
	});
	await click('撤销判断');
	expect(row(0).textContent).toContain('我已拒绝');
	expect(row(0).textContent).not.toContain('本组纠正');
	expect(actions.analyze).toHaveBeenCalledOnce();
});

it('逐条核对 - 拒绝并确认不同摘录 - 按原始对象保存并在重分析后按返回结果展示',async()=>{
	const analyze=vi.fn<KnowledgeActions['analyze']>()
		.mockResolvedValueOnce([proposed,tested])
		.mockResolvedValueOnce([{...tested,review:{kind:'confirmed'}},{...proposed,review:{kind:'rejected'}}]);
	const {actions,document,click,row}=await analyzed({analyze});
	expect(document.body.textContent).toContain('可能随库同步');
	expect(actions.reviewFact).not.toHaveBeenCalled();
	await click('拒绝',row(0));
	expect(vi.mocked(actions.reviewFact).mock.calls[0]![0]).toBe(proposed);
	expect(actions.reviewFact).toHaveBeenCalledWith(proposed,{kind:'rejected'});
	expect(row(0).textContent).toContain('我已拒绝');
	expect(row(0).textContent).toContain(proposed.quote);
	expect(row(1).textContent).not.toContain('我已拒绝');
	await click('确认',row(1));
	expect(actions.reviewFact).toHaveBeenCalledWith(tested,{kind:'confirmed'});
	expect(row(1).textContent).toContain('我已确认');
	expect(proposed.review).toBeUndefined();
	expect(tested.review).toBeUndefined();
	await click('发送并分析');
	expect(row(0).textContent).toContain('我已确认');
	expect(row(1).textContent).toContain('我已拒绝');
	expect(row(1).textContent).toContain(proposed.quote);
	await click('撤销判断',row(1));
	expect(actions.reviewFact).toHaveBeenLastCalledWith(expect.objectContaining({action:'提出'}),null);
	expect(row(1).textContent).not.toContain('我已拒绝');
	expect(row(0).textContent).toContain('我已确认');
});

it('逐条纠正 - 手动输入并保存 - 只在明确追加后将用户文字带入整组判断与预览',async()=>{
	const {actions,document,click,button,input,row}=await analyzed();
	await click('纠正',row(0));
	const field=row(0).querySelector('textarea')!;
	expect(document.activeElement===field).toBe(true);
	expect(field.value).toBe('');
	await input(field,'   ');
	expect(button('保存纠正').disabled).toBe(true);
	await input(field,'字'.repeat(1001));
	expect(button('保存纠正').disabled).toBe(true);
	expect(row(0).textContent).toContain('1001 / 1000');
	await input(field,'字'.repeat(1000));
	expect(button('保存纠正').disabled).toBe(false);
	await input(field,'  同事提出，我协助试行。  ');
	await click('保存纠正');
	expect(actions.reviewFact).toHaveBeenCalledWith(proposed,{kind:'corrected',text:'同事提出，我协助试行。'});
	expect(row(0).textContent).toContain(proposed.quote);
	expect(row(0).textContent).toContain('我的纠正');
	expect(row(0).textContent).toContain('同事提出，我协助试行。');
	await click('确认',row(1));
	expect(document.querySelector('textarea')?.value).toBe('只负责试行');
	await click('预览复用内容');
	const before=document.querySelector('pre')!.textContent;
	expect(before).toContain('只负责试行');
	expect(before).not.toContain('同事提出');
	expect(before).not.toContain(proposed.quote);
	expect(before).not.toContain(tested.quote);
	expect(before).not.toContain('核验原文');
	await click('返回编辑');
	await click('追加到整组判断',row(0));
	expect(document.querySelector('textarea')?.value).toBe('只负责试行\n\n同事提出，我协助试行。');
	await click('预览复用内容');
	expect(document.querySelector('pre')!.textContent).toContain('同事提出，我协助试行。');
	expect(actions.remember).not.toHaveBeenCalled();
	expect(actions.analyze).toHaveBeenCalledExactlyOnceWith();
	expect(actions.save).not.toHaveBeenCalled();
	expect(actions.insert).not.toHaveBeenCalled();
});

it('逐条纠正 - 保存失败再取消 - 保留已存纠正、原文和草稿，取消后不更新判断',async()=>{
	const previous:ReviewedFact={...proposed,review:{kind:'corrected',text:'之前的纠正'}};
	const {click,input,row,document,actions}=await analyzed({
		analyze:async()=>[previous],reviewFact:vi.fn(async()=>{throw new Error('内部错误');}),
	});
	await click('编辑纠正');
	const field=row(0).querySelector('textarea')!;
	expect(field.value).toBe('之前的纠正');
	await input(field,'新纠正');
	await click('保存纠正');
	expect(document.body.textContent).toContain('本次操作未完成');
	expect(document.body.textContent).not.toContain('内部错误');
	expect(field.value).toBe('新纠正');
	await click('取消');
	expect(actions.reviewFact).toHaveBeenCalledOnce();
	expect(row(0).textContent).toContain('之前的纠正');
	expect(row(0).textContent).toContain(proposed.quote);
	expect(row(0).textContent).not.toContain('新纠正');
	await click('清除整组判断');
	expect(actions.remember).toHaveBeenCalledWith('');
	expect(row(0).textContent).toContain('之前的纠正');
	expect(document.body.textContent).not.toContain('已清除全部本地判断');
});

it('逐条核对 - 保存中权限失效 - 禁止重复提交且迟到的结果不能恢复旧判断',async()=>{
	let finish!:()=>void;
	const {click,button,document,invalidate,settle,actions,row}=await analyzed({
		reviewFact:vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),
	});
	await click('拒绝',row(0));
	expect(button('拒绝',row(0)).disabled).toBe(true);
	expect(button('发送并分析').disabled).toBe(true);
	expect(button('预览复用内容').disabled).toBe(true);
	expect(row(0).textContent).not.toContain('我已拒绝');
	invalidate();
	await settle();
	finish();
	await settle();
	expect(document.body.textContent).toContain('来源或权限发生变化');
	expect(document.body.textContent).not.toContain(proposed.quote);
	expect(document.querySelector('textarea')).toBeNull();
	expect(actions.reviewFact).toHaveBeenCalledOnce();
	await click('开始梳理');
	await click('对照原文');
	await click('发送并分析');
	expect(row(0).textContent).not.toContain('我已拒绝');
});

it('逐条纠正 - 重分析、离开和清除全部 - 不恢复未保存的草稿',async()=>{
	const {click,input,row,actions,document}=await analyzed();
	await click('纠正',row(0));
	await input(row(0).querySelector('textarea')!,'旧草稿');
	await click('发送并分析');
	expect(row(0).querySelector('textarea')).toBeNull();
	await click('纠正',row(0));
	expect(row(0).querySelector('textarea')?.value).toBe('');
	await click('← 返回梳理结果');
	await click('清除所有判断');
	await click('确认清除全部本地判断');
	expect(actions.forget).toHaveBeenCalledOnce();
	expect(document.body.textContent).toContain('已清除全部本地判断');
	await click('对照原文');
	expect(document.querySelector('[role="group"]')).toBeNull();
});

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
