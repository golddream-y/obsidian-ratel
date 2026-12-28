/**
 * @file tests/ui/knowledge-inline.test.ts
 * @description 在隔离会话中检查预览、调用授权和静态报告
 * @module tests/ui/knowledge-inline
 */
import { createRequire } from 'node:module';
import { runInContext, type Context } from 'node:vm';
import { build } from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { beforeAll,expect,it,vi } from 'vitest';
import type { PairSignal } from '../../src/core/knowledge-signals';

const {JSDOM}=createRequire(import.meta.url)('jsdom') as {
	JSDOM:new (html:string, options:{runScripts:string})=>{window:Window;getInternalVMContext():Context};
};
let bundle:string;
beforeAll(async()=>{
	const result=await build({
		stdin:{resolveDir:process.cwd(), contents:"import Panel from './src/ui/knowledge/MiningInline.svelte';import {mount,tick,unmount} from 'svelte';export {Panel,mount,tick,unmount};"},
		plugins:[esbuildSvelte({compilerOptions:{css:'injected'}})],
		conditions:['browser','default'],write:false,bundle:true,format:'iife',globalName:'inlineMining',
	});
	bundle=result.outputFiles[0]!.text;
});

async function mountTask(saved?:{html:string;summary:string}, signals?:PairSignal[], mode?:'size'|'local') {
	const dom=new JSDOM('<body></body>',{runScripts:'outside-only'});
	const ui=runInContext(bundle+'\ninlineMining',dom.getInternalVMContext()) as {
		mount:(panel:unknown,props:object)=>object;unmount:(component:object)=>Promise<void>;tick:()=>Promise<void>;Panel:unknown;
	};
	const files=['甲.md','乙.md','丙.md','丁.md'].map(path=>({path,offsets:[0]}));
	const parts=files.map(f=>({path:f.path,line:0,offset:0,text:'材料 '+f.path}));
	const task={
		prepare:vi.fn(async()=>({overview:{files,total:4,limited:false,skipped:0,duplicates:0,topics:[],links:[]},
			groups:[parts.slice(0,2),parts.slice(2)],questions:'核对差异',model:mode==='local'?undefined:'test · example.org',signals})),
		estimate:vi.fn((_groups:number[],_limits:object,include:boolean)=>include?'0.278':'0.125'),
		quote:vi.fn((_index:number,_limits:object,include:boolean)=>({
			allowed:!(include && mode==='size'),reason:include && mode==='size'?'size':undefined,
			requests:0,input:0,output:0,unknown:0,
		})),
		analyze:vi.fn(async(_indices:number[])=>({batches:[],stopped:'insufficient'})),
		check:vi.fn(async()=>{}),
	};
	const close=vi.fn(),finish=vi.fn(),dismiss=vi.fn();
	const start=vi.fn(async(_question:string,_invalidated:()=>void)=>({task,close,identity:'id'}));
	const {document}=dom.window;
	const component=ui.mount(ui.Panel,{target:document.body,props:{saved,start,dismiss,finish,reveal:vi.fn(),attach:vi.fn(),focus:''}});
	const flush=async()=>{for (let i=0;i<8;i++) await ui.tick();};
	await flush();
	const press=async(action:string)=>{
		const button=document.querySelector<HTMLButtonElement>('[data-mining="'+action+'"]');
		expect(button,action).toBeTruthy();button!.click();await flush();
	};
	return {task,document,dismiss,finish,close,press,flush,invalidate:()=>start.mock.calls[0]![1](),unmount:()=>ui.unmount(component)};
}

it('会话分析 - 本地扫描结束 - 不自动外发或弹窗，主动查看离线报告',async()=>{
	const {task,document,press,unmount,close}=await mountTask();
	expect(document.body.textContent).toContain('example.org');
	expect(document.querySelector('iframe,dialog')).toBeNull();
	expect(document.querySelector('[data-mining=signals]')).toBeNull();
	await press('preview');
	expect(document.querySelector('iframe')?.getAttribute('sandbox')).toBe('');
	expect(task.analyze).not.toHaveBeenCalled();
	await unmount();
	expect(close).toHaveBeenCalled();
});

const first={cluster:1,distance:0.1023,peripheral:0.6667,coverage:3,recent:2,previous:1};
const second={cluster:2,distance:0.2389,peripheral:null,coverage:2,recent:0,previous:1};
const signals:PairSignal[]=[
	{population:4,similarity:0.8531,overlap:1,sources:[first,second]},
	{population:4,similarity:0.77,overlap:null,sources:[first,{...first,distance:0,peripheral:0}]},
];

it('会话分析 - 授权统计前 - 按原文顺序展示线索，说明汇总范围和时间口径',async()=>{
	const {task,document,press,unmount}=await mountTask(undefined,signals);
	const toggle=document.querySelector<HTMLInputElement>('[data-mining=signals]');
	expect(toggle?.checked).toBe(true);
	const text=document.body.textContent!;
	for (const hint of ['其他笔记','修改时间','0.8531','重叠 1 篇','0.1023','0.6667','3 / 4','0.2389','同簇','不足 3 篇']) {
		expect(text).toContain(hint);
	}
	expect(text.indexOf('0.1023')).toBeLessThan(text.indexOf('0.2389'));
	expect(text).not.toContain('仅发送已选片段与问题');
	expect(text).not.toMatch(/null|undefined|\{\w+\}/);
	expect(task.analyze).not.toHaveBeenCalled();
	await press('analyze');
	expect(task.analyze).toHaveBeenCalledWith([0,1],{},expect.any(Function),true);
	await unmount();
});

it('会话分析 - 关闭统计 - 重新核算单次及合计金额，并按同一选择派发',async()=>{
	const {task,document,flush,press,unmount}=await mountTask(undefined,signals);
	expect(document.body.textContent).toContain('0.278');
	document.querySelector<HTMLInputElement>('[data-mining=signals]')!.click();
	await flush();
	expect(document.body.textContent).not.toContain('0.8531');
	expect(document.body.textContent).toContain('0.125');
	expect(task.quote).toHaveBeenLastCalledWith(0,{},false);
	expect(task.estimate).toHaveBeenLastCalledWith([0,1],{},false);
	await press('analyze');
	expect(task.analyze).toHaveBeenCalledWith([0,1],{},expect.any(Function),false);
	await unmount();
});

it('会话分析 - 只有原文能放进请求 - 保留统计勾选并提示手动取消，再单独授权',async()=>{
	const {task,document,flush,press,unmount}=await mountTask(undefined,signals,'size');
	const toggle=document.querySelector<HTMLInputElement>('[data-mining=signals]')!;
	const send=document.querySelector<HTMLButtonElement>('[data-mining=analyze]')!;
	expect(toggle.checked).toBe(true);
	expect(send.disabled).toBe(true);
	expect(document.body.textContent).toContain('取消勾选');
	expect(document.body.textContent).not.toContain('请减少材料');
	toggle.click();
	await flush();
	expect(document.body.textContent).not.toContain('取消勾选');
	expect(document.body.textContent).toContain('材料 甲.md');
	expect(task.analyze).not.toHaveBeenCalled();
	await press('analyze');
	expect(task.analyze).toHaveBeenCalledWith([0,1],{},expect.any(Function),false);
	await unmount();
});

it('会话分析 - 未配置模型 - 线索只供本地选材，无发送按钮或授权文案',async()=>{
	const {task,document,unmount}=await mountTask(undefined,signals,'local');
	const text=document.body.textContent!;
	expect(text).toContain('仅用于本地选材');
	expect(text).toContain('0.8531');
	expect(text).not.toContain('选择交给模型');
	expect(document.querySelector('[data-mining=signals],[data-mining=analyze]')).toBeNull();
	expect(task.analyze).not.toHaveBeenCalled();
	await unmount();
});
it('会话分析 - 取消第二组 - 只分析批准的组，报告留在原会话',async()=>{
	const {task,document,finish,press,flush}=await mountTask();
	document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1]!.click();
	await flush();
	await press('analyze');
	expect(task.analyze.mock.calls[0]?.[0]).toEqual([0]);
	expect(finish).toHaveBeenCalledOnce();
	expect(document.body.textContent).not.toContain('mining.');
	expect(document.querySelector('[data-mining=analyze]')).toBeNull();
});

it('会话分析 - 改了范围还没有重新选材 - 旧组不能授权',async()=>{
	const {document,task,flush}=await mountTask();
	const folder=document.querySelector<HTMLInputElement>('input[type=text]')!;
	folder.value='项目';
	folder.dispatchEvent(new document.defaultView!.Event('input',{bubbles:true}));
	await flush();
	document.querySelector<HTMLButtonElement>('[data-mining=analyze]')?.click();
	await flush();
	expect(task.analyze).not.toHaveBeenCalled();
});

it('会话分析 - 切出未授权预览 - 丢弃旧任务，返回时不能自动重跑',async()=>{
	const {unmount,dismiss,close}=await mountTask();
	await unmount();
	expect(close).toHaveBeenCalledOnce();
	expect(dismiss).toHaveBeenCalledOnce();
});

it('会话分析 - 切换后回看已生成报告 - 不再扫描、计费或重开预览',async()=>{
	const {task,press,unmount,dismiss,finish}=await mountTask();
	await press('analyze');
	await unmount();
	expect(dismiss).not.toHaveBeenCalled();
	expect(task.analyze).toHaveBeenCalledOnce();
	const saved=finish.mock.calls[0]![0] as {html:string;summary:string};
	const old=await mountTask(saved);
	expect(old.task.prepare).not.toHaveBeenCalled();
	expect(old.document.querySelector('[data-mining=analyze]')).toBeNull();
	await old.press('preview');
	expect(old.document.querySelector('iframe')?.srcdoc).toBe(saved.html);
	await old.unmount();
});

async function withProbe(statistics=true) {
	const panel=await mountTask(undefined,signals);
	const part=(path:string,text:string)=>({path,line:7,offset:10,text});
	const extra={
		prepareProbe:vi.fn(async()=>({
			question:'哪些项目不能照搬？',kind:'boundary',anchor:part('甲.md','发布要先核验。'),
			candidates:[part('乙.md','紧急版本例外。'),part('丙.md','试运行先走审批。')],
			withSignals:statistics,links:statistics?[{from:1,to:2,similarity:0.9512},{from:1,to:3,similarity:0.7954}]:[],
		})),
		probeQuote:vi.fn((indices:number[],include:boolean)=>({
			allowed:indices.length===1,reason:indices.length===1?undefined:'exhausted',
			requests:2,input:1000,output:200,unknown:0,cost:include?'0.442':'0.351',remaining:'0.450',
		})),
		probe:vi.fn(async(_indices:number[],_include:boolean)=>({batches:[],sentNotes:3})),
	};
	Object.assign(panel.task,extra);
	if (!statistics) {
		panel.document.querySelector<HTMLInputElement>('[data-mining=signals]')!.click();
		await panel.flush();
	}
	await panel.press('analyze');
	return {...panel,...extra};
}

it('会话追查 - 先核对选材后单独授权 - 第一次报告可导出且拒绝超额和重复派发',async()=>{
	const {document,press,flush,probe,probeQuote,finish,close,unmount}=await withProbe();
	const select=(i:number)=>document.querySelectorAll<HTMLInputElement>('[data-mining=candidate]')[i]!;
	const send=document.querySelector<HTMLButtonElement>('[data-mining=probe]')!;
	expect(document.querySelector('[data-mining=analyze],dialog,iframe')).toBeNull();
	for(const token of ['哪些项目不能照搬？','发布要先核验。','紧急版本例外。','试运行先走审批。','0.9512','0.7954','0.442','0.450','example.org','导出 HTML']) {
		expect(document.body.textContent).toContain(token);
	}
	expect(finish).not.toHaveBeenCalled();
	expect(close).not.toHaveBeenCalled();
	expect(send.disabled).toBe(true);
	send.click();
	expect(probe).not.toHaveBeenCalled();
	await press('preview');
	expect(document.querySelector('iframe')?.srcdoc).not.toContain('紧急版本例外。');
	select(0).click();await flush();
	expect(document.body.textContent).not.toContain('0.9512');
	expect(probeQuote).toHaveBeenLastCalledWith([1],true);
	await press('probe-signals');
	expect(document.body.textContent).not.toContain('0.7954');
	expect(document.body.textContent).toContain('0.351');
	select(1).click();await flush();
	expect(send.disabled).toBe(true);
	select(1).click();await flush();
	expect(send.disabled).toBe(false);
	send.click();send.click();await flush();
	expect(probe).toHaveBeenCalledExactlyOnceWith([1],false);
	expect(finish).toHaveBeenCalledOnce();
	expect(close).toHaveBeenCalledOnce();
	expect(document.body.textContent).toContain('已送检 3 篇');
	expect(document.querySelector('[data-mining=probe]')).toBeNull();
	await unmount();
});

it('会话追查 - 首轮未授权统计 - 不能新增统计，拒绝追查后只保存首轮',async()=>{
	const {document,press,finish,probe,probeQuote,close,unmount}=await withProbe(false);
	expect(document.querySelector('[data-mining=probe-signals]')).toBeNull();
	expect(probeQuote).toHaveBeenLastCalledWith([0,1],false);
	await press('preview');
	const html=document.querySelector('iframe')!.srcdoc;
	await press('keep');
	expect(finish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({html}));
	expect(close).toHaveBeenCalledOnce();
	expect(probe).not.toHaveBeenCalled();
	await unmount();
});

it('会话追查 - 原文失效 - 清除未授权的片段和报告',async()=>{
	const {document,flush,probe,invalidate,finish,unmount}=await withProbe();
	invalidate();await flush();
	expect(document.querySelector('[data-mining=probe],[data-mining=preview]')).toBeNull();
	expect(document.body.textContent).toContain('已变化');
	expect(probe).not.toHaveBeenCalled();
	expect(finish).not.toHaveBeenCalled();
	await unmount();
});

it('会话追查 - 离开会话时仍在追查 - 关闭任务并仅保留首轮报告，忽略迟到回复',async()=>{
	const {document,press,flush,task,probe,close,dismiss,unmount,finish}=await withProbe();
	let resolve!:()=>void;
	probe.mockImplementationOnce(()=>new Promise(done=>{resolve=()=>done({batches:[],sentNotes:3});}));
	document.querySelector<HTMLInputElement>('[data-mining=candidate]')!.click();await flush();
	await press('probe');
	task.quote.mockReturnValue({requests:3,input:1211,output:421,allowed:false,reason:'pending',unknown:0});
	await unmount();
	resolve();await flush();
	expect(close).toHaveBeenCalledOnce();
	expect(dismiss).not.toHaveBeenCalled();
	expect(finish).toHaveBeenCalledOnce();
	expect(finish.mock.calls[0]![0].summary).not.toContain('已送检 3 篇');
	expect(finish.mock.calls[0]![0].summary).toContain('已调用 3 次');
	expect(finish.mock.calls[0]![0].summary).toContain('已发出的请求仍可能计费');
});

it('会话追查 - 派发后取消 - 说明服务商仍可能计费，迟到结果不能替换首轮',async()=>{
	const {document,press,flush,task,probe,close,dismiss,unmount,finish}=await withProbe();
	let resolve!:()=>void;
	probe.mockImplementationOnce(()=>new Promise(done=>{resolve=()=>done({batches:[],sentNotes:3});}));
	document.querySelector<HTMLInputElement>('[data-mining=candidate]')!.click();await flush();
	await press('probe');
	task.quote.mockReturnValue({requests:3,input:1211,output:421,allowed:false,reason:'pending',unknown:0});
	expect(document.body.textContent).toContain('已发出的请求仍可能计费');
	const cancel=Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='取消')!;
	cancel.click();await flush();
	resolve();await flush();
	expect(finish).toHaveBeenCalledOnce();
	expect(document.body.textContent).not.toContain('已送检 3 篇');
	expect(document.body.textContent).toContain('已调用 3 次，累计预留或消耗 1211 输入、421 输出');
	expect(document.body.textContent).toContain('已发出的请求仍可能计费');
	expect(document.body.textContent).not.toContain('已调用 0 次');
	expect(document.querySelector('[data-mining=preview]')).not.toBeNull();
	expect(close).toHaveBeenCalledOnce();
	await unmount();
	expect(dismiss).not.toHaveBeenCalled();
});
