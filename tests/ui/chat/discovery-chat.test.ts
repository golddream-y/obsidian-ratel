/**
 * @file tests/ui/chat/discovery-chat.test.ts
 * @description 挂载聊天视图，验证普通技能调用、消息中的报告链接与历史来源位置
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
		` },
		plugins: [esbuildSvelte({compilerOptions: {css:'injected'}})],
		conditions: ['browser', 'default'], write: false, bundle: true, format: 'iife', globalName: 'chat',
		platform: 'node', external: ['obsidian', 'mermaid'], loader: { '.css': 'empty' }, logLevel: 'silent',
	});
	bundle = result.outputFiles[0]!.text;
}, 15000);

async function mountChat(options: {
	enabled?: boolean;
	installed?: boolean;
	blocked?: boolean;
	legacy?: boolean;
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
		tick: () => Promise<void>; unmount: (app: object) => Promise<void>; publishSettingsSnapshot: (settings: object) => void;
	};
	const skills = ['ordinary', ...(options.installed === false ? [] : ['knowledge-mining'])].map(name => ({
		source:'global', manifest:{name,description:name}, instructions:'操作说明',
	}));
	const settings = { chatApiBase:options.blocked ? 'https://example.invalid' : 'http://localhost:11434', chatMotionEnabled:false, chatMascotEnabled:false };
	ui.publishSettingsSnapshot(settings);
	const replies = [...(options.replies ?? [])];
	const ask = vi.fn(async function*(_id: string, _text: string, _signal: unknown, _attachments: unknown, _opts: object) {
		yield* replies.shift() ?? [];
	});
	const activate = vi.fn();
	const appendSkillInstructions = vi.fn();
	const saved = options.legacy ? {
		id: 'prior', title: '历史来源', createdAt: 1, updatedAt: 1, messages: [],
		atlasLocations: { identity: 'saved', refs: [{ path: 'note.md', line: 12, version: 'v1' }] },
	} : null;
	const sessions = { get: async (id:string) => options.history?.get(id) ?? saved, upsert: vi.fn() };
	const openLinkText = vi.fn();
	const open = vi.fn((_id: string, path: string) => path.startsWith('.ratel-reports/'));
	const revealDiscovery = vi.fn();
	const matches = vi.fn(async () => true);
	const pendingAttachments$ = writable<PendingAttachment[]>([]);
	const plugin = {
		sessionRuns: new SessionRunRegistry(), settings, rebuildLLM:vi.fn(),
		app:{workspace:{openLinkText}, secretStorage:{getSecret:()=>null}},
		reportLinks:{open},
		vault:{revealDiscovery},
		attachments:{save:async (_id: string, image: {mimeType: string})=>({id:'saved-image', mimeType:image.mimeType})},
		persistence:{sessions,listSessionIndex:async()=>Array.from(options.history?.values() ?? []),getLastSessionId:async()=>options.history?.keys().next().value ?? saved?.id,setLastSessionId:vi.fn()},
		userStatus:{statusBar$:writable({embedding:'ready',index:'ready'}),contextUsage$:writable({usedTokens:0,maxTokens:8000}),
			pendingAttachments$,patchContextUsage:vi.fn(),clearAttachments:()=>pendingAttachments$.set([])},
		goalStore:{list:async()=>[],getSessionGoal:()=>null}, toolSessionGrants:new Set(),
		skillRegistry:{getAll:()=>skills,get:(name:string)=>skills.find(skill=>skill.manifest.name===name),
			isEnabled:(name:string)=>options.enabled!==false && skills.some(skill=>skill.manifest.name===name),activate},
		knowledgeLaunch:{matches, location:async()=>saved?.atlasLocations.refs[0]},
		createContext:()=>{
			let current = '';
			return { load:async(id:string)=>{ current = id; },save:async()=>{},tokenCount:()=>0,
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
	return {doc, input, write, send, flush, ask, sessionRuns:plugin.sessionRuns, matches, activate, appendSkillInstructions, open, openLinkText, revealDiscovery, sessions, pendingAttachments$,
		close:async()=>{await ui.unmount(app);win.close();}};
}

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
		expect(call[3]).toEqual([{id:'saved-image', mimeType:'image/png'}]);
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
		yield {type:'tool.call',payload:{name:'render_report',args:{}}};
		await new Promise<void>(resolve => { resume = resolve; });
		yield {type:'tool.result',payload:{name:'render_report',result:'ok'}};
		yield {type:'message.delta',payload:{text:'报告完成'}};
	}
	const chat = await mountChat({history,replies:[events()]});
	const switchSession = async () => {
		const chip = chat.doc.querySelector<HTMLButtonElement>('.ratel-session-chip')!;
		chip.click();
		await chat.flush();
		chat.doc.querySelector<HTMLElement>('.ratel-session-row:not(.current)')!.click();
		await chat.flush();
		await vi.waitFor(() => expect(chip.disabled).toBe(false));
	};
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
		expect(chat.ask).toHaveBeenCalledOnce();
	} finally { await chat.close(); }
});
