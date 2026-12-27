import { describe, it, expect, vi } from 'vitest';
import { agentLoop, type LocalSkillHandoff } from '../../src/core/agent-loop';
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

describe('agentLoop 本地技能交接', () => {
	const skillName = 'knowledge-mining';
	const activate: ToolCall = { id: 'activate', name: 'activate_skill', args: { name: skillName } };
	const read: ToolCall = { id: 'read', name: 'read_note', args: { path: 'Work/a.md' } };

	function setup() {
		const sessions = new Map<string, Session>();
		const ctx = new ContextManager(createMockPersistence(sessions), undefined, 8000);
		const reader = vi.fn(async () => '目录规则');
		ctx.setNoteAgentsReader(reader);
		const tools = new ToolRegistry();
		const execute = vi.fn(async () => '原文内容');
		for (const name of ['activate_skill', 'read_note', 'write_note']) {
			tools.register({ definition: { name, description: '', parameters: {} }, execute });
		}
		const hooks = new HookRegistry();
		const permission = vi.fn(async (_call: ToolCall) => {});
		const onHandoff = vi.fn<LocalSkillHandoff['onHandoff']>(async () => '请在本地打开');
		const handoff = { skillName, onHandoff, skipped: '未执行', failed: '交接失败' };
		const controller = new AbortController();
		async function run(calls: ToolCall[], local = true, accept = true) {
			const llm = createMockLLM([[
				{ text: '', reasoning: '思考' },
				{ text: 'activate_skill(name=knowledge-mining)' },
				...calls.map(toolCall => ({ text: '', toolCall })),
				{ text: '', finishReason: 'tool_calls', usage: { promptTokens: 14, completionTokens: 8 } },
			// 对照组给足正常收笔的字数，避免触发短回复自动续写。
			], [{ text: '继续聊天'.repeat(60) }]]);
			const chat = vi.spyOn(llm, 'chat');
			const events: AgentEvent[] = [];
			for await (const event of agentLoop(
				{ sessionId: 'local', message: '梳理经验' }, ctx, llm, tools, hooks,
				controller.signal, undefined, permission, undefined, undefined, undefined, undefined,
				local ? {...handoff, matches:async()=>accept} : undefined,
			)) events.push(event);
			return {
				events, chat,
				results: events.filter(e => e.type === 'tool.result').map(e => e.payload.result),
				saved: sessions.get('local')!.messages,
			};
		}
		return { ctx, reader, execute, hooks, permission, onHandoff, controller, run };
	}

	it('同名普通技能仍按原有工具执行',async()=>{
		const {run,execute,onHandoff}=setup();
		await run([activate],true,false);
		expect(execute).toHaveBeenCalledOnce();
		expect(onHandoff).not.toHaveBeenCalled();
	});

	it('本地交接 - 读写夹带重复激活 - 只交接一次，所有调用配对收尾且不续发', async () => {
		const { reader, execute, hooks, permission, onHandoff, controller, run } = setup();
		const pre = vi.fn(async (_call: ToolCall) => {});
		hooks.register('pre-tool-use', pre);
		const calls = [
			read, activate, { ...activate, id: 'again' },
			{ ...read, id: 'after' }, { ...read, id: 'write', name: 'write_note' },
		];
		const { events, chat, results, saved } = await run(calls);
		expect(chat).toHaveBeenCalledOnce();
		expect(onHandoff).toHaveBeenCalledExactlyOnceWith('local', controller.signal);
		expect(permission).toHaveBeenCalledExactlyOnceWith(activate);
		expect(pre).toHaveBeenCalledExactlyOnceWith(activate);
		expect(execute).not.toHaveBeenCalled();
		expect(reader).not.toHaveBeenCalled();
		expect(results).toEqual(['Error: 未执行', '请在本地打开', 'Error: 未执行', 'Error: 未执行', 'Error: 未执行']);
		expect(events.filter(e => e.type.startsWith('tool.')).map(e => e.type))
			.toEqual(calls.flatMap(() => ['tool.call', 'tool.result']));
		expect(saved.slice(1).map(m => [m.role, m.toolCallId]))
			.toEqual(calls.flatMap(c => [['assistant', c.id], ['tool', c.id]]));
		expect(saved.filter(m => m.role === 'assistant').map(m => m.content))
			.toEqual(['activate_skill(name=knowledge-mining)', '', '', '', '']);
		expect(saved.filter(m => m.role === 'assistant').every(m => m.reasoning === '思考')).toBe(true);
		expect(JSON.stringify(saved)).not.toContain('原文内容');
		expect(events.at(-1)).toMatchObject({
			type: 'message.end', payload: { localHandoff: true, completed: false, stepPromptTokens: 14, stepCompletionTokens: 8 },
		});
	});

	it('本地交接 - 会话已有技能正文且下次已停用 - 每次都重查并停止原批次', async () => {
		const { ctx, onHandoff, execute, run } = setup();
		await ctx.load('local');
		ctx.appendSkillInstructions(skillName, '历史记录');
		await run([activate, read]);
		onHandoff.mockResolvedValueOnce('Error: 技能停用');
		const { chat, results } = await run([read, activate]);
		expect(onHandoff).toHaveBeenCalledTimes(2);
		expect(chat).toHaveBeenCalledOnce();
		expect(results).toEqual(['Error: 未执行', 'Error: 技能停用']);
		expect(execute).not.toHaveBeenCalled();
	});

	it('本地交接 - 宿主抛错 - 不外泄异常正文、不回退到工具执行或模型重试', async () => {
		const { onHandoff, execute, run } = setup();
		onHandoff.mockRejectedValueOnce(new Error('私有路径和原文'));
		const { events, chat, results, saved } = await run([activate, read]);
		expect(results).toEqual(['Error: 交接失败', 'Error: 未执行']);
		expect(JSON.stringify({ events, saved })).not.toContain('私有路径和原文');
		expect(chat).toHaveBeenCalledOnce();
		expect(execute).not.toHaveBeenCalled();
	});

	it.each(['权限', '钩子'])('本地交接 - %s 拒绝激活 - 同批工具均有结束记录且不再请求', async source => {
		const { onHandoff, hooks, permission, execute, run } = setup();
		if (source === '权限') permission.mockRejectedValueOnce(new Error('拒绝'));
		else hooks.register('pre-tool-use', async () => ({ allow: false }));
		const { chat, results } = await run([read, activate]);
		expect(onHandoff).not.toHaveBeenCalled();
		expect(execute).not.toHaveBeenCalled();
		expect(chat).toHaveBeenCalledOnce();
		expect(results).toEqual(['Error: 未执行', expect.stringMatching(/^Error:/)]);
	});

	it('本地交接 - 等待授权时取消 - 不展示交接，整批都标记为未执行', async () => {
		const { controller, permission, onHandoff, execute, run } = setup();
		permission.mockImplementationOnce(async () => controller.abort());
		const { events, results } = await run([activate, read]);
		expect(onHandoff).not.toHaveBeenCalled();
		expect(execute).not.toHaveBeenCalled();
		expect(results).toEqual(['Error: 未执行', 'Error: 未执行']);
		expect(events).toContainEqual(expect.objectContaining({
			type: 'error', payload: expect.objectContaining({ code: 'CANCELLED' }),
		}));
	});

	it('本地交接 - 激活参数解析失败或仅文字声称激活 - 不触发交接', async () => {
		const { onHandoff, execute, run } = setup();
		const { events, chat } = await run([
			{ ...activate, argsIssue: { kind: 'invalid-json', raw: 'knowledge-mining' } },
			{ ...activate, id: 'ordinary', args: { name: 'other', localHandoff: true } },
		]);
		expect(onHandoff).not.toHaveBeenCalled();
		expect(execute).toHaveBeenCalledOnce();
		expect(chat).toHaveBeenCalledTimes(2);
		expect(events.at(-1)?.payload).not.toHaveProperty('localHandoff');
	});

	it('本地交接 - 未注入宿主能力 - 目标技能仍按普通工具执行', async () => {
		const { execute, run } = setup();
		const { chat, results } = await run([activate, read], false);
		expect(execute).toHaveBeenCalledTimes(2);
		expect(results).toEqual(['原文内容', '原文内容']);
		expect(chat).toHaveBeenCalledTimes(2);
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
		const resolveReferences=vi.fn(async()=>allowed && atRequest ? '本轮限定证据' : undefined);
		for await (const event of agentLoop({
			sessionId:'review',message:'只保留用户原稿',resolveReferences,
		},ctx,llm,new ToolRegistry(),new HookRegistry(),undefined,classify)) {
			if (event.type==='message.request') atRequest=true;
		}
		expect(resolveReferences).toHaveBeenCalledTimes(1);
		expect(classify).not.toHaveBeenCalled();
		expect(chat).toHaveBeenCalledTimes(allowed?1:0);
		if (allowed) {
			expect(chat.mock.calls[0]![0].messages.at(-1)?.content).toBe('只保留用户原稿\n\n本轮限定证据');
			expect(sessions.get('review')?.messages[0]?.content).toBe('只保留用户原稿');
			expect(JSON.stringify(sessions.get('review'))).not.toContain('本轮限定证据');
		} else {
			expect(sessions.has('review')).toBe(false);
		}
	});
});
