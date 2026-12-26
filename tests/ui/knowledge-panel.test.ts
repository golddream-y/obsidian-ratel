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
import type { KnowledgeActions, ReviewedFact, ReviewedRelation } from '../../src/ui/knowledge/actions';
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
		relations:()=>[],reviewRelation:vi.fn(),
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
	await click('联系');
	await click('抽样查找做法');
	expect(document.querySelectorAll('.ratel-km-item')).toHaveLength(1);
	expect(document.querySelector('.ratel-km-item')?.textContent).toContain('语义相近');
	expect(document.querySelector('.ratel-km-item')?.textContent).toContain('做法可能相近');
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
