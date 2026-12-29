/**
 * @file tests/ui/chat/discovery-chat.test.ts
 * @description 挂载聊天视图，验证顶栏更新提示、普通技能调用、消息中的报告链接与历史来源位置
 * @module tests/ui/chat/discovery-chat
 */
import { createRequire } from 'node:module';
import { runInContext, type Context } from 'node:vm';
import { build } from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { beforeAll, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { SessionRunRegistry } from '../../../src/core/session-run-registry';
import type { AgentEvent } from '../../../src/types';
import type { PendingAttachment } from '../../../src/user-feedback/user-status';
import { skillInvokeTexts } from '../../../src/ui/chat/input/slash-commands';
import * as obsidian from '../../helpers/obsidian-mock';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
	JSDOM: new (html: string, options: object) => { window: Window & typeof globalThis; getInternalVMContext(): Context };
};

let bundle: string;
beforeAll(async () => {
	const result = await build({
		stdin: { resolveDir: process.cwd(), contents: `
			export {default as Chat} from './src/ui/chat/ChatView.svelte';
			export {mount,tick,unmount} from 'svelte';
			export {publishSettingsSnapshot} from './src/ui/settings-store';
			export {setLang} from './src/i18n';
		` },
		plugins: [esbuildSvelte({compilerOptions: {css:'injected'}})],
		conditions: ['browser', 'default'], write: false, bundle: true, format: 'iife', globalName: 'chat',
		platform: 'node', external: ['obsidian', 'mermaid'], loader: { '.css': 'empty' }, logLevel: 'silent',
	});
	bundle = result.outputFiles[0]!.text;
}, 15000);

function updateService(initial: string | null = null) {
	const unsubscribe = vi.fn();
	const version = writable(initial, () => unsubscribe);
	return { subscribe: version.subscribe, publish: version.set, openSettings: vi.fn(() => true), unsubscribe };
}

async function mountChat(options: {
	updateNotice?: ReturnType<typeof updateService>;
	enabled?: boolean;
	installed?: boolean;
	blocked?: boolean;
	legacy?: boolean;
	maxConcurrentSessions?: number;
	estimatedUsage?: (id: string) => number;
	replies?: (AgentEvent[] | AsyncIterable<AgentEvent>)[];
	history?: Map<string, { id:string; title:string; messages:{role:string;content:string}[] }>;
} = {}) {
	const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const win = dom.window;
	vi.spyOn(win.HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
	Object.assign(win, {
		require: (name: string) => name === 'obsidian' ? { ...obsidian, setIcon:vi.fn() } : name === 'mermaid' ? { initialize:vi.fn() } : require(name),
		matchMedia: () => ({matches:true}),
	});
	const ui = runInContext(bundle + '\nchat', dom.getInternalVMContext()) as {
		Chat: unknown; mount: (comp: unknown, options: object) => object;
		setLang: (lang: 'zh' | 'en') => void;
		tick: () => Promise<void>; unmount: (app: object) => Promise<void>; publishSettingsSnapshot: (settings: object) => void;
	};
	const skills = ['ordinary', ...(options.installed === false ? [] : ['knowledge-mining'])].map(name => ({
		source:'global', manifest:{name,description:name}, instructions:'操作说明',
	}));
	const settings = { chatApiBase:options.blocked ? 'https://example.invalid' : 'http://localhost:11434', chatMotionEnabled:false, chatMascotEnabled:false, chatModelMaxTokens: 100_000, maxConcurrentSessions:options.maxConcurrentSessions };
	ui.publishSettingsSnapshot(settings);
	const replies = [...(options.replies ?? [])];
	const ask = vi.fn(async function*(_id: string, _text: string, _signal: unknown, _attachments: unknown, _opts: {
		resolveReferences?: () => Promise<string | undefined>;
		onReferencesDispatched?: (estimatedTokens: number) => void;
	}): AsyncGenerator<AgentEvent> {
		yield* replies.shift() ?? [];
	});
	const activate = vi.fn();
	const appendSkillInstructions = vi.fn();
	const saved = options.legacy ? {
		id: 'prior', title: '历史来源', createdAt: 1, updatedAt: 1, messages: [],
		atlasLocations: { identity: 'saved', refs: [{ path: 'note.md', line: 12, version: 'v1' }] },
	} : null;
	const sessions = { get: async (id:string) => options.history?.get(id) ?? saved, upsert: vi.fn(), delete: vi.fn() };
	const openLinkText = vi.fn();
	const open = vi.fn((_id: string, path: string) => path.startsWith('.ratel-reports/'));
	const revealDiscovery = vi.fn();
	const matches = vi.fn(async () => true);
	const pendingAttachments$ = writable<PendingAttachment[]>([]);
	const mark = vi.fn();
	const summarize = vi.fn(async function* () { yield {text:'摘要'}; });
	const plugin = {
		updateNotice: options.updateNotice,
		sessionRuns: new SessionRunRegistry(), settings, rebuildLLM:vi.fn(),
		breadcrumbs: { mark }, llm: { chat: summarize },
		userNotice: { toast: vi.fn(), toastError: vi.fn() },
		app:{workspace:{openLinkText}, secretStorage:{getSecret:()=>null}},
		reportLinks:{open},
		vault:{revealDiscovery},
		attachments:{removeSession:vi.fn(),save:async (_id: string, image: {mimeType: string})=>({id:'saved-image', mimeType:image.mimeType})},
		persistence:{sessions,listSessionIndex:async()=>Array.from(options.history?.values() ?? []),getLastSessionId:async()=>options.history?.keys().next().value ?? saved?.id,setLastSessionId:vi.fn()},
		userStatus:{statusBar$:writable({embedding:'ready',index:'ready'}),contextUsage$:writable({usedTokens:0,maxTokens:8000}),
			pendingAttachments$,patchContextUsage:vi.fn(),clearAttachments:()=>pendingAttachments$.set([])},
		goalStore:{list:async()=>[],getSessionGoal:()=>null}, toolSessionGrants:new Set(),
		skillRegistry:{getAll:()=>skills,get:(name:string)=>skills.find(skill=>skill.manifest.name===name),
			isEnabled:(name:string)=>options.enabled!==false && skills.some(skill=>skill.manifest.name===name),activate},
		knowledgeLaunch:{matches, validDraft:async()=>true, location:async()=>saved?.atlasLocations.refs[0]},
		createContext:()=>{
			let current = '';
			return { load:async(id:string)=>{ current = id; },save:async()=>{},tokenCount:()=>options.estimatedUsage?.(current) ?? 0,
				getCompactMarkers:()=>[], appendCompactMarker:vi.fn(),
				getTranscript:()=>options.history?.get(current)?.messages ?? [], appendSkillInstructions };
		},
		ask,
	};
	const doc = win.document;
	const app = ui.mount(ui.Chat,{target:doc.body,props:{plugin}});
	const flush = async () => { await new Promise(resolve=>setImmediate(resolve)); await ui.tick(); };
	await flush();
	const input = doc.querySelector('textarea')!;
	const write = async (text:string) => {
		input.value=text;
		input.dispatchEvent(new win.Event('input',{bubbles:true}));
		await ui.tick();
	};
	const send = async (text:string) => {
		await write(text);
		input.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
		await flush();
	};
	return {doc, input, write, send, flush, ask, setLang:ui.setLang, sessionRuns:plugin.sessionRuns, matches, activate, appendSkillInstructions, open, openLinkText, revealDiscovery, sessions, pendingAttachments$,
		patchUsage: plugin.userStatus.patchContextUsage, mark, summarize, notice:plugin.userNotice,
		close:async()=>{await ui.unmount(app);win.close();}};
}

it('新版本提醒 - 空会话收到版本 - 显示可聚焦的入口，点击只打开设置，卸载取消订阅', async () => {
	const updateNotice = updateService();
	const chat = await mountChat({updateNotice});
	try {
		const header = chat.doc.querySelector('.ratel-header-left')!;
		expect(header.textContent?.trim()).toBe('');
		expect(chat.doc.querySelector('.ratel-empty-brand')?.textContent?.trim()).toBe('Ratel.');
		expect(chat.doc.querySelector('.ratel-welcome-blur')?.textContent).toBe('今天想用知识库做什么？');
		await chat.write('下一条草稿');
		chat.input.focus();
		updateNotice.publish('2.10.0');
		await chat.flush();
		expect(chat.doc.activeElement === chat.input).toBe(true);
		expect(chat.input.value).toBe('下一条草稿');
		const button = header.querySelector('button')!;
		expect(button.textContent?.trim()).toBe('2.10.0');
		expect(button.getAttribute('aria-label')).toContain('2.10.0');
		expect(chat.doc.defaultView!.getComputedStyle(button).pointerEvents).toBe('auto');
		button.focus();
		expect(chat.doc.activeElement).toBe(button);
		const tip = chat.doc.getElementById(button.getAttribute('aria-describedby')!);
		expect(tip?.textContent).toBe('发现新版本，点击前往第三方插件更新');
		button.dispatchEvent(new chat.doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await chat.flush();
		expect(tip?.hidden).toBe(true);
		expect(chat.doc.activeElement).toBe(button);
		chat.input.focus();
		button.focus();
		await chat.flush();
		expect(tip?.hidden).toBe(false);
		expect(updateNotice.openSettings).not.toHaveBeenCalled();
		button.click();
		await chat.flush();
		expect(updateNotice.openSettings).toHaveBeenCalledOnce();
		expect(chat.notice.toast).not.toHaveBeenCalled();
		expect(chat.ask).not.toHaveBeenCalled();
		expect(button.isConnected).toBe(true);
		updateNotice.publish(null);
		await chat.flush();
		expect(header.textContent?.trim()).toBe('');
	} finally { await chat.close(); }
	expect(updateNotice.unsubscribe).toHaveBeenCalledOnce();
});

it('新版本提醒 - 设置无法直达 - 保留入口并按当前语言提示手动更新路径', async () => {
	const updateNotice = updateService('3.0.1');
	updateNotice.openSettings.mockReturnValue(false);
	const chat = await mountChat({updateNotice});
	try {
		const button = chat.doc.querySelector<HTMLButtonElement>('.ratel-header-left button');
		expect(button).toBeTruthy();
		button!.click();
		expect(chat.notice.toast.mock.calls[0]?.[0]).toContain('设置 → 第三方插件 → 检查更新');
		chat.setLang('en');
		await chat.flush();
		expect(chat.doc.querySelector('.ratel-welcome-blur')?.textContent).toBe('What would you like to do with your vault today?');
		expect(button!.getAttribute('aria-label')).toContain('3.0.1');
		expect(chat.doc.querySelector('.ratel-header-left [role="tooltip"]')?.textContent).toContain('Community plugins');
		button!.click();
		expect(chat.notice.toast.mock.calls[1]?.[0]).toContain('Settings → Community plugins → Check for updates');
	} finally { await chat.close(); }
});

it('新版本提醒 - 生成中收到结果 - 保留词标、停止按钮焦点、阅读位置和任务', async () => {
	let resume!: () => void;
	async function* events(): AsyncGenerator<AgentEvent> {
		yield {type:'message.start',payload:{role:'assistant'}};
		await new Promise<void>(resolve => {resume=resolve;});
		yield {type:'message.delta',payload:{text:'生成完成'}};
	}
	const updateNotice = updateService();
	const chat = await mountChat({history:sampleHistory(), updateNotice, replies:[events()]});
	try {
		await chat.send('继续');
		// 生成时输入框被禁用，停止按钮是用户可以聚焦的操作。
		expect(chat.input.disabled).toBe(true);
		const stop = chat.doc.querySelector<HTMLButtonElement>('.ratel-stop')!;
		stop.focus();
		const messages = chat.doc.querySelector('.ratel-messages')!;
		messages.scrollTop = 42;
		updateNotice.publish('2.11.0');
		await chat.flush();
		const header = chat.doc.querySelector('.ratel-header-left')!;
		expect(header.querySelector('button')?.textContent?.trim()).toBe('2.11.0');
		expect(header.querySelector('.ratel-header-brand')?.textContent?.trim()).toBe('Ratel.');
		expect(chat.doc.activeElement === stop).toBe(true);
		expect(messages.scrollTop).toBe(42);
		expect(chat.sessionRuns.get('a').status).toBe('running');
		resume();
		await vi.waitFor(() => expect(chat.doc.body.textContent).toContain('生成完成'));
		expect(chat.ask).toHaveBeenCalledOnce();
	} finally { resume?.(); await chat.close(); }
});

it.each(['ordinary','knowledge-mining'])('选择技能 - %s - 菜单、输入框与气泡没有安装标签且点选仅填入', async name=>{
	const chat=await mountChat();
	try {
		await chat.write('/'+name);
		const option=chat.doc.querySelector<HTMLElement>('.ratel-sm-item')!;
		expect.soft(option.textContent).not.toMatch(/已安装|Installed/);
		option.click();await chat.flush();
		expect(chat.input.value).toBe('/'+name+' ');
		expect(chat.activate).not.toHaveBeenCalled();
		expect(chat.ask).not.toHaveBeenCalled();
		expect.soft(chat.doc.querySelector('.ratel-input-hl')?.textContent?.trim()).toBe('/'+name);
		await chat.send(chat.input.value);
		expect(chat.doc.querySelector('.ratel-msg-user')?.textContent?.trim()).toBe('/'+name);
		expect(chat.activate).toHaveBeenCalledWith(name);
		expect(chat.appendSkillInstructions).toHaveBeenCalledWith(name, '操作说明');
		expect(chat.ask).toHaveBeenCalledOnce();
		expect(chat.ask.mock.calls[0]![4]).toMatchObject({modelMessage: skillInvokeTexts(name).llmText});
	} finally {await chat.close();}
});

it('显式技能 - 参数超过旧限制 - 原样提交并注入技能说明', async () => {
	const chat = await mountChat();
	try {
		const text = '/knowledge-mining ' + '请比较同期反例。'.repeat(30);
		await chat.send(text);
		expect(chat.appendSkillInstructions).toHaveBeenCalledWith('knowledge-mining', '操作说明');
		expect(chat.ask.mock.calls[0]?.[1]).toBe(text);
		expect(chat.ask.mock.calls[0]![4]).not.toHaveProperty('modelMessage');
	} finally {await chat.close();}
});

it.each([{}, {installed:false}, {enabled:false}])('自然语言 - 技能状态 %j - 原样聊天并由模型决定是否用技能', async options => {
	const chat = await mountChat(options);
	try {
		await chat.send('梳理整个知识库的趋势和重要关系');
		expect(chat.ask.mock.calls[0]?.[1]).toBe('梳理整个知识库的趋势和重要关系');
		expect(chat.activate).not.toHaveBeenCalled();
		expect(chat.matches).not.toHaveBeenCalled();
		expect(chat.ask.mock.calls[0]![4]).not.toHaveProperty('onKnowledgeReady');
	} finally {await chat.close();}
});

it('发送门控 - 对话端点缺少密钥 - 按钮和回车均保留未发送的命令', async () => {
	const chat = await mountChat({blocked:true});
	try {
		const draft = '/knowledge-mining 归纳经验';
		await chat.send(draft);
		expect(chat.doc.querySelector<HTMLButtonElement>('.ratel-send')?.disabled).toBe(true);
		expect(chat.input.value).toBe(draft);
		expect(chat.ask).not.toHaveBeenCalled();
		expect(chat.matches).not.toHaveBeenCalled();
	} finally {await chat.close();}
});

it('发送技能 - 同时附带图片 - 一次提交输入和附件引用', async () => {
	const chat = await mountChat();
	try {
		chat.pendingAttachments$.set([{id:'draft', fileName:'example.png', mimeType:'image/png', base64:'YQ==', estimatedTokens:8}]);
		const text = '/knowledge-mining 结合这张图';
		await chat.send(text);
		expect(chat.ask).toHaveBeenCalledOnce();
		const call = chat.ask.mock.calls[0]!;
		expect(call[1]).toBe(text);
		expect(call[3]).toEqual([{id:'saved-image', mimeType:'image/png', estimatedTokens:8}]);
		expect(chat.activate).toHaveBeenCalledWith('knowledge-mining');
		expect(chat.doc.querySelector('.ratel-as-thumb')).toBeNull();
	} finally {await chat.close();}
});

it('技能回复 - 工具调用和报告链接 - 在消息流内展示并直接追问', async () => {
	const chat = await mountChat({replies: [[
		{type:'tool.call', payload:{name:'read_note', args:{path:'note.md'}}},
		{type:'tool.result', payload:{name:'read_note', result:{content:'观察记录'}}},
		{type:'message.delta', payload:{text:'参见[报告](.ratel-reports/brief.html)与[笔记](note.md)。'}},
	], [
		{type:'message.delta', payload:{text:'有两处反例。'}},
	]]});
	try {
		await chat.send('/knowledge-mining 重点看同期的反例');
		expect(chat.doc.querySelector('.ratel-trace-done')).toBeTruthy();
		expect(chat.doc.querySelector('[data-discovery],.ratel-knowledge-handoff')).toBeNull();
		await vi.waitFor(() => expect(chat.doc.querySelectorAll('.ratel-text-assistant a')).toHaveLength(2));
		const [report, note] = Array.from(chat.doc.querySelectorAll<HTMLAnchorElement>('.ratel-text-assistant a'));
		const session = chat.ask.mock.calls[0]![0];
		expect(chat.open).not.toHaveBeenCalled();
		report!.click();
		expect(chat.open).toHaveBeenCalledWith(session, '.ratel-reports/brief.html');
		expect(chat.openLinkText).not.toHaveBeenCalled();
		note!.click();
		expect(chat.openLinkText).toHaveBeenCalledWith('note.md', '', false);
		await chat.send('还有哪些反例？');
		expect(chat.ask.mock.calls[1]?.slice(0,2)).toEqual([session, '还有哪些反例？']);
		expect(chat.ask.mock.calls[1]![4]).not.toHaveProperty('resolveReferences', expect.any(Function));
		await vi.waitFor(() => expect(chat.doc.body.textContent).toContain('有两处反例。'));
		expect(chat.activate).toHaveBeenCalledTimes(1);
	} finally {await chat.close();}
});

it('历史会话 - 仅保存来源位置 - 可定位和移除且不发起聊天', async () => {
	const chat = await mountChat({legacy:true});
	try {
		const buttons = chat.doc.querySelectorAll<HTMLButtonElement>('.ratel-msg-assistant details button');
		expect(buttons).toHaveLength(2);
		buttons[0]!.click();
		await chat.flush();
		expect(chat.revealDiscovery).toHaveBeenCalledWith('note.md', 12);
		buttons[1]!.click();
		await chat.flush();
		expect(chat.sessions.upsert).toHaveBeenCalledWith(expect.objectContaining({id:'prior', atlasLocations:undefined}));
		expect(chat.doc.querySelector('.ratel-msg-assistant details')).toBeNull();
		expect(chat.ask).not.toHaveBeenCalled();
	} finally {await chat.close();}
});

async function switchToOtherSession(chat: Awaited<ReturnType<typeof mountChat>>) {
	const chip = chat.doc.querySelector<HTMLButtonElement>('.ratel-session-chip')!;
	chip.click();
	await chat.flush();
	chat.doc.querySelector<HTMLElement>('.ratel-session-row:not(.current)')!.click();
	await chat.flush();
	await vi.waitFor(() => expect(chip.disabled).toBe(false));
}

it('会话切换 - 工具调用跨前后台返回 - 步骤与正文均按序保留且不重发', async () => {
	const history = new Map(['a','b'].map(id => [id, {
		id, title: id, updatedAt: 1, createdAt: 1,
		messages: [{role:'user',content:'问题'+id},{role:'assistant',content:'答案'+id}],
	}]));
	let resume!: () => void;
	async function* events(): AsyncGenerator<AgentEvent> {
		history.get('a')!.messages.push({role:'user',content:'继续'});
		yield {type:'message.start',payload:{role:'assistant'}};
		yield {type:'tool.call',payload:{name:'read_evidence',args:{}}};
		await new Promise<void>(resolve => { resume = resolve; });
		yield {type:'tool.result',payload:{name:'read_evidence',result:'ok'}};
		yield {type:'message.start',payload:{role:'assistant'}};
		yield {type:'message.request',payload:{step:2,estimatedTokens:31_000}};
		yield {type:'tool.call',payload:{name:'render_report',args:{}}};
		await new Promise<void>(resolve => { resume = resolve; });
		yield {type:'tool.result',payload:{name:'render_report',result:'ok'}};
		yield {type:'message.delta',payload:{text:'报告完成'}};
	}
	const chat = await mountChat({history,replies:[events()]});
	const switchSession = () => switchToOtherSession(chat);
	const tools = () => Array.from(chat.doc.querySelectorAll('.ratel-trace-label'), n=>n.textContent);
	try {
		await chat.send('继续');
		expect(tools()).toEqual(['read_evidence']);
		await switchSession();
		expect(tools()).toEqual([]);
		await switchSession();
		expect(tools()).toEqual(['read_evidence']);
		await switchSession();
		resume();
		await chat.flush();
		expect(tools()).toEqual([]);
		// 在回放启动的同时让后台返回新结果，验证调用和结果不会乱序或重复。
		const drain = chat.sessionRuns.drainBufferedEvents.bind(chat.sessionRuns);
		vi.spyOn(chat.sessionRuns, 'drainBufferedEvents').mockImplementationOnce(id => {
			const buffered = drain(id);
			resume();
			return buffered;
		});
		await switchSession();
		expect(tools()).toEqual(['read_evidence','render_report']);
		await vi.waitFor(() => expect(chat.doc.body.textContent).toContain('报告完成'));
		expect(chat.doc.body.textContent).toContain('答案a');
		expect(chat.patchUsage).toHaveBeenCalledWith(expect.objectContaining({usedTokens:31_003,source:'streaming'}));
		expect(chat.ask).toHaveBeenCalledOnce();
	} finally { await chat.close(); }
});

it('多步工具 - 新请求重置基线 - 结束后按下一轮估算显示与压缩', async () => {
	const chat = await mountChat({replies: [[
		{type:'message.request',payload:{step:0,estimatedTokens:10_000}},
		{type:'message.delta',payload:{text:'',reasoning:'abcd'}},
		{type:'message.request',payload:{step:1,estimatedTokens:31_000}},
		{type:'message.delta',payload:{text:'done'}},
		{type:'message.end',payload:{completed:true,tokens:5000,promptTokens:96_000,completionTokens:300}},
	]]});
	try {
		await chat.send('开始');
		expect(chat.patchUsage).toHaveBeenCalledWith(expect.objectContaining({usedTokens:31_001,source:'streaming'}));
		expect(chat.patchUsage).toHaveBeenLastCalledWith(expect.objectContaining({usedTokens:5000,source:'estimate'}));
		expect(chat.mark).toHaveBeenCalledWith('compact.decide',expect.any(String),expect.stringContaining('action=none;pct=5;used=5000;'));
		expect(chat.summarize).not.toHaveBeenCalled();
	} finally { await chat.close(); }
});

function sampleHistory() {
	return new Map(['a','b'].map(id => [id, {id, title:id, createdAt:1,updatedAt:1,
		messages:Array.from({length:4}, (_,i)=>({role:i%2?'assistant':'user',content:id+'经验'+i}))}]));
}

it('后台超窗 - 失败提示与切回原因一致 - 正文和错误均只展示一次', async () => {
	const history = sampleHistory();
	let resume!: () => void;
	async function* events(): AsyncGenerator<AgentEvent> {
		history.get('a')!.messages.push({role:'user',content:'继续'});
		yield {type:'message.start',payload:{role:'assistant'}};
		await new Promise<void>(resolve => {resume=resolve;});
		yield {type:'message.delta',payload:{text:'已保存的过程'}};
		history.get('a')!.messages.push({role:'assistant',content:'已保存的过程'});
		yield {type:'error',payload:{code:'CONTEXT_BUDGET',message:'超出预算，请缩短输入'}};
		yield {type:'message.end',payload:{tokens:50_000,completed:false}};
	}
	const chat = await mountChat({history,replies:[events()]});
	try {
		await chat.send('继续');
		await switchToOtherSession(chat);
		resume();
		await chat.flush();
		expect(chat.sessionRuns.get('a').status).toBe('failed');
		expect(chat.notice.toastError).toHaveBeenCalledOnce();
		expect(chat.notice.toast).not.toHaveBeenCalled();
		expect(chat.doc.querySelector('.ratel-err-msg')).toBeNull();
		await switchToOtherSession(chat);
		expect(chat.doc.querySelectorAll('.ratel-err-msg')).toHaveLength(1);
		expect(chat.doc.querySelector('.ratel-err-msg')?.textContent).toContain('超出预算，请缩短输入');
		expect(chat.doc.body.textContent?.match(/已保存的过程/g)).toHaveLength(1);
		await switchToOtherSession(chat);
		await switchToOtherSession(chat);
		expect(chat.doc.querySelectorAll('.ratel-err-msg')).toHaveLength(1);
		expect(chat.sessionRuns.get('a').bufferedEvents).toHaveLength(1);
		expect(chat.notice.toastError).toHaveBeenCalledOnce();
		expect(chat.summarize).not.toHaveBeenCalled();
	} finally { await chat.close(); }
});

it.each(['compacting','running'])('菜单删除 - 目标会话 %s - 不删除仍会落盘的会话', async state => {
	const chat = await mountChat({history:sampleHistory()});
	try {
		if (state === 'compacting') chat.sessionRuns.markCompacting('a');
		else chat.sessionRuns.startRun('b','running',new AbortController());
		chat.doc.querySelector<HTMLButtonElement>('.ratel-session-chip')!.click();
		await chat.flush();
		const row = state === 'compacting' ? '.current' : ':not(.current)';
		chat.doc.querySelector<HTMLButtonElement>('.ratel-session-row'+row+' .ratel-session-del')!.click();
		await chat.flush();
		expect(chat.sessions.delete).not.toHaveBeenCalled();
		expect(chat.notice.toast).toHaveBeenCalledOnce();
	} finally { await chat.close(); }
});

it.each([true,false])('轮后压缩 - 下一轮占用超阈值且完成状态 %s - 仅正常结束触发', async completed => {
	const chat = await mountChat({history:sampleHistory(), replies:[[
		{type:'message.end',payload:{tokens:90_000,completed,promptTokens:6000,completionTokens:8}},
	]]});
	try {
		await chat.send('继续');
		expect(chat.summarize).toHaveBeenCalledTimes(completed ? 1 : 0);
	} finally { await chat.close(); }
});

it('首轮异常 - 上下文预算超限 - 不再请求摘要或标题', async () => {
	const history = sampleHistory();
	history.get('a')!.title = '';
	const chat = await mountChat({history, replies:[[
		{type:'error',payload:{code:'CONTEXT_OVERFLOW',message:'budget'}},
		{type:'message.end',payload:{tokens:90_000,completed:false}},
	]]});
	try {
		await chat.send('继续');
		expect(chat.summarize).not.toHaveBeenCalled();
		expect(chat.patchUsage).toHaveBeenLastCalledWith(expect.objectContaining({usedTokens:90_000,source:'estimate'}));
	} finally { await chat.close(); }
});

it('溢出压缩 - 最新用户图像已包含在落盘投影 - 不重复累加图片', async () => {
	const chat = await mountChat({history:sampleHistory(), estimatedUsage:()=>500, replies:[[
		{type:'compact.applied', payload:{sessionId:'a'}},
		{type:'message.delta',payload:{text:'done'}},
		{type:'message.end',payload:{tokens:1200,completed:true}},
	]]});
	try {
		chat.pendingAttachments$.set([{id:'draft',fileName:'pic.png',mimeType:'image/png',base64:'AA==',estimatedTokens:8}]);
		await chat.send('继续');
		expect(chat.patchUsage).toHaveBeenCalledWith(expect.objectContaining({usedTokens:501,source:'streaming'}));
	} finally { await chat.close(); }
});

it('等待位晋升 - 还未开始生成的旧会话 - 发送前按目标会话用量检查压缩', async () => {
	const chat = await mountChat({history:sampleHistory(), estimatedUsage:id => id === 'b' ? 90_000 : 0});
	try {
		chat.sessionRuns.enqueue('b','next');
		chat.sessionRuns.startRun('b','waiting',null);
		await chat.send('开始');
		await vi.waitFor(() => expect(chat.ask).toHaveBeenCalledTimes(2));
		expect(chat.mark).toHaveBeenCalledWith('compact.result','b','ok');
	} finally { await chat.close(); }
});

it('队首压缩期间名额被占 - 保留队首 - 空位恢复后只派发一次', async () => {
	let finishRun!: () => void;
	let finishSummary!: () => void;
	let compacted = false;
	async function* events(): AsyncGenerator<AgentEvent> {
		await new Promise<void>(resolve => {finishRun=resolve;});
		yield {type:'message.end',payload:{tokens:100,completed:true}};
	}
	const chat = await mountChat({history:sampleHistory(),maxConcurrentSessions:1,replies:[[],events(),[]],
		estimatedUsage:id=>id === 'b' && !compacted ? 90_000 : 0});
	chat.summarize.mockImplementation(async function* () {
		await new Promise<void>(resolve => {finishSummary=resolve;});
		compacted = true;
		yield {text:'摘要'};
	});
	try {
		const queued = chat.sessionRuns.enqueue('b','排队');
		chat.sessionRuns.startRun('b','waiting',null);
		await chat.send('开始');
		expect(chat.sessionRuns.hasCompacting('b')).toBe(true);
		await chat.send('占用名额');
		finishSummary();
		await chat.flush();
		expect(chat.ask).toHaveBeenCalledTimes(2);
		expect(chat.sessionRuns.peekQueue('b')?.id).toBe(queued.id);
		expect(chat.sessionRuns.get('b').status).toBe('waiting');
		finishRun();
		await chat.flush();
		expect(chat.ask).toHaveBeenCalledTimes(3);
		expect(chat.ask.mock.calls[2]?.slice(0,2)).toEqual(['b','排队']);
	} finally { await chat.close(); }
});

it('后台派发 - 只压缩排队消息的目标会话 - 不借用前景附件或改写可见用量', async () => {
	let resume!: () => void;
	let elevated = false;
	async function* events(): AsyncGenerator<AgentEvent> {
		yield {type:'message.start',payload:{role:'assistant'}};
		await new Promise<void>(resolve => {resume=resolve;});
		yield {type:'message.end',payload:{tokens:90_000,completed:true}};
	}
	const chat = await mountChat({history:sampleHistory(),replies:[events(),[]],
		estimatedUsage: id => id === 'a' && elevated ? 90_000 : 0});
	try {
		await chat.send('第一轮');
		chat.sessionRuns.enqueue('a','next',[{fileName:'q.png',mimeType:'image/png',base64:'AA==',estimatedTokens:7}]);
		await switchToOtherSession(chat);
		chat.pendingAttachments$.set([{id:'front',fileName:'fg.png',mimeType:'image/png',base64:'YQ==',estimatedTokens:123}]);
		chat.patchUsage.mockClear();
		elevated = true;
		resume();
		await vi.waitFor(() => expect(chat.ask).toHaveBeenCalledTimes(2));
		expect(chat.mark).toHaveBeenCalledWith('compact.result','a','ok');
		expect(chat.mark).toHaveBeenCalledWith('compact.decide','a',expect.stringContaining('used=90008;'));
		expect(chat.patchUsage).not.toHaveBeenCalled();
		expect(chat.ask.mock.calls[1]?.[3]).toEqual([{id:'saved-image',mimeType:'image/png',estimatedTokens:7}]);
	} finally { await chat.close(); }
});

it('停止生成 - 终局事件未应用 - 恢复下一轮用量且不触发自动摘要', async () => {
	let resume!: () => void;
	async function* events(): AsyncGenerator<AgentEvent> {
		yield {type:'message.delta', payload:{text:'',reasoning:'abcd'}};
		await new Promise<void>(resolve => {resume=resolve;});
		yield {type:'message.end', payload:{tokens:99_000,completed:true}};
	}
	const chat = await mountChat({replies:[events()], estimatedUsage:()=>888});
	try {
		await chat.send('开始');
		chat.doc.querySelector<HTMLButtonElement>('.ratel-stop')!.click();
		resume();
		await chat.flush();
		expect(chat.patchUsage).toHaveBeenLastCalledWith(expect.objectContaining({usedTokens:888,source:'estimate'}));
		expect(chat.summarize).not.toHaveBeenCalled();
	} finally { await chat.close(); }
});

it.each(['before','after'])('停止压缩 - %s 阶段 - 中断摘要且不继续派发', async phase => {
	const chat = await mountChat({history:sampleHistory(), estimatedUsage:()=>phase === 'before' ? 90_000 : 0,
		replies:[[{type:'message.end',payload:{tokens:90_000,completed:true}}]]});
	let resume!: () => void;
	chat.summarize.mockImplementation(async function* () {
		await new Promise<void>(resolve => {resume=resolve;});
		yield {text:'摘要'};
	});
	try {
		await chat.send('保留草稿');
		expect(chat.summarize).toHaveBeenCalledOnce();
		const stop = chat.doc.querySelector<HTMLButtonElement>('.ratel-stop');
		stop?.click();
		resume();
		await chat.flush();
		expect(stop).not.toBeNull();
		expect(chat.ask).toHaveBeenCalledTimes(phase === 'before' ? 0 : 1);
		if (phase === 'before') expect(chat.input.value).toBe('保留草稿');
		expect(chat.sessionRuns.hasCompacting('a')).toBe(false);
		expect(chat.mark).not.toHaveBeenCalledWith('compact.result','a','ok');
	} finally { await chat.close(); }
});

it('恢复会话 - 上下文管理器不可用 - 降级估算不计入旧思考过程', async () => {
	const history = new Map([['a', {id:'a',title:'a',messages:[
		{role:'user',content:'test'}, {role:'assistant',content:'done',reasoning:'abcd'.repeat(1000)},
	]}]]);
	const chat = await mountChat({history});
	try {
		expect(chat.patchUsage).toHaveBeenCalledWith(expect.objectContaining({usedTokens:2,source:'estimate'}));
	} finally { await chat.close(); }
});

it.each([true,false])('引用复核 - 真正派发 %s - 更新估值或保留未发草稿', async dispatched => {
	const chat = await mountChat({history:sampleHistory()});
	try {
		const citation = {sessionId:'a',identity:'sample',markdown:'资料片段',sources:[{path:'ref.md',version:'hash'}]};
		let verified: string | undefined;
		chat.ask.mockImplementation(async function* (_id, _text, _signal, _attachments, opts) {
			if (!opts.resolveReferences) return;
			yield {type:'message.request', payload:{step:0}};
			verified = await opts.resolveReferences();
			if (dispatched) {
				opts.onReferencesDispatched?.(17_000);
				yield {type:'message.delta',payload:{text:'done'}};
			} else {
				yield {type:'error',payload:{code:'CONTEXT_OVERFLOW',message:'budget'}};
			}
			yield {type:'message.end',payload:{tokens:800,completed:dispatched,localHandoff:dispatched ? undefined : true}};
		});
		chat.sessionRuns.enqueue('a','引用草稿',undefined,[citation]);
		await chat.send('开始');
		expect(verified).toBe(citation.markdown);
		if (dispatched) {
			expect(chat.sessionRuns.peekQueue('a')).toBeUndefined();
			expect(chat.patchUsage).toHaveBeenCalledWith(expect.objectContaining({usedTokens:17_001,source:'streaming'}));
		} else {
			expect(chat.sessionRuns.peekQueue('a')).toMatchObject({needsReview:true,text:'引用草稿',citations:[citation]});
			expect(chat.summarize).not.toHaveBeenCalled();
		}
	} finally { await chat.close(); }
});
