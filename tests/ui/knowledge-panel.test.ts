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
import type { Discovery, KnowledgeActions, KnowledgeItem, ReviewedFact, ReviewedRelation } from '../../src/ui/knowledge/actions';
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
			contents:"import Panel from './src/ui/knowledge/KnowledgePanel.svelte'; import { mount, tick } from 'svelte'; import { setLang } from './src/i18n'; export { Panel, mount, tick, setLang };",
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
		relations:()=>[],reviewRelation:vi.fn(),
		discoveries:()=>[],unknowns:()=>[],reviewDiscovery:vi.fn(),
		knowledge:vi.fn(async()=>[]),inspect:vi.fn(),removeKnowledge:vi.fn(),
		open:vi.fn(), analyze:vi.fn(async ()=>[]), reviewFact:vi.fn(), save:vi.fn(), insert:vi.fn(), forget:vi.fn(),remember:vi.fn(),
		...overrides,
	};
	const dom=new JSDOM('<!doctype html><html><body></body></html>',{runScripts:'outside-only'});
	const {document}=dom.window;
	// 只执行此测试打包的组件，不执行任何材料文本。
	const ui=runInContext(bundle+'\npanelTest',dom.getInternalVMContext()) as {
		mount:(component:unknown,options:{target:HTMLElement;props:{actions:KnowledgeActions}})=>void;
		Panel:unknown;tick:()=>Promise<void>;
		setLang:(lang:'zh'|'en')=>void;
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
	return {actions, document, click, button, input, settle, setLang:ui.setLang, invalidate:()=>invalidate()};
}

it('旧版整组判断 - 没有来源版本 - 仅供主动展开核对，不填入草稿和预览',async()=>{
	const {click,document}=fixture({
		compare:async()=>({model:'',estimated:100,decision:'新结论',legacyDecision:'旧做法',
			excerpts:files.map(path=>({path,text:'核验原文',offset:0,line:2}))}),
	});
	await click('开始梳理');
	await click('对照原文');
	const old=document.querySelector('details');
	expect(old?.open).toBe(false);
	expect(old?.textContent).toContain('旧做法');
	expect(document.querySelector('textarea')?.value).toBe('新结论');
	await click('预览复用内容');
	expect(document.querySelector('pre')!.textContent).not.toContain('旧做法');
});

const proposed:ReviewedFact={source:1,mode:'记录',quote:'我提出提前检查。',action:'提出'};
const tested:ReviewedFact={source:2,mode:'预期',quote:'计划下周试行。',action:'试行'};

// 关系两端按路径排序，特意与原文展示顺序相反。
const same:ReviewedRelation={
	kind:'practice',
	left:{path:files[1]!,quote:'先备份配置再升级。',offset:0,family:'backup',milestone:'upgrade',order:'before'},
	right:{path:files[0]!,quote:'升级前备份数据。',offset:0,family:'backup',milestone:'upgrade',order:'before'},
};
const opposite:ReviewedRelation={
	kind:'contrast',
	left:{path:files[1]!,quote:'先核验证照再定日期。',offset:same.left.quote.length+1,family:'verify',milestone:'schedule',order:'before'},
	right:{path:files[0]!,quote:'先排期再检查预案。',offset:same.right.quote.length+1,family:'verify',milestone:'schedule',order:'after'},
};

async function compared(overrides:Partial<KnowledgeActions>={},model='') {
	let rows=[same,opposite];
	const ui=fixture({
		compare:async()=>({model,estimated:900,decision:'原有草稿',
			excerpts:[same.right,same.left].map((point,i)=>({
				path:point.path,text:point.quote+'\n'+(i ? opposite.left : opposite.right).quote,offset:0,line:0,
			})),
		}),
		relations:vi.fn(()=>rows),
		reviewRelation:vi.fn<KnowledgeActions['reviewRelation']>(async(row,review)=>{
			rows=rows.map(item=>item===row ? {...item,review:review??undefined} : item);
		}),
		forget:async()=>{rows=[same,opposite];},
		...overrides,
	});
	await ui.click('开始梳理');
	await ui.click('对照原文');
	const row=(n:number)=>{
		const group=ui.document.querySelector<HTMLElement>(`[aria-label="做法对照 ${n}"]`);
		expect(group,`做法对照 ${n}`).not.toBeNull();
		return group!;
	};
	return {...ui,row};
}

it('本地做法对照 - 未配置模型且关系两端倒序 - 原文编号、动作顺序和引文逐一对应',async()=>{
	const {row,document,actions}=await compared();
	const text=document.body.textContent;
	expect(text).toContain('可能随库同步');
	expect(text).not.toContain('发送并分析');
	expect(text.indexOf('做法对照')).toBeLessThan(text.indexOf('模型分析'));
	expect(row(1).textContent).toContain('做法可能相近');
	expect(row(1).textContent).toContain('备份 → 升级');
	expect(row(2).textContent).toContain('先后顺序可能不同');
	expect(row(2).textContent).toMatch(/来源 1 · 定日期 → 核验\s*先排期再检查预案。/);
	expect(row(2).textContent).toMatch(/来源 2 · 核验 → 定日期\s*先核验证照再定日期。/);
	expect(actions.analyze).not.toHaveBeenCalled();
	expect(actions.reviewRelation).not.toHaveBeenCalled();
});

it('关系判断 - 独立确认、拒绝和重新对照 - 仅主动追加时复用中性顺序说明',async()=>{
	const {actions,row,click,document}=await compared();
	await click('确认',row(1));
	expect(vi.mocked(actions.reviewRelation).mock.calls[0]![0]).toBe(same);
	expect(actions.reviewRelation).toHaveBeenCalledWith(same,{kind:'confirmed'});
	await click('拒绝',row(2));
	expect(row(2).textContent).toContain('我已拒绝');
	expect(row(2).textContent).not.toContain('追加到整组判断');
	await click('← 返回梳理结果');
	await click('对照原文');
	expect(row(1).textContent).toContain('我已确认');
	expect(row(2).textContent).toContain('我已拒绝');
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	await click('追加到整组判断',row(1));
	expect(document.querySelector('textarea')?.value).toBe('原有草稿\n\n两处原文的顺序相同（备份 → 升级）。');
	await click('撤销判断',row(2));
	expect(actions.reviewRelation).toHaveBeenLastCalledWith(expect.objectContaining({kind:'contrast'}),null);
	expect(row(2).textContent).not.toContain('我已拒绝');
	expect(row(1).textContent).toContain('我已确认');
	await click('预览复用内容');
	const preview=document.querySelector('pre')!.textContent;
	expect(preview).toContain('备份 → 升级');
	expect(preview).not.toContain(same.left.quote);
	expect(preview).not.toContain(opposite.right.quote);
	expect(actions.reviewFact).not.toHaveBeenCalled();
	expect(actions.remember).not.toHaveBeenCalled();
	expect(actions.analyze).not.toHaveBeenCalled();
});

it('关系复用 - 确认顺序不同 - 说明与显示的来源顺序一致且不带入私有引文',async()=>{
	const {row,document,click}=await compared();
	await click('确认',row(2));
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	await click('追加到整组判断',row(2));
	expect(document.querySelector('textarea')?.value).toBe('原有草稿\n\n两处原文的顺序不同（定日期 → 核验 与 核验 → 定日期）。');
});

it('关系纠正 - 另一条判断更新后继续编辑 - 保留草稿并仅在追加时写入整组判断',async()=>{
	const {actions,row,click,input,button,document}=await compared();
	await click('纠正',row(2));
	const field=row(2).querySelector('textarea')!;
	await input(field,'字'.repeat(1001));
	expect(button('保存纠正').disabled).toBe(true);
	await input(field,'  先后顺序取决于证照是否齐全。  ');
	await click('确认',row(1));
	await click('保存纠正',row(2));
	expect(actions.reviewRelation).toHaveBeenLastCalledWith(opposite,{kind:'corrected',text:'先后顺序取决于证照是否齐全。'});
	await click('编辑纠正',row(2));
	await input(row(2).querySelector('textarea')!,'取决于证照。');
	await click('保存纠正',row(2));
	expect(row(2).textContent).toContain(opposite.left.quote);
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	await click('追加到整组判断',row(2));
	expect(document.querySelector('textarea')?.value).toBe('原有草稿\n\n取决于证照。');
	await click('编辑纠正',row(2));
	await input(row(2).querySelector('textarea')!,'未保存的纠正');
	await click('← 返回梳理结果');
	await click('清除所有判断');
	await click('确认清除全部本地判断');
	await click('对照原文');
	expect(row(2).textContent).not.toContain('取决于证照');
	expect(row(2).querySelector('textarea')).toBeNull();
	expect(row(1).textContent).not.toContain('我已确认');
});

it.each(['拒绝','撤销判断'])('关系复核 - 对相关摘录执行%s - 立即撤回旧判断并提示重核',async label=>{
	const fact:ReviewedFact={source:1,quote:same.right.quote,mode:'记录',action:'备份',
		review:label==='撤销判断'?{kind:'confirmed'}:undefined};
	let current:ReviewedRelation={...same,review:{kind:'corrected',text:'旧纠正'}};
	const {click,row,document,actions}=await compared({
		relations:()=>[current],analyze:vi.fn(async()=>[fact]),
		reviewFact:async()=>{current={...same,stale:true};},
	},'试验模型');
	expect(row(1).textContent).toContain('旧纠正');
	await click('发送并分析');
	await click(label,document.querySelector('[aria-label="模型摘录 1"]')!);
	expect(row(1).textContent).toContain('原判断已失效');
	expect(row(1).textContent).not.toContain('旧纠正');
	expect(row(1).textContent).not.toContain('追加到整组判断');
	expect(row(1).textContent).toContain(same.left.quote);
	expect(actions.analyze).toHaveBeenCalledOnce();
});

it('关系复核 - 保存失败再重试时撤权 - 不显示成功且迟到结果不恢复原文',async()=>{
	let finish!:()=>void;
	const reviewRelation=vi.fn<KnowledgeActions['reviewRelation']>()
		.mockRejectedValueOnce(new Error('内部错误'))
		.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
	const {click,button,input,row,document,invalidate,settle,actions}=await compared({reviewRelation});
	await click('纠正',row(2));
	await input(row(2).querySelector('textarea')!,'重试草稿');
	await click('保存纠正',row(2));
	expect(document.body.textContent).toContain('本次操作未完成');
	expect(row(2).querySelector('textarea')?.value).toBe('重试草稿');
	await click('保存纠正',row(2));
	expect(button('保存纠正',row(2)).disabled).toBe(true);
	invalidate();
	await settle();
	finish();
	await settle();
	expect(document.body.textContent).toContain('来源或权限发生变化');
	expect(document.body.textContent).not.toContain(opposite.left.quote);
	expect(document.querySelector('textarea')).toBeNull();
	expect(actions.relations).toHaveBeenCalledOnce();
});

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
	await click('发现');
	await click('抽样查找做法');
	expect(document.querySelectorAll('.ratel-km-item')).toHaveLength(1);
	expect(document.querySelector('.ratel-km-item')?.textContent).toContain('语义相近');
	expect(document.querySelector('.ratel-km-item')?.textContent).toContain('做法可能相近');
	await click('对照原文');
	expect(actions.compare).toHaveBeenCalledWith([a,b],[76,0]);
	expect(document.body.textContent).toContain('第二段实际做法');
	expect(document.body.textContent).toContain('将以上 2 段原文、对照问题和分析指令');
	expect(actions.analyze).not.toHaveBeenCalled();
});

it('梳理范围 - 缓存默认关闭 - 披露字段与同步边界，区分去重和语义抽样',async()=>{
	const {click,document,actions}=fixture({clearCache:vi.fn()});
	expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
	expect(document.body.textContent).toContain('可能随库同步');
	await click('开始梳理');
	expect(actions.scan).not.toHaveBeenCalledWith(expect.objectContaining({persist:true}),expect.any(Function));
	expect(document.body.textContent).toContain('去重后 2 篇');
	await click('发现');
	expect(document.body.textContent).toContain('最多 512 条对照线索');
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

it('知识全景 - 同组含跨主题和探索线索 - 保留主题入口，换组不读原文且对照时传入命中位置',async()=>{
	const paths=Array.from({length:10},(_,i)=>'笔记'+i+'.md');
	const {click,button,actions,document}=fixture({
		scan:async()=>({...overview,total:paths.length,files:paths.map(path=>({path,offsets:[0]})),
			topics:[{words:['手动核验'],paths:paths.slice(0,2)}],
			links:paths.slice(1).map((b,i)=>({a:paths[0]!,b,offsets:[0,i+1],
				kind:i===4?'crossTopic':i===6?'explore':'semantic'})),
		}),
	});
	await click('开始梳理');
	expect(Array.from(document.querySelectorAll('nav button'),b=>b.textContent.trim())).toEqual(['知识全景','发现','知识模型','来源']);
	expect(button('知识全景').getAttribute('aria-pressed')).toBe('true');
	expect(document.body.textContent).toContain('跨主题抽样，关系待核对');
	expect(document.body.textContent).toContain('主题不同');
	expect(document.body.textContent.indexOf('跨主题抽样')).toBeLessThan(document.body.textContent.indexOf('手动核验'));
	await click('2 篇');
	expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
	await click('发现');
	expect(document.querySelectorAll('.ratel-km-item')).toHaveLength(8);
	await click('换一组');
	expect(document.querySelectorAll('.ratel-km-item')).toHaveLength(1);
	expect(actions.sample).not.toHaveBeenCalled();
	expect(actions.knowledge).not.toHaveBeenCalled();
	expect(actions.compare).not.toHaveBeenCalled();
	await click('对照原文');
	expect(actions.compare).toHaveBeenCalledWith([paths[0],paths[9]],[0,9]);
	expect(actions.analyze).not.toHaveBeenCalled();
});

const contrary:ReviewedFact={source:2,mode:'否定',action:'讨论',quote:'团队还没有讨论。'};
const proposal:Discovery={
	kind:'depends_on',from:tested,to:proposed,support:[proposed,tested],against:[contrary],
	claim:'试行有赖于提案。',difference:'试行还在计划中。',
};
const saved:KnowledgeItem={
	kind:proposal.kind,claim:proposal.claim,difference:proposal.difference,corrected:false,paths:files,offsets:[0,0],
	nodes:[{source:1,action:'提出',side:'support',direction:'to'},{source:2,action:'试行',side:'support',direction:'from'},
		{source:2,action:'讨论',side:'against'}],
};
const inspected={
	model:'',estimated:0,decision:'原有草稿',retained:saved,
	excerpts:files.map((path,i)=>({path,text:i?tested.quote+contrary.quote:proposed.quote,offset:0,line:2})),
};

async function discovered(first:Discovery=proposal) {
	let rows=[first];
	return analyzed({
		compare:async()=>({...inspected,retained:undefined,model:'试验模型'}),
		analyze:vi.fn(async()=>[proposed,tested,contrary]),
		discoveries:()=>rows,unknowns:()=>['什么时候开始试行？'],
		reviewDiscovery:vi.fn<KnowledgeActions['reviewDiscovery']>(async(row,review)=>{
			rows=rows.map(item=>item===row ? {...item,stale:false,review:review??undefined} : item);
		}),
		reviewFact:async()=>{rows=[];},
	});
}

it('模型推断 - 方向与来源顺序相反且有反例 - 先显示推断、逐句依据和待核对问题，再列摘录',async()=>{
	const {row,actions,document,click}=await discovered();
	const card=row(0);
	expect(card.textContent).toContain('模型推断');
	expect(card.textContent).toContain('待核对');
	expect(card.textContent).toContain(proposal.claim);
	expect(card.textContent).toContain(proposal.difference);
	expect(card.textContent).toContain('试行 依赖 提出');
	expect(card.textContent).toMatch(/来源 1[^。]*提出[^。]*我提出提前检查。/);
	expect(card.textContent).toMatch(/来源 2[^。]*试行[^。]*计划下周试行。/);
	expect(card.textContent).toMatch(/反对[^。]*团队还没有讨论。/);
	expect(card.textContent).not.toContain('追加到整组判断');
	expect(document.body.textContent).toContain('待核对的问题');
	expect(document.body.textContent).toContain('什么时候开始试行？');
	expect(document.body.textContent).toContain('关系、差异、动作词或概念和出处定位');
	expect(document.body.textContent).toContain('可能随库同步');
	expect(row(1).textContent).toContain('模型摘录 1');
	expect(actions.reviewDiscovery).not.toHaveBeenCalled();
	await click('确认',card);
	expect(vi.mocked(actions.reviewDiscovery).mock.calls[0]![0]).toBe(proposal);
	expect(row(0).textContent).toContain('我已确认');
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	await click('追加到整组判断',row(0));
	const value=document.querySelector('textarea')!.value;
	expect(value).toContain(proposal.claim);
	expect(value).not.toContain(contrary.quote);
	expect(value).not.toContain('什么时候开始试行');
	expect(actions.remember).not.toHaveBeenCalled();
	expect(actions.insert).not.toHaveBeenCalled();
	expect(actions.save).not.toHaveBeenCalled();
	expect(actions.analyze).toHaveBeenCalledOnce();
});

it('模型推断 - 支持依据关联角色、条件和结果 - 标出原句性质并在切换语言时更新关系和提示',async()=>{
	const role={...proposed,id:'actor'}, condition={...contrary,id:'condition'}, result={...tested,id:'result'};
	const main={...tested,id:'main',roleIds:['actor'],conditionIds:['condition'],resultIds:['result']};
	const {row,setLang,settle,document}=await discovered({
		...proposal,from:main,to:role,support:[role,main],against:[condition],dependencies:[result],
	});
	expect(row(0).textContent).toContain('角色 · 记录');
	expect(row(0).textContent).toContain('条件 · 否定');
	expect(row(0).textContent).toContain('结果 · 预期');
	setLang('en');
	await settle();
	expect(row(0).textContent).toContain('试行 depends on 提出');
	expect(row(0).textContent).toContain('Conflicting evidence · Condition · Negated');
	expect(document.body.textContent).toContain('may sync with your vault');
	expect(document.body.textContent).not.toContain('knowledge.');
});

it('模型推断 - 旧判断失效后纠正、撤销、拒绝和更改依据 - 保留冲突提示并撤下依赖的推断',async()=>{
	const {row,actions,document,click,input}=await discovered({...proposal,stale:true,review:{kind:'confirmed'}});
	expect(row(0).textContent).toContain('原判断已失效');
	expect(row(0).textContent).not.toContain('我已确认');
	await click('纠正',row(0));
	await input(row(0).querySelector('textarea')!,'只是计划。');
	await click('保存纠正',row(0));
	expect(row(0).textContent).toContain('只是计划。');
	expect(row(0).textContent).toContain(contrary.quote);
	await click('撤销判断',row(0));
	expect(actions.reviewDiscovery).toHaveBeenLastCalledWith(expect.objectContaining({claim:proposal.claim}),null);
	await click('拒绝',row(0));
	expect(row(0).textContent).toContain('我已拒绝');
	expect(row(0).textContent).not.toContain('追加到整组判断');
	await click('拒绝',row(1));
	expect(document.body.textContent).not.toContain(proposal.claim);
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	expect(actions.analyze).toHaveBeenCalledOnce();
});

it('模型推断 - 主张中含链接、嵌入和原始标签 - 展示原文，主动追加后预览只保留纯文本和已选来源引用',async()=>{
	const unsafe='观察记录 ![[额外笔记]] [详情](https://example.org) <img src="x">\n# 标题';
	const {row,click,document}=await discovered({...proposal,claim:unsafe});
	expect(row(0).textContent).toContain('![[额外笔记]]');
	expect(document.querySelector('img')).toBeNull();
	await click('确认',row(0));
	await click('追加到整组判断',row(0));
	await click('预览复用内容');
	const preview=document.querySelector('pre')!.textContent;
	expect(preview).toContain('观察记录');
	expect(preview).not.toMatch(/!\[\[|https:|<img|\n# 标题/);
	expect(preview.match(/\[\[/g)).toHaveLength(2);
});

it('知识模型 - 手动模式打开并按动作查看一层关系 - 沿原对象回查、追加和撤回，无需模型',async()=>{
	const another:KnowledgeItem={...saved,kind:'analogy',claim:'其他做法',nodes:[
		{source:1,action:'讨论',side:'support'},{source:2,action:'复盘',side:'support'},
	]};
	let items=[saved,another];
	const {actions,document,click,button}=fixture({
		scan:async()=>({...overview,limited:true,links:[],topics:[]}),
		knowledge:vi.fn(async()=>items),
		inspect:vi.fn(async()=>inspected),
		removeKnowledge:vi.fn<KnowledgeActions['removeKnowledge']>(async item=>{items=items.filter(other=>other!==item);}),
	});
	await click('开始梳理');
	expect(button('来源').getAttribute('aria-pressed')).toBe('true');
	expect(document.body.textContent).toContain('在本地读取相关笔记');
	expect(actions.knowledge).not.toHaveBeenCalled();
	await click('知识模型');
	expect(document.body.textContent).toContain('试行 依赖 提出');
	expect(document.body.textContent).toContain(another.claim);
	await click('提出');
	expect(document.body.textContent).toContain(saved.claim);
	expect(document.body.textContent).not.toContain(another.claim);
	await click('回查原文');
	expect(vi.mocked(actions.inspect).mock.calls[0]![0]).toBe(saved);
	expect(document.body.textContent).toContain(saved.claim);
	expect(document.body.textContent).toContain(contrary.quote);
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	await click('追加到整组判断');
	expect(document.querySelector('textarea')?.value).toContain(saved.claim);
	await click('← 返回梳理结果');
	await click('移除关系');
	expect(vi.mocked(actions.removeKnowledge).mock.calls[0]![0]).toBe(saved);
	expect(document.body.textContent).not.toContain(saved.claim);
	expect(document.body.textContent).toContain(another.claim);
	await click('清除所有判断');
	await click('确认清除全部本地判断');
	expect(document.body.textContent).not.toContain(another.claim);
	expect(actions.analyze).not.toHaveBeenCalled();
	expect(actions.save).not.toHaveBeenCalled();
	expect(actions.insert).not.toHaveBeenCalled();
});

it('知识模型 - 未保留关系或回查时权限失效 - 提供发现入口且不显示迟到内容',async()=>{
	let finish!:(rows:KnowledgeItem[])=>void;
	const knowledge=vi.fn<KnowledgeActions['knowledge']>().mockResolvedValueOnce([])
		.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
	const {document,click,invalidate,settle}=fixture({knowledge});
	await click('开始梳理');
	await click('知识模型');
	await click('从发现中选择');
	await click('知识模型');
	invalidate();
	await settle();
	finish([saved]);
	await settle();
	expect(document.body.textContent).not.toContain(saved.claim);
	expect(document.body.textContent).toContain('来源或权限发生变化');
});

it('知识模型 - 回查时更改依据 - 立即隐藏旧摘要，返回时重新核对列表',async()=>{
	const knowledge=vi.fn<KnowledgeActions['knowledge']>().mockResolvedValueOnce([saved]).mockResolvedValueOnce([]);
	const {click,document}=fixture({
		knowledge,inspect:async()=>({...inspected,model:'试验模型'}),
		analyze:async()=>[tested],
	});
	await click('开始梳理');
	await click('知识模型');
	await click('回查原文');
	await click('发送并分析');
	await click('拒绝');
	expect(document.body.textContent).not.toContain(saved.claim);
	await click('← 返回梳理结果');
	expect(knowledge).toHaveBeenCalledTimes(2);
	expect(document.body.textContent).not.toContain(saved.claim);
});

it('纠正有向推断 - 反转原方向后保存和重新编辑 - 前后端与各自原句对应，保留复选状态',async()=>{
	const {row,click,input,actions,settle,document}=await discovered();
	await click('纠正',row(0));
	const field=row(0).querySelector('textarea')!;
	await input(field,'提案须以试行结果为依据。');
	const reverse=row(0).querySelector<HTMLInputElement>('input[type="checkbox"]');
	expect(reverse?.checked).toBe(false);
	expect(row(0).textContent).toContain('反转关系方向');
	expect(row(0).textContent).toContain('来源 2 · 试行 依赖 来源 1 · 提出');
	reverse!.click();
	await settle();
	expect(row(0).textContent).toContain('来源 1 · 提出 依赖 来源 2 · 试行');
	await click('保存纠正',row(0));
	expect(actions.reviewDiscovery).toHaveBeenCalledWith(proposal,{kind:'corrected',text:'提案须以试行结果为依据。',reverse:true});
	expect(vi.mocked(actions.reviewDiscovery).mock.calls[0]![0]).toBe(proposal);
	expect(row(0).textContent).toContain('提案须以试行结果为依据。');
	expect(row(0).textContent).not.toContain(proposal.claim);
	expect(row(0).textContent).not.toContain(proposal.difference);
	expect(row(0).textContent).not.toContain('试行 依赖 提出');
	expect(row(0).textContent).toContain('提出 依赖 试行');
	expect(row(0).textContent).toMatch(/来源 1[^。]*起点[^。]*我提出提前检查。/);
	expect(row(0).textContent).toMatch(/来源 2[^。]*终点[^。]*计划下周试行。/);
	expect(document.querySelector('textarea')?.value).toBe('原有草稿');
	await click('编辑纠正',row(0));
	const edit=row(0).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
	expect(edit.checked).toBe(true);
	edit.click();
	await settle();
	await click('保存纠正',row(0));
	expect(actions.reviewDiscovery).toHaveBeenLastCalledWith(expect.anything(),{kind:'corrected',text:'提案须以试行结果为依据。'});
	expect(row(0).textContent).toContain('试行 依赖 提出');
});

it('纠正类比 - 没有方向 - 不提供反转选项',async()=>{
	const {row,click}=await discovered({...proposal,kind:'analogy',from:undefined,to:undefined});
	await click('纠正',row(0));
	expect(row(0).querySelector('input[type="checkbox"]')).toBeNull();
});

it('授权前可看技能的对照问题，提问超过剩余上下文不发送',async()=>{
	const {click,document,actions}=fixture({
		compare:async()=>({model:'测试',estimated:1800,decision:'',questions:'是否只是计划？',outputLimit:0,
			excerpts:files.map(path=>({path,text:'一段原文',offset:0,line:2}))}),
	});
	await click('开始梳理');
	await click('对照原文');
	expect(document.body.textContent).toContain('是否只是计划？');
	expect(document.body.textContent).not.toContain('发送并分析');
	expect(actions.analyze).not.toHaveBeenCalled();
});

it('面板改动金额上限会重新报价，超额时禁止发送',async()=>{
	const {click,document,button,settle}=fixture({
		previewBudget:limits=>({allowed:!limits.cap,requests:0,input:0,output:0,unknown:0}),
	});
	await click('开始梳理');
	await click('对照原文');
	expect(button('发送并分析')?.disabled).toBe(false);
	const cap=document.querySelectorAll<HTMLInputElement>('.ratel-km-budget input')[2]!;
	cap.value='0.1';
	cap.dispatchEvent(new document.defaultView!.Event('input',{bubbles:true}));
	await settle();
	expect(button('发送并分析')?.disabled).toBe(true);
});

it('新建笔记前预览目标文件名，保存沿用预览目标',async()=>{
	const {click,document,actions}=fixture({previewSave:()=> '测试发现-123.md'});
	await click('开始梳理');
	await click('对照原文');
	await click('预览复用内容');
	expect(document.body.textContent).toContain('测试发现-123.md');
	await click('新建 Markdown 笔记');
	expect(actions.save).toHaveBeenCalledWith(expect.any(String),'测试发现-123.md');
});

it('从一篇出发也看到反向发现的记录，保留真实片段位置，不自动请求模型',async()=>{
	const links:Overview['links']=Array.from({length:9},(_,i)=>({a:files[0]!,b:'同类'+i+'.md',kind:'semantic'}));
	links.push({a:files[1]!,b:files[0]!,kind:'semantic',offsets:[10,30]});
	const {click,document,actions,settle}=fixture({scan:async()=>({...overview,links})});
	await click('开始梳理');
	await click('来源');
	(document.querySelector('.ratel-km-source input') as HTMLInputElement).click();
	await settle();
	await click('找这篇的联系');
	expect(document.body.textContent).toContain(files[1]);
	expect(actions.analyze).not.toHaveBeenCalled();
	const pair=Array.from(document.querySelectorAll('.ratel-km-item')).find(row=>row.textContent.includes(files[1]!));
	(pair!.querySelector('button') as HTMLButtonElement).click();
	await settle();
	expect(actions.compare).toHaveBeenCalledWith([files[1],files[0]],[10,30]);
});
