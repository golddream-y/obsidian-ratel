import { describe, it, expect, vi } from 'vitest';
import { agentLoop } from '../../src/core/agent-loop';
import { ContextManager } from '../../src/core/context-manager';
import { ToolRegistry, type Tool } from '../../src/core/tool-registry';
import { HookRegistry } from '../../src/core/hooks';
import type { LLMClient, ChatRequest, ChatDelta, ToolCall } from '../../src/ports/llm';
import type { Persistence, Session } from '../../src/ports/persistence';
import type { AgentEvent } from '../../src/types';
import { tNow } from '../../src/i18n';

function createMockPersistence(sessions: Map<string, Session> = new Map()): Persistence {
	return {
		sessions: {
			get: async (id: string) => sessions.get(id) ?? null,
			upsert: async (session: Session) => { sessions.set(session.id, session); },
			list: async () => [],
			delete: async () => {},
		},
		notes: {
			get: async () => null,
			upsert: async () => {},
			listByPath: async () => [],
			delete: async () => {},
		},
		hooks: {
			append: async () => {},
			list: async () => [],
		},
		getLastSessionId: async () => null,
		setLastSessionId: async () => {},
		listSessionIndex: async () => [],
	};
}

function createMockLLM(responses: ChatDelta[][]): LLMClient {
	let callIndex = 0;
	return {
		async *chat(_req: ChatRequest): AsyncIterable<ChatDelta> {
			const response = responses[callIndex++] ?? [];
			for (const delta of response) {
				yield delta;
			}
		},
		supportsImages: false,
		countTokens: () => 10,
	};
}

describe('普通技能复用本轮工具', () => {
	async function run(skill:string, valid=true, mode = '') {
		const onBreadcrumb = vi.fn();
		const sessions = new Map<string, Session>();
		const ctx = new ContextManager(createMockPersistence(sessions), undefined, 8000);
		const tools = new ToolRegistry();
		const permission = vi.fn(async (call: ToolCall) => {
			if (mode === 'deny' && call.name === 'sample') throw new Error('拒绝 ' + call.args.path);
		});
		const hooks = new HookRegistry();
		const activate = vi.fn(async () => 'ok');
		tools.register({definition:{name:'activate_skill',description:'',parameters:{}},execute:activate});
		const execute = vi.fn(async()=>{
			if (mode === 'long') await new Promise(resolve=>setTimeout(resolve, 61_000));
			return {text:'受限摘录'};
		});
		const scope = {
			tools:[{timeoutMs:300_000,definition:{name:'sample',description:'',parameters:{}},readOnly:true,execute}],
			check:vi.fn(async()=>valid), close:vi.fn(),
		};
		const llm = createMockLLM([
			[{text:'',toolCall:{id:'a',name:'activate_skill',args:{name:skill}}},{text:'',finishReason:'tool_calls'}],
			[{text:'',toolCall:{id:'b',name:'sample',args:{article:'报告原稿',path:'../私密'}}},{text:'',finishReason:'tool_calls'}],
			[{text:'依据已经核实。'.repeat(35),finishReason:'stop'}],
		]);
		const realChat = llm.chat;
		const chat=vi.spyOn(llm,'chat').mockImplementation(req=>{
			if (mode === 'echo' && req.singleAttempt) throw new Error('HTTP 400: 受限摘录');
			return realChat(req);
		});
		const events:AgentEvent[]=[];
		for await(const event of agentLoop({sessionId:'s',message:'/'+skill,onBreadcrumb},ctx,llm,tools,hooks,
			undefined,undefined,permission,undefined,undefined,undefined,undefined,scope)) events.push(event);
		return {onBreadcrumb,scope,events,permission,activate,execute,chat,tools,saved:sessions.get('s'),ctx};
	}
	it.each(['deny','echo'])('拒绝和端点回显不留临时材料 %s',async mode=>{
		const {events,onBreadcrumb,saved}=await run('review-practice',true,mode);
		expect(events.some(e=>e.type==='error')).toBe(true);
		expect(JSON.stringify(onBreadcrumb.mock.calls)).not.toContain('私密');
		expect(JSON.stringify({events,saved})).not.toMatch(/受限摘录|报告原稿|私密/u);
	});
	it('长扫描可以超过普通工具的等待时间，仍由本轮模型继续',async()=>{
		vi.useFakeTimers();
		try {
			const result=run('review-practice',true,'long');
			await vi.advanceTimersByTimeAsync(62_000);
			const {events,chat}=await result;
			expect(events.filter(e=>e.type==='error')).toEqual([]);
			expect(JSON.stringify(chat.mock.calls[2]![0].messages)).toContain('受限摘录');
		} finally { vi.useRealTimers(); }
	});
	it.each(['knowledge-mining','review-practice'])('激活 %s 后仍由同一模型取证并回复，通用权限生效且材料仅本轮可见',async name=>{
		const {activate,execute,chat,permission,tools,saved,ctx,events}=await run(name);
		expect(JSON.stringify(events)).not.toMatch(/受限摘录|报告原稿/u);
		expect(activate).toHaveBeenCalledOnce();
		expect(execute).toHaveBeenCalledOnce();
		expect(permission.mock.calls.map(([tc])=>tc.name)).toEqual(['activate_skill','sample']);
		expect(chat).toHaveBeenCalledTimes(3);
		expect(chat.mock.calls[2]![0].singleAttempt).toBe(true);
		expect(JSON.stringify(chat.mock.calls[2]![0].messages)).toContain('受限摘录');
		expect(JSON.stringify(chat.mock.calls[2]![0].messages)).toContain('报告原稿');
		expect(JSON.stringify(saved)).not.toMatch(/受限摘录|报告原稿/u);
		expect(JSON.stringify(ctx.toMessages())).not.toMatch(/受限摘录|报告原稿/u);
		expect(tools.definitions().map(t=>t.name)).toEqual(['activate_skill']);
		expect(JSON.stringify(saved)).toContain('依据已经核实');
	});
	it('取证后权限失效 - 禁止下一次模型请求',async()=>{
		const {chat,events}=await run('review-practice',false);
		expect(chat).toHaveBeenCalledTimes(2);
		expect(events.some(e=>e.type==='error')).toBe(true);
	});
});

describe('agentLoop', () => {
	it('yields message events for a simple response', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([
			[
				{ text: 'Hello' },
				{ text: ' world' },
			],
		]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		expect(events.some((e) => e.type === 'message.start')).toBe(true);
		expect(events.filter((e) => e.type === 'message.delta')).toHaveLength(2);
		expect(events.some((e) => e.type === 'message.end')).toBe(true);
	});

	it('yields message.request after message.start and before the first delta', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([[{ text: 'Hello' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		const startAt = events.findIndex((e) => e.type === 'message.start');
		const requestAt = events.findIndex((e) => e.type === 'message.request');
		const firstDeltaAt = events.findIndex((e) => e.type === 'message.delta');
		expect(events.some((e) => e.type === 'message.request')).toBe(true);
		expect(startAt).toBeLessThan(requestAt);
		expect(requestAt).toBeLessThan(firstDeltaAt);
	});

	it('yields one message.request per step (matches message.start count)', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const toolCall: ToolCall = { id: 'call_1', name: 'read_note', args: { path: 'test.md' } };
		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: 'The note says hello' }],
		]);
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read a note', parameters: {} },
			execute: async () => 'Content of test.md',
		});
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Read test.md' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		const requests = events.filter((e) => e.type === 'message.request');
		const starts = events.filter((e) => e.type === 'message.start');
		expect(requests.length).toBeGreaterThanOrEqual(2);
		expect(requests.length).toBe(starts.length);
		// 每个 step 的请求都排在该 step 的 message.start 之后
		for (const request of requests) {
			const idx = events.indexOf(request);
			const prevStart = events.slice(0, idx).reverse().find((e) => e.type === 'message.start');
			expect(prevStart).toBeDefined();
		}
	});

	it('handles tool call and continues loop', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'read_note',
			args: { path: 'test.md' },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: 'The note says hello' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read a note', parameters: {} },
			execute: async () => 'Content of test.md',
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Read test.md' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		expect(events.some((e) => e.type === 'tool.call')).toBe(true);
		expect(events.some((e) => e.type === 'tool.result')).toBe(true);
		expect(events.some((e) => e.type === 'message.end')).toBe(true);
	});

	it('respects MAX_STEPS limit - 默认 50 步上限 - 不无限循环', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const infiniteToolCall: ToolCall = {
			id: 'call_loop',
			name: 'read_note',
			args: { path: 'loop.md' },
		};

		// 关键路径:提供 60 轮响应(超过默认 50 步),验证循环不会无限执行
		const llm = createMockLLM(
			Array(60).fill([{ text: '', toolCall: infiniteToolCall }]),
		);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read', parameters: {} },
			execute: async () => 'content',
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Loop test' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		const toolCallCount = events.filter((e) => e.type === 'tool.call').length;
		expect(toolCallCount).toBeLessThanOrEqual(50);
		expect(events.some((e) => e.type === 'error' && e.payload.code === 'LLM_ERROR')).toBe(false);
		expect(events.some((e) => e.type === 'message.delta' && e.payload.text.includes('这一轮步数用完了'))).toBe(true);
	});

	it('maxSteps 可配置 - 传入 5 - 5 步后强制停止', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const infiniteToolCall: ToolCall = {
			id: 'call_loop',
			name: 'read_note',
			args: { path: 'loop.md' },
		};

		const llm = createMockLLM(
			Array(20).fill([{ text: '', toolCall: infiniteToolCall }]),
		);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read', parameters: {} },
			execute: async () => 'content',
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Loop test' },
			ctx,
			llm,
			tools,
			hooks,
			undefined,       // signal
			undefined,       // intentClassifier
			undefined,       // toolPermissionCheck
			5,               // maxSteps = 5
		)) {
			events.push(event);
		}

		const toolCallCount = events.filter((e) => e.type === 'tool.call').length;
		expect(events.find((event) => event.type === 'message.end')?.payload.completed).toBe(false);
		expect(toolCallCount).toBeLessThanOrEqual(5);
		expect(events.some((e) => e.type === 'error' && e.payload.code === 'LLM_ERROR')).toBe(false);
		expect(events.some((e) => e.type === 'message.delta' && e.payload.text.includes('这一轮步数用完了'))).toBe(true);
	});

	it('saves session after completion', async () => {
		const sessions = new Map<string, Session>();
		const persistence = createMockPersistence(sessions);
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([[{ text: 'Done' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		for await (const _ of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			// consume
		}

		expect(sessions.has('s1')).toBe(true);
	});

	it('fires pre-tool-use and post-tool-use for readOnly tools', async () => {
		const hooks = new HookRegistry();
		const hookCalls: string[] = [];
		hooks.register('pre-tool-use', async () => { hookCalls.push('pre-tool-use'); });
		hooks.register('post-tool-use', async () => { hookCalls.push('post-tool-use'); });

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_only_tool', description: 'test', parameters: { type: 'object', properties: {} } },
			execute: async () => 'result',
			readOnly: true,
		});

		const llm = createMockLLM([
			[{ text: '', toolCall: { id: 'tc1', name: 'read_only_tool', args: {} } }],
			[{ text: 'Done' }],
		]);

		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		for await (const _ of agentLoop({ sessionId: 'test', message: 'hi' }, ctx, llm, tools, hooks)) {
			// consume
		}

		expect(hookCalls).toEqual(['pre-tool-use', 'post-tool-use']);
	});

	it('fires pre-tool-use and post-tool-use for write tools', async () => {
		const hooks = new HookRegistry();
		const hookCalls: string[] = [];
		hooks.register('pre-tool-use', async () => { hookCalls.push('pre-tool-use'); });
		hooks.register('post-tool-use', async () => { hookCalls.push('post-tool-use'); });

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'write_tool', description: 'test', parameters: { type: 'object', properties: {} } },
			execute: async () => 'result',
			readOnly: false,
		});

		const llm = createMockLLM([
			[{ text: '', toolCall: { id: 'tc1', name: 'write_tool', args: {} } }],
			[{ text: 'Done' }],
		]);

		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		for await (const _ of agentLoop({ sessionId: 'test', message: 'hi' }, ctx, llm, tools, hooks)) {
			// consume
		}

		expect(hookCalls).toEqual(['pre-tool-use', 'post-tool-use']);
	});

	it('pre-tool-use deny - 写入 session 错误并继续循环', async () => {
		const hooks = new HookRegistry();
		hooks.register('pre-tool-use', async () => ({ allow: false, reason: 'blocked by policy' }));

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'write_tool', description: 'test', parameters: {} },
			execute: async () => 'should not run',
			readOnly: false,
		});

		const llm = createMockLLM([
			[{ text: '', toolCall: { id: 'tc1', name: 'write_tool', args: { path: 'a.md' } } }],
			[{ text: 'Understood' }],
		]);

		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 'test', message: 'hi' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		expect(events.some((e) => e.type === 'error' && e.payload.code === 'TOOL_DENIED')).toBe(true);
		expect(events.some((e) => e.type === 'tool.result')).toBe(false);
	});

	it('handles tool execution error gracefully', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'read_note',
			args: { path: 'missing.md' },
		};

		// First LLM response: tool call, second: final answer
		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: 'Sorry, I could not find that note.' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read a note', parameters: {} },
			execute: async () => { throw new Error('File not found: missing.md'); },
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Read missing.md' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		// Should have error event but continue the loop
		expect(events.some((e) => e.type === 'error')).toBe(true);
		// Should still have tool.call and tool.result
		expect(events.some((e) => e.type === 'tool.call')).toBe(true);
		expect(events.some((e) => e.type === 'tool.result')).toBe(true);
		// Should still end normally
		expect(events.some((e) => e.type === 'message.end')).toBe(true);
	});

	it('saves session when LLM stream errors mid-way', async () => {
		const saveSpy = vi.fn();
		const mockPersistence = {
			sessions: {
				get: vi.fn().mockResolvedValue(null),
				upsert: saveSpy,
			},
		} as unknown as Persistence;
		const ctx = new ContextManager(mockPersistence, undefined, 8000);

		const llm = {
			chat: vi.fn().mockImplementation(async function* () {
				yield { text: 'Partial ' };
				yield { text: 'response' };
				throw new Error('Network error');
			}),
			countTokens: vi.fn().mockReturnValue(0),
		};

		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const events: string[] = [];
		for await (const e of agentLoop({ sessionId: 's1', message: 'hi' }, ctx, llm as unknown as LLMClient, tools, hooks)) {
			events.push(e.type);
		}

		// Should yield error event and still save session
		expect(events).toContain('error');
		expect(saveSpy).toHaveBeenCalled();
	});

	it('handles multiple rounds of tool calls (2+ steps)', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCallCount = { count: 0 };
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'counter', description: '', parameters: { type: 'object', properties: {} } },
			execute: async () => {
				toolCallCount.count++;
				return `result-${toolCallCount.count}`;
			},
			readOnly: true,
		});

		let callCount = 0;
		const llm = {
			chat: vi.fn().mockImplementation(async function* () {
				callCount++;
				if (callCount <= 2) {
					yield { text: 'Calling tool', toolCall: { id: 'tc1', name: 'counter', args: {} } };
				} else {
					yield { text: 'Done' };
				}
			}),
			countTokens: vi.fn().mockReturnValue(0),
		};

		const hooks = new HookRegistry();
		for await (const _ of agentLoop({ sessionId: 's1', message: 'hi' }, ctx, llm as unknown as LLMClient, tools, hooks)) {
			// drain
			void _;
		}

		// Verify multiple tool calls happened (truly tests multi-round)
		expect(toolCallCount.count).toBeGreaterThanOrEqual(2);
	});

	// ==================== 取消机制 ====================

	it('取消 - signal 已 abort - 不调意图分类器也不调 LLM', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		let llmCalls = 0;
		const llm: LLMClient = {
			async *chat(): AsyncIterable<ChatDelta> {
				llmCalls += 1;
				yield { text: 'should not reach' };
			},
			supportsImages: false,
			countTokens: () => 10,
		};
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		const intentClassifier = vi.fn().mockResolvedValue('rag' as const);
		const controller = new AbortController();
		controller.abort();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
			controller.signal,
			intentClassifier,
		)) {
			events.push(event);
		}

		expect(intentClassifier).not.toHaveBeenCalled();
		expect(llmCalls).toBe(0);
		expect(events.some((e) => e.type === 'error' && e.payload.code === 'CANCELLED')).toBe(true);
		expect(events.some((e) => e.type === 'message.end')).toBe(true);
	});

	it('取消 - signal 已 abort - 不调 LLM,直接 yield error + message.end', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([[{ text: 'should not reach' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const controller = new AbortController();
		controller.abort();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
			controller.signal,
		)) {
			events.push(event);
		}

		// 关键路径:signal 已 abort,第一轮就退出,不产生 message.delta
		expect(events.filter((e) => e.type === 'message.delta')).toHaveLength(0);
		expect(events.some((e) => e.type === 'error' && e.payload.code === 'CANCELLED')).toBe(true);
		// finally 块仍执行
		expect(events.some((e) => e.type === 'message.end')).toBe(true);
	});

	it('取消 - 流式输出期间 abort - 保留已收到文本,yield error + message.end', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const controller = new AbortController();
		const llm: LLMClient = {
			async *chat(): AsyncIterable<ChatDelta> {
				yield { text: 'Partial ' };
				// 关键路径:第二个 delta 前触发取消
				controller.abort();
				yield { text: 'response' };
			},
			supportsImages: false,
			countTokens: () => 10,
		};

		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
			controller.signal,
		)) {
			events.push(event);
		}

		// 关键路径:至少收到第一个 delta,取消后不再有更多 delta
		const deltas = events.filter((e) => e.type === 'message.delta');
		expect(deltas.length).toBeGreaterThanOrEqual(1);
		expect(events.some((e) => e.type === 'error' && e.payload.code === 'CANCELLED')).toBe(true);
		expect(events.find((event) => event.type === 'message.end')?.payload.completed).toBe(false);
	});

	it('取消 - 第一个工具内 abort - 不执行后续工具也不进下一轮 LLM', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const controller = new AbortController();
		let secondRuns = 0;
		let llmCalls = 0;
		const llm: LLMClient = {
			supportsImages: false,
			async *chat(): AsyncIterable<ChatDelta> {
				llmCalls += 1;
				if (llmCalls === 1) {
					yield { text: '', toolCall: { id: 'a', name: 'first', args: {} } };
					yield { text: '', toolCall: { id: 'b', name: 'second', args: {} } };
					return;
				}
				yield { text: 'should not reach' };
			},
			countTokens: () => 10,
		};
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'first', description: '', parameters: {} },
			execute: async () => {
				controller.abort();
				return '1';
			},
		});
		tools.register({
			definition: { name: 'second', description: '', parameters: {} },
			execute: async () => {
				secondRuns += 1;
				return '2';
			},
		});
		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			new HookRegistry(),
			controller.signal,
		)) {
			events.push(event);
		}
		expect(secondRuns).toBe(0);
		expect(llmCalls).toBe(1);
		expect(events.some((e) => e.type === 'error' && e.payload.code === 'CANCELLED')).toBe(true);
	});

	it('取消 - 仍保存 session', async () => {
		const sessions = new Map<string, Session>();
		const persistence = createMockPersistence(sessions);
		const ctx = new ContextManager(persistence, undefined, 8000);

		const controller = new AbortController();
		const llm: LLMClient = {
			async *chat(): AsyncIterable<ChatDelta> {
				yield { text: 'Hello' };
				controller.abort();
			},
			supportsImages: false,
			countTokens: () => 10,
		};

		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		for await (const _ of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
			controller.signal,
		)) {
			void _;
		}

		// 关键路径:取消后 finally 块仍执行 save()
		expect(sessions.has('s1')).toBe(true);
	});

	// ==================== W3: 意图分类 + search.result 事件 ====================

	it('agentLoop - 注入 intentClassifier - 调用分类器并按意图选提示词', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		// 关键路径:LLM 第二轮调用用于真实 chat,第一轮被意图分类器消费
		const chatSpy = vi.fn();
		const llm: LLMClient = {
			async *chat(req: ChatRequest): AsyncIterable<ChatDelta> {
				chatSpy(req);
				// 关键路径:第一次调用是意图分类(maxTokens=5),第二次是真实回复
				if (req.options?.maxTokens === 5) {
					yield { text: 'rag' };
					return;
				}
				yield { text: '回答' };
			},
			supportsImages: false,
			countTokens: () => 10,
		};
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		const intentClassifier = vi.fn().mockResolvedValue('rag' as const);

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: '我的笔记有什么' },
			ctx,
			llm,
			tools,
			hooks,
			undefined,
			intentClassifier,
		)) {
			events.push(event);
		}

		// 关键路径:意图分类器被调用,参数是用户消息
		expect(intentClassifier).toHaveBeenCalledWith('我的笔记有什么');
		// 关键路径:第二次 chat 调用的 messages[0] 应是 RAG_PROMPT(含 search_vault)
		const realChatCall = chatSpy.mock.calls.find(([{ options }]) => !options?.maxTokens || options.maxTokens !== 5);
		const realMessages = realChatCall?.[0]?.messages;
		expect(realMessages?.[0]?.content).toContain('search_vault');
	});

	it('agentLoop - 无 intentClassifier - 不调分类,默认 direct 提示词', async () => {
		// 关键路径:向后兼容,老调用方不传 intentClassifier 仍能工作
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([[{ text: 'hi' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		// 关键路径:无 search.result 事件(没有调 search_vault)
		expect(events.some((e) => e.type === 'search.result')).toBe(false);
	});

	it('agentLoop - search_vault 返回后发 search.result 事件', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: '技术栈', topK: 3 },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: '根据 [1] 的内容...' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => [
				{ docId: 'notes/a.md#chunk-0', score: 0.9, metadata: { path: 'notes/a.md', chunkIndex: 0 }, index: 1 },
				{ docId: 'notes/b.md#chunk-0', score: 0.8, metadata: { path: 'notes/b.md', chunkIndex: 0 }, index: 2 },
			],
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: '查技术栈' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		// 关键路径:search.result 事件被发出
		const searchResultEvent = events.find((e) => e.type === 'search.result');
		expect(searchResultEvent).toBeDefined();
		if (searchResultEvent?.type === 'search.result') {
			expect(searchResultEvent.payload.results).toHaveLength(2);
			// 关键路径:path 从 metadata.path 提取,扁平结构(不嵌套 metadata)
			expect(searchResultEvent.payload.results[0]).toEqual({
				docId: 'notes/a.md#chunk-0',
				score: 0.9,
				path: 'notes/a.md',
				index: 1,
			});
		}
	});

	it('agentLoop - intentClassifier 抛错 - 静默降级 rag,主流程不中断', async () => {
		// 关键路径:自定义分类器抛错时,agentLoop 应降级 rag 且不向上抛(遵守 @throws 契约)
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([[{ text: '回答' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		const throwingClassifier = vi.fn().mockRejectedValue(new Error('classifier down'));

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'hi' },
			ctx,
			llm,
			tools,
			hooks,
			undefined,
			throwingClassifier,
		)) {
			events.push(event);
		}

		// 关键路径:分类器被调用但抛错,主流程不中断
		expect(throwingClassifier).toHaveBeenCalledWith('hi');
		expect(events.some((e) => e.type === 'message.end')).toBe(true);
		// 关键路径:无 error 事件(降级是静默的,与 classifyIntent 自身行为一致)
		expect(events.some((e) => e.type === 'error')).toBe(false);
	});

	// ==================== W4: search.result reranked 字段 ====================

	it('agentLoop - search_vault 结果含 reranked=true - search.result 事件带 reranked=true', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: '技术栈', topK: 3 },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: '根据 [1] 的内容...' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => [
				{ docId: 'notes/a.md#chunk-0', score: 0.9, metadata: { path: 'notes/a.md', chunkIndex: 0 }, index: 1, reranked: true },
			],
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: '查技术栈' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		// 关键路径:search.result 事件 payload 含 reranked=true
		const searchResultEvent = events.find((e) => e.type === 'search.result');
		expect(searchResultEvent).toBeDefined();
		if (searchResultEvent?.type === 'search.result') {
			expect(searchResultEvent.payload.reranked).toBe(true);
		}
	});

	it('agentLoop - search_vault 结果 reranked=false - search.result 事件带 reranked=false', async () => {
		// 关键路径:无 Reranker 时 reranked=false,ChatView 不显示精排标记
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: '技术栈' },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: '结果' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => [
				{ docId: 'notes/a.md#chunk-0', score: 0.9, metadata: { path: 'notes/a.md', chunkIndex: 0 }, index: 1, reranked: false },
			],
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: '查' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		const searchResultEvent = events.find((e) => e.type === 'search.result');
		// 关键路径:先确认事件确实发射,避免 if 跳过导致空过测试
		expect(searchResultEvent).toBeDefined();
		if (searchResultEvent?.type === 'search.result') {
			expect(searchResultEvent.payload.reranked).toBe(false);
		}
	});

	it('agentLoop - search_vault 结果无 reranked 字段 - search.result 降级 reranked=false', async () => {
		// 关键路径:W3 旧 mock 不带 reranked 字段,W4 agent-loop 应降级为 false
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: '技术栈' },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: '结果' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => [
				{ docId: 'notes/a.md#chunk-0', score: 0.9, metadata: { path: 'notes/a.md', chunkIndex: 0 }, index: 1 },
			],
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: '查' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		const searchResultEvent = events.find((e) => e.type === 'search.result');
		// 关键路径:先确认事件确实发射,避免 if 跳过导致空过测试
		expect(searchResultEvent).toBeDefined();
		if (searchResultEvent?.type === 'search.result') {
			// 关键路径:无 reranked 字段时降级为 false
			expect(searchResultEvent.payload.reranked).toBe(false);
		}
	});

	it('agentLoop - search_vault 结果混合 reranked - search.result 事件带 reranked=true', async () => {
		// 关键路径:部分结果 reranked=true、部分 false → 事件级 reranked=true(any 语义)
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: '技术栈' },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: '结果' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => [
				{ docId: 'notes/a.md#chunk-0', score: 0.9, metadata: { path: 'notes/a.md', chunkIndex: 0 }, index: 1, reranked: true },
				{ docId: 'notes/b.md#chunk-0', score: 0.8, metadata: { path: 'notes/b.md', chunkIndex: 0 }, index: 2, reranked: false },
			],
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: '查' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		const searchResultEvent = events.find((e) => e.type === 'search.result');
		expect(searchResultEvent).toBeDefined();
		if (searchResultEvent?.type === 'search.result') {
			// 关键路径:任一结果 reranked=true 即事件级 reranked=true
			expect(searchResultEvent.payload.reranked).toBe(true);
		}
	});

	it('agentLoop - search_vault 成功 - 调用 replaceSearchIndexBlock', async () => {
		const spy = vi.spyOn(ContextManager.prototype, 'replaceSearchIndexBlock');
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: '技术栈', topK: 3 },
		};

		const llm = createMockLLM([
			[{ text: '', toolCall }],
			[{ text: '根据 [1] 的内容...' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => [
				{ docId: 'notes/a.md#chunk-0', score: 0.9, metadata: { path: 'notes/a.md', chunkIndex: 0 }, index: 1 },
				{ docId: 'notes/b.md#chunk-0', score: 0.8, metadata: { path: 'notes/b.md', chunkIndex: 0 }, index: 2 },
			],
		});

		const hooks = new HookRegistry();
		for await (const _event of agentLoop(
			{ sessionId: 's1', message: '查技术栈' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			/* drain */
		}

		expect(spy).toHaveBeenCalled();
		const arg = spy.mock.calls[0]?.[0] as Array<{ path: string; index?: number; content?: string }>;
		expect(arg.map((r) => r.path)).toEqual(['notes/a.md', 'notes/b.md']);
		expect(arg.map((r) => r.index)).toEqual([1, 2]);
		expect(arg.every((r) => r.content === '')).toBe(true);
		spy.mockRestore();
	});

	it('agentLoop - search_vault 二次空结果 - 清空注入并 yield 空 search.result', async () => {
		const spy = vi.spyOn(ContextManager.prototype, 'replaceSearchIndexBlock');
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);

		const call1: ToolCall = {
			id: 'call_1',
			name: 'search_vault',
			args: { query: 'a', topK: 3 },
		};
		const call2: ToolCall = {
			id: 'call_2',
			name: 'search_vault',
			args: { query: 'b', topK: 3 },
		};

		let searchRound = 0;
		const llm = createMockLLM([
			[{ text: '', toolCall: call1 }],
			[{ text: '', toolCall: call2 }],
			[{ text: '无结果' }],
		]);

		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'search_vault', description: 'search', parameters: {} },
			readOnly: true,
			execute: async () => {
				searchRound += 1;
				if (searchRound === 1) {
					return [
						{
							docId: 'notes/a.md#chunk-0',
							score: 0.9,
							metadata: { path: 'notes/a.md', chunkIndex: 0 },
							index: 1,
						},
					];
				}
				return [];
			},
		});

		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: '查两次' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
		const lastArg = spy.mock.calls[spy.mock.calls.length - 1]?.[0] as unknown[];
		expect(lastArg).toEqual([]);

		const searchEvents = events.filter((e) => e.type === 'search.result');
		const lastSearch = searchEvents[searchEvents.length - 1];
		expect(lastSearch?.type).toBe('search.result');
		if (lastSearch?.type === 'search.result') {
			expect(lastSearch.payload.results).toEqual([]);
		}

		const searchInject = ctx
			.toMessages()
			.filter((m) => m.role === 'system' && m.content.includes('知识库检索结果'))
			.map((m) => m.content)
			.join('\n');
		expect(searchInject).not.toContain('notes/a.md');
		spy.mockRestore();
	});

	// ==================== W5: 透传 reasoning / usage ====================

	it('passes reasoning deltas through as message.delta.reasoning', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([
			[
				{ text: '', reasoning: '思考中' },
				{ text: '答案' },
			],
		]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' }, ctx, llm, tools, hooks,
		)) {
			events.push(event);
		}

		const reasoningDeltas = events.filter(
			(e): e is Extract<AgentEvent, { type: 'message.delta' }> =>
				e.type === 'message.delta' && 'reasoning' in e.payload && !!e.payload.reasoning,
		);
		expect(reasoningDeltas).toHaveLength(1);
		expect(reasoningDeltas[0]!.payload.reasoning).toBe('思考中');
	});

	it('工具轮 - 累积 reasoning - 写入 session assistant 消息', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const toolCall: ToolCall = {
			id: 'call_1',
			name: 'list_files',
			args: { path: 'Guides' },
		};
		const llm = createMockLLM([
			[
				{ text: '', reasoning: '先看目录' },
				{ text: '', toolCall },
			],
			[{ text: '有 3 篇' }],
		]);
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'list_files', description: 'list', parameters: { type: 'object', properties: {} } },
			execute: async () => ({ files: [] }),
		});
		const hooks = new HookRegistry();

		for await (const _ of agentLoop(
			{ sessionId: 's1', message: '有哪些文档' }, ctx, llm, tools, hooks,
		)) { /* drain */ }

		const session = await persistence.sessions.get('s1');
		expect(session).not.toBeNull();
		const assistantWithTool = session!.messages.find(
			(m) => m.role === 'assistant' && m.toolCallId === 'call_1',
		);
		expect(assistantWithTool?.reasoning).toBe('先看目录');
	});

	it('passes usage through to message.end', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([
			[
				{ text: 'normal answer '.repeat(20) },
				{ text: '', usage: { promptTokens: 10, completionTokens: 5 } },
			],
		]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' }, ctx, llm, tools, hooks,
		)) {
			events.push(event);
		}

		const endEvent = events.find((e) => e.type === 'message.end') as
			Extract<AgentEvent, { type: 'message.end' }> | undefined;
		expect(endEvent).toBeDefined();
		expect(endEvent!.payload.promptTokens).toBe(10);
		expect(endEvent!.payload.completionTokens).toBe(5);
	});

	it.each([true, false])('message.end - 末步报告用量=%s - 窗口用量与跨步消耗分别统计', async (reportsFinalUsage) => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const writeTool: Tool = {
			definition: {
				name: 'mock_write',
				description: 't',
				parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
			},
			async execute() {
				return 'ok';
			},
		};
		const tools = new ToolRegistry();
		tools.register(writeTool);
		const llm = createMockLLM([
			[
				{ text: '', toolCall: { id: 'c1', name: 'mock_write', args: { path: 'a.md' } } },
				{ text: '', usage: { promptTokens: 10, completionTokens: 5 } },
			],
			[
				{ text: 'normal answer '.repeat(20) },
				...(reportsFinalUsage ? [{ text: '', usage: { promptTokens: 20, completionTokens: 8 } }] : []),
			],
		]);
		const hooks = new HookRegistry();

		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'Hi' }, ctx, llm, tools, hooks,
		)) {
			events.push(event);
		}

		const endEvent = events.find((e) => e.type === 'message.end') as
			Extract<AgentEvent, { type: 'message.end' }> | undefined;
		expect(endEvent!.payload.completed).toBe(true);
		expect(endEvent!.payload.stepPromptTokens).toBe(reportsFinalUsage ? 30 : 10);
		expect(endEvent!.payload.stepCompletionTokens).toBe(reportsFinalUsage ? 13 : 5);
		expect(endEvent!.payload.promptTokens).toBe(reportsFinalUsage ? 20 : undefined);
		expect(endEvent!.payload.completionTokens).toBe(reportsFinalUsage ? 8 : undefined);
	});

	it('agentLoop - skipAddUserMessage true - 不重复追加 user', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		await ctx.load('s1');
		ctx.addUserMessage('hello');
		await ctx.save();

		const llm = createMockLLM([[{ text: 'reply' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		for await (const _ of agentLoop(
			{ sessionId: 's1', message: 'hello' },
			ctx,
			llm,
			tools,
			hooks,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			true,
		)) {
			void _;
		}

		const session = await persistence.sessions.get('s1');
		const userMessages = session!.messages.filter(
			(m) => m.role === 'user' && m.content === 'hello',
		);
		expect(userMessages).toHaveLength(1);
	});

	it('agentLoop - skipAddUserMessage true 且跨日 transcript - env 含距上一轮', async () => {
		const yesterday = new Date(2026, 8, 16, 21, 4, 0, 0).getTime();
		const today = new Date(2026, 8, 17, 12, 0, 0, 0).getTime();
		const sessions = new Map<string, Session>([
			[
				's-retry',
				{
					id: 's-retry',
					title: '',
					messages: [
						{ role: 'user', content: 'old', createdAt: yesterday },
						{ role: 'user', content: 'current', createdAt: today },
					],
					createdAt: yesterday,
					updatedAt: today,
				},
			],
		]);
		const persistence = createMockPersistence(sessions);
		const ctx = new ContextManager(persistence, undefined, 8000);
		let envLine = '';
		const llm: LLMClient = {
			async *chat(req: ChatRequest): AsyncIterable<ChatDelta> {
				envLine = req.messages.find(
					(m) => m.role === 'system' && m.content.includes('当前本地时间'),
				)?.content ?? '';
				yield { text: 'ok' };
			},
			supportsImages: false,
			countTokens: () => 1,
		};
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();

		for await (const _ of agentLoop(
			{ sessionId: 's-retry', message: 'current' },
			ctx,
			llm,
			tools,
			hooks,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			true,
		)) {
			void _;
		}

		expect(envLine).toContain('距上一轮用户消息');
		expect(envLine).toContain('上次 2026-09-16 21:04');
	});

	it('agentLoop - 第一次 llm.chat 抛 prompt too long 且尚未工具 - yield CONTEXT_OVERFLOW 且不写 Error assistant', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm: LLMClient = {
			async *chat(): AsyncIterable<ChatDelta> {
				throw new Error('prompt too long');
			},
			supportsImages: false,
			countTokens: () => 1,
		};
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		const events: AgentEvent[] = [];

		for await (const event of agentLoop(
			{ sessionId: 's1', message: 'hi' },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			events.push(event);
		}

		expect(
			events.some((e) => e.type === 'error' && e.payload.code === 'CONTEXT_OVERFLOW'),
		).toBe(true);
		const session = await persistence.sessions.get('s1');
		expect(
			session!.messages.some(
				(m) => m.role === 'assistant' && m.content.includes('Error:'),
			),
		).toBe(false);
	});

	it('有 modelMessage - transcript 只存用户原文 - 出站最后一条 user 是引导文', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		let outboundLastUser = '';
		const llm: LLMClient = {
			async *chat(req: ChatRequest): AsyncIterable<ChatDelta> {
				const users = req.messages.filter((m) => m.role === 'user');
				outboundLastUser = users.at(-1)?.content ?? '';
				yield { text: '收到' };
			},
			supportsImages: false,
			countTokens: () => 1,
		};
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		for await (const _ of agentLoop(
			{
				sessionId: 's1',
				message: '/goal 审查妖市',
				modelMessage: '用户要用目标模式完成:「审查妖市」。本回合禁止 create。',
			},
			ctx,
			llm,
			tools,
			hooks,
		)) {
			/* drain */
		}
		const session = await persistence.sessions.get('s1');
		const storedUser = session!.messages.find((m) => m.role === 'user');
		expect(storedUser?.content).toBe('/goal 审查妖市');
		expect(storedUser?.content).not.toContain('禁止 create');
		expect(outboundLastUser).toContain('禁止 create');
	});

	it('onBreadcrumb - 无工具纯文本回合 - 依次 load/classify/request/first-delta', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const llm = createMockLLM([[{ text: 'Hi' }]]);
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		const phases: string[] = [];
		const classifier = async () => 'direct' as const;

		for await (const _ of agentLoop(
			{
				sessionId: 'session-abcdef',
				message: 'Hi',
				onBreadcrumb: (phase, n) => {
					phases.push(n === undefined ? phase : `${phase}:${n}`);
				},
			},
			ctx,
			llm,
			tools,
			hooks,
			undefined,
			classifier,
		)) {
			/* drain */
		}

		expect(phases.filter((p) => p.startsWith('loop.load'))[0]).toBeDefined();
		expect(phases).toContain('loop.classify');
		expect(phases.some((p) => p.startsWith('llm.request'))).toBe(true);
		expect(phases.some((p) => p.startsWith('llm.first-delta'))).toBe(true);
		const iLoad = phases.findIndex((p) => p.startsWith('loop.load'));
		const iCls = phases.indexOf('loop.classify');
		const iReq = phases.findIndex((p) => p.startsWith('llm.request'));
		const iDelta = phases.findIndex((p) => p.startsWith('llm.first-delta'));
		expect(iLoad).toBeLessThan(iCls);
		expect(iCls).toBeLessThan(iReq);
		expect(iReq).toBeLessThan(iDelta);
	});

	it('agentLoop - 上一轮 user 跨日 - env system 含距上一轮', async () => {
		const sessions = new Map<string, Session>();
		const persistence = createMockPersistence(sessions);
		const yesterday = new Date(2026, 8, 16, 10, 0, 0, 0).getTime();
		sessions.set('s-gap', {
			id: 's-gap',
			title: 't',
			messages: [{ role: 'user', content: '昨天', createdAt: yesterday }],
			createdAt: yesterday,
			updatedAt: yesterday,
		});
		const ctx = new ContextManager(persistence, undefined, 8000);
		let env = '';
		const llm: LLMClient = {
			supportsImages: false,
			countTokens: () => 10,
			async *chat(req: ChatRequest) {
				env = req.messages.find((m) => m.content.includes('当前本地时间'))?.content ?? '';
				yield { text: 'ok' };
			},
		};
		for await (const _ of agentLoop(
			{ sessionId: 's-gap', message: '今天继续' },
			ctx,
			llm,
			new ToolRegistry(),
			new HookRegistry(),
		)) {
			/* drain */
		}
		expect(env).toContain('距上一轮用户消息');
	});

	it('agentLoop - UserChatRequest.onRetryWait - 原样传给 llm.chat', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		const cb = () => {};
		let seen: ChatRequest | undefined;
		const llm: LLMClient = {
			supportsImages: false,
			countTokens: () => 10,
			async *chat(req: ChatRequest) {
				seen = req;
				yield { text: 'ok' };
			},
		};
		const tools = new ToolRegistry();
		const hooks = new HookRegistry();
		for await (const _ of agentLoop(
			{ sessionId: 's1', message: 'Hi', onRetryWait: cb },
			ctx,
			llm,
			tools,
			hooks,
		)) {
			/* drain */
		}
		expect(seen?.onRetryWait).toBe(cb);
	});

	it('空步 - 第二步没有产出 - 再请求一次后结束', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		let calls = 0;
		const llm: LLMClient = {
			async *chat(): AsyncIterable<ChatDelta> {
				calls += 1;
				if (calls === 1) {
					yield { text: '', toolCall: { id: 'c1', name: 'read_note', args: { path: 'a.md' } } };
					return;
				}
				if (calls === 2) return;
				yield { text: '说完了。' + '正文'.repeat(120) };
			},
			supportsImages: false,
			countTokens: () => 10,
		};
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read', parameters: {} },
			execute: async () => '内容',
		});
		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: '继续' },
			ctx,
			llm,
			tools,
			new HookRegistry(),
		)) {
			events.push(event);
		}
		expect(calls).toBe(3);
		expect(events.some((e) => e.type === 'message.delta' && e.payload.text.startsWith('说完了'))).toBe(true);
	});

	it('空步 - 第一步就空 - 不再请求并留下说明', async () => {
		const sessions = new Map<string, Session>();
		const persistence = createMockPersistence(sessions);
		let savedBeforeChat = false;
		const originalUpsert = persistence.sessions.upsert.bind(persistence.sessions);
		persistence.sessions.upsert = async (session) => {
			await originalUpsert(session);
			if (!savedBeforeChat) {
				savedBeforeChat = session.messages.some((m) => m.role === 'user' && m.content === '空');
			}
		};
		const ctx = new ContextManager(persistence, undefined, 8000);
		let calls = 0;
		const llm: LLMClient = {
			async *chat(): AsyncIterable<ChatDelta> {
				expect(savedBeforeChat).toBe(true);
				calls += 1;
			},
			supportsImages: false,
			countTokens: () => 10,
		};
		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: '空' },
			ctx,
			llm,
			new ToolRegistry(),
			new HookRegistry(),
		)) {
			events.push(event);
		}
		expect(calls).toBe(1);
		const notice = tNow('loop.emptyReply');
		expect(events.some((e) => e.type === 'message.delta' && e.payload.text === notice)).toBe(true);
		const saved = sessions.get('s1');
		expect(saved?.messages.some((m) => m.role === 'user' && m.content === '空')).toBe(true);
		expect(saved?.messages.some((m) => m.role === 'assistant' && m.content === notice)).toBe(true);
	});

	it('收束 - 剩余 5 步 - 出站有说明且会话里没有', async () => {
		const sessions = new Map<string, Session>();
		const persistence = createMockPersistence(sessions);
		const ctx = new ContextManager(persistence, undefined, 8000);
		const seen: string[] = [];
		const llm: LLMClient = {
			async *chat(req: ChatRequest): AsyncIterable<ChatDelta> {
				seen.push(req.messages.map((m) => m.content).join('\n'));
				yield { text: '', toolCall: { id: 'c1', name: 'read_note', args: {} } };
			},
			supportsImages: false,
			countTokens: () => 10,
		};
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'Read', parameters: {} },
			execute: async () => 'x',
		});
		for await (const _ of agentLoop(
			{ sessionId: 's1', message: '长任务' },
			ctx,
			llm,
			tools,
			new HookRegistry(),
			undefined,
			undefined,
			undefined,
			6,
		)) {
			/* drain */
		}
		expect(seen[0]).not.toContain('不要再开新的工具链');
		expect(seen[1]).toContain('不要再开新的工具链');
		const saved = sessions.get('s1');
		const blob = JSON.stringify(saved?.messages ?? []);
		expect(blob).not.toContain('不要再开新的工具链');
	});
});

describe('agentLoop note-agents', () => {
	it('最终预算移出携带目录约束的旧轮，同目录下次读取会重新加载', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		await ctx.load('drop-old');
		ctx.addUserMessage('上一轮', [{ id:'large', mimeType:'image/png', estimatedTokens:4000 }]);
		ctx.addAssistantToolCall({ id:'old', name:'read_note', args:{path:'Work/a.md'} }, '');
		ctx.addToolResult('old', 'ok', { noteAgents:{ dirs:['Work'], text:'旧约束' } });
		ctx.setNoteAgentsReader(async dir => dir === 'Work' ? '重新加载约束' : null);
		const toolCall = { id: 'new', name: 'read_note', args: { path: 'Work/b.md' } };
		const llm = createMockLLM([[{ text: '', toolCall }], [{ text: '完成'.repeat(120) }]]);
		const chat = vi.spyOn(llm, 'chat');
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'read', parameters: {} },
			execute: async () => 'ok',
		});
		for await (const _ of agentLoop({ sessionId: 'drop-old', message: '读', contextWindow: 4096 },
			ctx, llm, tools, new HookRegistry())) { /* drain */ }
		expect(chat.mock.calls[0]?.[0].messages.some(m=>m.content.includes('旧约束'))).toBe(false);
		expect(chat.mock.calls[1]?.[0].messages.some(m=>m.content.includes('重新加载约束'))).toBe(true);
	});

	it('预算裁剪大结果时保留目录约束，原始记录不变', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		ctx.setNoteAgentsReader(async dir => dir === 'Work' ? '必须核对来源' : null);
		const toolCall = { id: 'call_1', name: 'read_note', args: { path: 'Work/a.md' } };
		const llm = createMockLLM([[{ text: '', toolCall }], [{ text: '完成'.repeat(120) }]]);
		const chat = vi.spyOn(llm, 'chat');
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'read', parameters: {} },
			execute: async () => 'x'.repeat(16000),
		});
		for await (const _ of agentLoop({ sessionId: 'large-note', message: '读', contextWindow: 4096 },
			ctx, llm, tools, new HookRegistry())) { /* drain */ }
		const result = chat.mock.calls[1]?.[0].messages.find(m => m.role === 'tool');
		expect(result?.content).toMatch(/^\[truncated\] chars=16002/);
		expect(result?.content).toContain('必须核对来源');
		expect(result?.noteAgents).toBeUndefined();
		expect(ctx.getTranscript().find(m => m.role === 'tool')?.content).toHaveLength(16002);
	});

	it('agentLoop - read_note 碰到新目录 - 块在下一次请求里且 tool.result 不含块', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		ctx.setNoteAgentsReader(async (dir) => (dir === 'Work' ? '工作规则' : null));
		const toolCall = { id: 'call_1', name: 'read_note', args: { path: 'Work/a.md' } };
		let saw: string[] = [];
		const llm = {
			async *chat(req: ChatRequest): AsyncIterable<ChatDelta> {
				saw = req.messages.filter((m) => m.role === 'tool').map((m) => m.content);
				if (saw.length === 0) {
					yield { text: '', toolCall };
					return;
				}
				yield { text: 'done' };
			},
			supportsImages: false,
			countTokens: () => 10,
		};
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'read', parameters: {} },
			execute: async () => '正文',
		});
		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: '读' }, ctx, llm, tools, new HookRegistry(),
		)) {
			events.push(event);
		}
		const result = events.find((e) => e.type === 'tool.result');
		expect(JSON.stringify(result)).not.toContain('工作规则');
		expect(saw.some((c) => c.startsWith('"正文"') && c.includes('工作规则'))).toBe(true);
		const stored = ctx.getTranscript().find((m) => m.role === 'tool');
		expect(stored?.noteAgents?.dirs).toEqual(['Work']);
		expect(stored?.content).not.toContain('工作规则');
	});

	it('agentLoop - 权限拒绝时不加载 noteAgents', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		ctx.setNoteAgentsReader(async () => '工作规则');
		const toolCall = { id: 'call_1', name: 'read_note', args: { path: 'Work/a.md' } };
		const llm = createMockLLM([[{ text: '', toolCall }], [{ text: 'done' }]]);
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'read', parameters: {} },
			execute: async () => '正文',
		});
		const toolPermissionCheck = vi.fn(async () => {
			throw new Error('denied');
		});
		for await (const _ of agentLoop(
			{ sessionId: 's1', message: '读' },
			ctx,
			llm,
			tools,
			new HookRegistry(),
			undefined,
			undefined,
			toolPermissionCheck,
		)) {
			// consume
		}
		const stored = ctx.getTranscript().find((m) => m.role === 'tool');
		expect(stored?.content.startsWith('Error:')).toBe(true);
		expect(stored?.noteAgents).toBeUndefined();
	});

	it('agentLoop - execute 抛错时仍有 noteAgents 且无 stale', async () => {
		const persistence = createMockPersistence();
		const ctx = new ContextManager(persistence, undefined, 8000);
		ctx.setNoteAgentsReader(async (dir) => (dir === 'Work' ? '工作规则' : null));
		const toolCall = { id: 'call_1', name: 'read_note', args: { path: 'Work/a.md' } };
		const llm = createMockLLM([[{ text: '', toolCall }], [{ text: 'done' }]]);
		const tools = new ToolRegistry();
		tools.register({
			definition: { name: 'read_note', description: 'read', parameters: {} },
			execute: async () => {
				throw new Error('missing');
			},
		});
		const events: AgentEvent[] = [];
		for await (const event of agentLoop(
			{ sessionId: 's1', message: '读' }, ctx, llm, tools, new HookRegistry(),
		)) {
			events.push(event);
		}
		const stored = ctx.getTranscript().find((m) => m.role === 'tool');
		expect(stored?.noteAgents?.dirs).toEqual(['Work']);
		expect(stored?.noteAgentsStale).toBeUndefined();
		expect(stored?.content).toContain('missing');
		const result = events.find((e) => e.type === 'tool.result');
		expect(JSON.stringify(result)).not.toContain('工作规则');
	});
});

it.each(['invalid-json','invalid-shape','output-limit','legacy-unparsed'] as const)('执行门控 - %s 与合法 raw 混合 - 非法无副作用且正常调用完成',async kind => {
	const ctx=new ContextManager(createMockPersistence(),undefined,8000);
	const bad: ToolCall={ id: 'bad',name: 'apply_patch',args: kind==='legacy-unparsed'? { raw: '秘密正文' }:{},...(kind==='legacy-unparsed'? {}:{ argsIssue: { kind,raw: '秘密正文',actualType: 'array' } }) };
	const good: ToolCall={ id: 'good',name: 'read_note',args: { raw: '业务' },argsIssue: null };
	const executeBad=vi.fn(async () => '错误执行'); const executeGood=vi.fn(async () => '成功');
	const tools=new ToolRegistry();
	tools.register({ definition: { name: 'apply_patch',description: '',parameters: {} },execute: executeBad });
	tools.register({ definition: { name: 'read_note',description: '',parameters: {} },execute: executeGood });
	const hooks=new HookRegistry(); const pre=vi.fn(async (_call: ToolCall) => { }); const post=vi.fn(async (_call: ToolCall) => { }); const failure=vi.fn(async () => { });
	hooks.register('pre-tool-use',pre); hooks.register('post-tool-use',post); hooks.register('post-tool-failure',failure);
	const permission=vi.fn(async (_call: ToolCall) => { }); const events: AgentEvent[]=[];
	for await(const e of agentLoop({ sessionId: 'contract',message: '修改' },ctx,createMockLLM([[{ text: '正文',reasoning: '思考' },{ text: '',toolCall: bad },{ text: '',toolCall: good }],[{ text: '完成' }]]),tools,hooks,undefined,undefined,permission)) events.push(e);
	expect(executeBad).not.toHaveBeenCalled(); expect(executeGood).toHaveBeenCalledOnce();
	expect(permission).toHaveBeenCalledOnce(); expect(permission.mock.calls[0]?.[0]).toMatchObject({ id: 'good' });
	expect(pre).toHaveBeenCalledOnce(); expect(post).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
	expect(pre.mock.calls[0]?.[0]).toMatchObject({ id: 'good' }); expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 'good' });
	const result=events.find(e => e.type==='tool.result'&&e.payload.name==='apply_patch');
	expect(result?.payload).toMatchObject({ argsIssue: { kind } });
	expect(JSON.stringify(result)).toContain('未执行'); expect(JSON.stringify(result)).not.toMatch(/move_note|copy_note|write_note/);
	const saved=ctx.getTranscript().find(m => m.toolCallId==='bad'&&m.role==='assistant');
	expect(saved).toMatchObject({ content: '正文',reasoning: '思考',toolArgsIssue: { kind } });
	expect(ctx.getTranscript().find(m => m.toolCallId==='good'&&m.role==='assistant')?.toolArgsIssue).toBeNull();
});

describe('带入梳理草稿',()=>{
	it('第一步撤权时正文和图片都不会随下一条消息发出', async () => {
		const sessions = new Map<string, Session>();
		const persistence = createMockPersistence(sessions);
		const llm = createMockLLM([[{ text: '正常答复'.repeat(50), finishReason: 'stop' }]]);
		const chat = vi.spyOn(llm, 'chat');
		const sessionId = 'blocked';
		for await (const _ of agentLoop({
			sessionId, message: '尚未获准发送的文字', attachments: [{id:'private-image',mimeType:'image/png'}],
			resolveReferences: async () => undefined,
		}, new ContextManager(persistence, undefined, 8000), llm, new ToolRegistry(), new HookRegistry())) { /* 等待保存 */ }
		for await (const _ of agentLoop({
			sessionId, message: '下一轮',
		}, new ContextManager(persistence, undefined, 8000), llm, new ToolRegistry(), new HookRegistry())) { /* 重新加载历史 */ }
		expect(chat).toHaveBeenCalledOnce();
		const sent = JSON.stringify(chat.mock.calls[0]![0].messages);
		expect(sent).toContain('下一轮');
		expect(sent).not.toMatch(/尚未获准发送的文字|private-image/);
		expect(JSON.stringify(sessions.get(sessionId))).not.toMatch(/尚未获准发送的文字|private-image/);
	});
	it('工具完成后撤权停止下一次请求，已派发的用户原文只保留一次', async () => {
		const sessions = new Map<string, Session>();
		const ctx = new ContextManager(createMockPersistence(sessions), undefined, 8000);
		const llm = createMockLLM([[
			{ text: '', toolCall: { name: 'count', id: 'one', args: {} }, finishReason: 'tool_calls' },
		]]);
		const chat = vi.spyOn(llm, 'chat');
		const tools = new ToolRegistry();
		tools.register({ definition: { name: 'count', description: '', parameters: {} }, execute: async () => '1' });
		const resolveReferences = vi.fn<() => Promise<string | undefined>>()
			.mockResolvedValueOnce('只给第一步').mockResolvedValue(undefined);
		for await (const _ of agentLoop({
			sessionId: 'two', message: '请统计', resolveReferences,
		}, ctx, llm, tools, new HookRegistry())) { /* 等待下一步复查 */ }
		expect(resolveReferences).toHaveBeenCalledTimes(2);
		expect(chat).toHaveBeenCalledOnce();
		expect(chat.mock.calls[0]![0].messages.at(-1)?.content).toBe('请统计\n\n只给第一步');
		const history = sessions.get('two')!.messages;
		expect(history.filter(m => m.role === 'user').map(m => m.content)).toEqual(['请统计']);
		expect(JSON.stringify(history)).not.toContain('只给第一步');
	});
	it.each([true,false])('只在聊天请求出站前复查有效性（允许发送 %s），不落入会话或分类器',async allowed=>{
		const sessions=new Map<string,Session>();
		const ctx=new ContextManager(createMockPersistence(sessions),undefined,8000);
		const llm=createMockLLM([[{text:'正常答复'.repeat(50),finishReason:'stop'}]]);
		const chat=vi.spyOn(llm,'chat');
		const classify=vi.fn(async()=>'direct' as const);
		let atRequest=false;
		const dispatched = vi.fn();
		const resolveReferences=vi.fn(async()=>allowed && atRequest ? '本轮限定证据' : undefined);
		for await (const event of agentLoop({
			sessionId:'review',message:'只保留用户原稿',resolveReferences,onReferencesDispatched:dispatched,
		},ctx,llm,new ToolRegistry(),new HookRegistry(),undefined,classify)) {
			if (event.type==='message.request') atRequest=true;
		}
		expect(resolveReferences).toHaveBeenCalledTimes(1);
		expect(classify).not.toHaveBeenCalled();
		expect(chat).toHaveBeenCalledTimes(allowed?1:0);
		expect(dispatched).toHaveBeenCalledTimes(allowed?1:0);
		if (allowed) {
			expect(dispatched.mock.calls[0]?.[0]).toBeGreaterThan(0);
			expect(chat.mock.calls[0]![0].messages.at(-1)?.content).toBe('只保留用户原稿\n\n本轮限定证据');
			expect(sessions.get('review')?.messages[0]?.content).toBe('只保留用户原稿');
			expect(JSON.stringify(sessions.get('review'))).not.toContain('本轮限定证据');
		} else {
			expect(sessions.has('review')).toBe(false);
		}
	});
});

describe('逐步请求预算', () => {
	function setup() {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		const tools = new ToolRegistry();
		const execute = vi.fn(async () => 'ok');
		tools.register({ definition: { name: 'sample', description: '示例', parameters: {} }, execute });
		return { ctx, tools, execute };
	}

	it('同一步调用四个工具 - 只保留一份推理 - 下一轮不再带上推理', async () => {
		const { ctx, tools } = setup();
		const reasoning = 'x'.repeat(40000);
		const llm = createMockLLM([[
			{ text: '', reasoning },
			...['a','b','c','d'].map(id => ({ text: '', toolCall: { id, name: 'sample', args: {} } })),
		], [{ text: '已完成'.repeat(80), finishReason: 'stop' }]]);
		const chat = vi.spyOn(llm, 'chat');
		const events: AgentEvent[] = [];
		for await (const e of agentLoop({ sessionId: 'batch-four', message: '测试', contextWindow: 20000 },
			ctx, llm, tools, new HookRegistry())) events.push(e);
		expect(chat).toHaveBeenCalledTimes(2);
		for (const messages of [ctx.getTranscript(), chat.mock.calls[1]![0].messages]) {
			const calls = messages.filter(m => m.role === 'assistant' && m.toolCallId);
			expect(calls.map(m => m.reasoning).filter(Boolean)).toEqual([reasoning]);
			expect(calls[0]?.toolBatchId).toBeTruthy();
			expect(new Set(calls.map(m => m.toolBatchId)).size).toBe(1);
			expect(messages.filter(m => m.role === 'tool').map(m => m.toolCallId)).toEqual(['a','b','c','d']);
		}
		const requests = events.filter(e => e.type === 'message.request');
		expect(requests[1]?.payload.estimatedTokens).toBeGreaterThan(10000);
		expect(requests[1]?.payload.estimatedTokens).toBeLessThan(15000);
		expect(events.find(e => e.type === 'message.end')?.payload.tokens).toBeLessThan(4000);
	});

	it('在请求事件暂停期间取消，不再派发模型请求', async () => {
		const { ctx, tools } = setup();
		const llm = createMockLLM([]);
		const chat = vi.spyOn(llm,'chat');
		const controller = new AbortController();
		for await (const e of agentLoop({ sessionId:'abort-request', message:'测试' },
			ctx, llm, tools, new HookRegistry(), controller.signal)) {
			if (e.type === 'message.request') controller.abort();
		}
		expect(chat).not.toHaveBeenCalled();
	});

	it('工具执行后推理超出预算 - 不发出超限请求且不重试工具', async () => {
		const { ctx, tools, execute } = setup();
		const llm = createMockLLM([[{ text: '', reasoning: 'x'.repeat(20000), toolCall: { id:'a', name:'sample', args:{} } }]]);
		const chat = vi.spyOn(llm,'chat');
		const events: AgentEvent[] = [];
		for await (const e of agentLoop({ sessionId:'large-step', message:'测试', contextWindow:4096 },
			ctx, llm, tools, new HookRegistry())) events.push(e);
		expect(chat).toHaveBeenCalledOnce();
		expect(execute).toHaveBeenCalledOnce();
		expect(events.find(e => e.type === 'error')?.payload.code).toBe('CONTEXT_BUDGET');
		expect(ctx.getTranscript().at(-1)?.role).toBe('tool');
	});

	it('授权引用替换后超过窗口 - 发送前拦下且不保存引用', async () => {
		const { ctx, tools } = setup();
		const llm = createMockLLM([]);
		const chat = vi.spyOn(llm, 'chat');
		const events: AgentEvent[] = [];
		const dispatched = vi.fn();
		for await (const e of agentLoop({ sessionId:'large-ref', message:'测试', contextWindow:4096, onReferencesDispatched:dispatched,
			resolveReferences:async ()=>'x'.repeat(20000) },ctx,llm,tools,new HookRegistry())) events.push(e);
		expect(chat).not.toHaveBeenCalled();
		expect(events.find(e => e.type === 'error')?.payload.code).toBe('CONTEXT_BUDGET');
		expect(ctx.getTranscript()).toEqual([]);
		expect(events.find(e => e.type === 'message.end')?.payload.localHandoff).toBe(true);
		expect(dispatched).not.toHaveBeenCalled();
	});
});
