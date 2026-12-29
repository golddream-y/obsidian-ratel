/**
 * @file tests/adapters/llm-openai-compat.test.ts
 * @description DeepSeek LLM 适配器单元测试(requestUrl + SSE 解析 + 工具调用)
 * @module tests/adapters/llm-openai-compat
 * @depends src/adapters/llm-openai-compat, src/ports/llm
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PassThrough } from 'node:stream';

// 关键路径:vi.hoisted 确保 mockRequestUrl 在 vi.mock 提升前完成初始化。
const { mockRequestUrl } = vi.hoisted(() => ({
	mockRequestUrl: vi.fn(),
}));

vi.mock('obsidian', () => ({
	requestUrl: mockRequestUrl,
}));

// 关键路径:mock node:http 和 node:https,让 requestStream 总是触发 error,
// 降级到 chatViaRequestUrl(走 mockRequestUrl),让测试不依赖真实网络。
vi.mock('node:https', () => ({
	default: { request: createMockHttpRequest },
	request: createMockHttpRequest,
}));
vi.mock('node:http', () => ({
	default: { request: createMockHttpRequest },
	request: createMockHttpRequest,
}));

// 关键路径:模拟 node http/https request — 返回 mock req,在 end() 时触发 error 降级
// behavior='pending' 时不触发任何事件(模拟请求挂起),由 destroy() 触发 error — 供 abort 测试用
// behavior='headers-then-hang': 已 200 但响应体不出字节(思考阶段),abort 必须能 destroy 响应流
let mockHttpBehavior: 'error' | 'pending' | 'headers-then-hang' | 'sse' = 'error'
let mockSseText = '';
let capturedStreamBody = '';;
let hangingRes: PassThrough | null = null;
function createMockHttpRequest(_options: unknown, callback: (res: unknown) => void) {
	const handlers: Record<string, Array<(arg?: unknown) => void>> = {};
	const req = {
		write: (chunk: string) => { capturedStreamBody += chunk; },
		end: () => {
			// 关键路径:0ms 后触发 error,让 requestStream 的 Promise reject,降级到 requestUrl
			if (mockHttpBehavior === 'error') {
				setTimeout(() => {
					const errorHandler = handlers.error?.[0];
					if (errorHandler) errorHandler(new Error('mock: forced fallback to requestUrl'));
				}, 0);
			}
			if (mockHttpBehavior === 'sse') {
 setTimeout(() => { const res = new PassThrough(); (res as PassThrough & {statusCode:number}).statusCode = 200; callback(res); res.end(mockSseText); }, 0);
}
			if (mockHttpBehavior === 'headers-then-hang') {
				setTimeout(() => {
					const res = new PassThrough();
					(res as PassThrough & { statusCode: number }).statusCode = 200;
					hangingRes = res;
					callback(res);
				}, 0);
			}
		},
		// 关键路径:模拟 req.destroy(err) — 立即触发 error handler,模拟 abort 销毁 socket
		destroy: (err?: Error) => {
			hangingRes?.destroy(err ?? new Error('mock: destroyed'));
			hangingRes = null;
			const errorHandler = handlers.error?.[0];
			if (errorHandler) errorHandler(err ?? new Error('mock: destroyed'));
		},
		on: (event: string, handler: (arg?: unknown) => void) => {
			if (!handlers[event]) handlers[event] = [];
			handlers[event].push(handler);
		},
	};
	// 关键路径:callback 不会被调用(因为 end() 触发 error 而非 response),
	// 但保留参数签名兼容 lib.request(options, callback) 调用
	void callback;
	return req;
}

import { OpenAICompatLLM } from '../../src/adapters/llm-openai-compat';
import type { ChatRequest } from '../../src/ports/llm';
import { dedupeToolReasoning } from '../../src/core/tool-batches';

/**
 * 把 SSE 事件数组拼接为完整的 SSE text(每行一个 data: 事件,以 [DONE] 结尾)。
 */
function buildSseText(events: string[]): string {
	return events.map((e) => `data: ${e}`).join('\n') + '\n';
}

describe('OpenAICompatLLM', () => {
	beforeEach(() => {
		mockRequestUrl.mockReset();
 mockHttpBehavior = 'error'; mockSseText = ''; capturedStreamBody = '';
	});

	it('sends chat request and yields text deltas', async () => {
		const sseText = buildSseText([
			'{"choices":[{"delta":{"content":"Hello"}}]}',
			'{"choices":[{"delta":{"content":" world"}}]}',
			'[DONE]',
		]);

		mockRequestUrl.mockResolvedValueOnce({
			status: 200,
			text: sseText,
		});

		const llm = new OpenAICompatLLM({
			apiBase: 'https://api.deepseek.com',
			apiKey: 'sk-test',
			model: 'deepseek-chat',
		});

		const req: ChatRequest = {
			messages: [{ role: 'user', content: 'Hi' }],
		};

		const deltas: string[] = [];
		for await (const delta of llm.chat(req)) {
			if (delta.text) deltas.push(delta.text);
		}

		expect(deltas).toEqual(['Hello', ' world']);
		expect(mockRequestUrl).toHaveBeenCalledOnce();
		const callArg = mockRequestUrl.mock.calls[0]![0] as Record<string, unknown>;
		expect(callArg.url).toBe('https://api.deepseek.com/chat/completions');
		expect(callArg.method).toBe('POST');
	});

	it('handles tool calls in stream', async () => {
		const sseText = buildSseText([
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_note","arguments":""}}]}}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":"}}]}}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"test.md\\"}"}}]}}]}',
			'[DONE]',
		]);

		mockRequestUrl.mockResolvedValueOnce({
			status: 200,
			text: sseText,
		});

		const llm = new OpenAICompatLLM({
			apiBase: 'https://api.deepseek.com',
			apiKey: 'sk-test',
			model: 'deepseek-chat',
		});

		const req: ChatRequest = {
			messages: [{ role: 'user', content: 'Read test.md' }],
			tools: [{
				name: 'read_note',
				description: 'Read a note',
				parameters: { type: 'object', properties: { path: { type: 'string' } } },
			}],
		};

		let toolCallFound = false;
		for await (const delta of llm.chat(req)) {
			if (delta.toolCall) {
				toolCallFound = true;
				expect(delta.toolCall.name).toBe('read_note');
				expect(delta.toolCall.args).toEqual({ path: 'test.md' });
			}
		}
		expect(toolCallFound).toBe(true);
	});

	it('throws on API error', async () => {
		mockRequestUrl.mockResolvedValueOnce({
			status: 401,
			text: '',
		});

		const llm = new OpenAICompatLLM({
			apiBase: 'https://api.deepseek.com',
			apiKey: 'sk-bad',
			model: 'deepseek-chat',
		});

		await expect(async () => {
			const stream = llm.chat({ messages: [{ role: 'user', content: 'Hi' }] });
			for await (const _ of stream) { /* consume */ }
		}).rejects.toThrow('LLM API error: 401');
	});

	it('serializes tool call messages correctly in request body', async () => {
		let capturedBody: Record<string, unknown> | null = null;
		mockRequestUrl.mockImplementationOnce(async (params: Record<string, unknown>) => {
			capturedBody = JSON.parse(params.body as string);
			return {
				status: 200,
				text: buildSseText([
					'{"choices":[{"delta":{"content":"ok"}}]}',
					'[DONE]',
				]),
			};
		});

		const llm = new OpenAICompatLLM({
			apiBase: 'https://api.deepseek.com',
			apiKey: 'sk-test',
			model: 'deepseek-chat',
		});

		const req: ChatRequest = {
			messages: [
				{ role: 'user', content: 'Read test.md' },
				{ role: 'assistant', content: '', toolCallId: 'call_1', toolName: 'read_note' },
				{ role: 'tool', content: 'Content of test.md', toolCallId: 'call_1' },
			],
			tools: [{
				name: 'read_note',
				description: 'Read a note',
				parameters: { type: 'object', properties: { path: { type: 'string' } } },
			}],
		};

		for await (const _ of llm.chat(req)) { /* consume */ }

		expect(capturedBody).not.toBeNull();
		const messages = capturedBody!.messages as Record<string, unknown>[];

		// User message
		expect(messages[0]).toEqual({ role: 'user', content: 'Read test.md' });

		// Assistant message with tool_calls
		expect(messages[1]!.role).toBe('assistant');
		expect(messages[1]).toHaveProperty('tool_calls');
		const toolCalls = (messages[1] as { tool_calls: unknown[] }).tool_calls;
		expect(toolCalls).toHaveLength(1);
		expect(toolCalls[0]).toEqual({
			id: 'call_1',
			type: 'function',
			function: { name: 'read_note', arguments: '{}' },
		});
		// content should be null (not empty string) when toolCallId present and content is empty
		expect(messages[1]!.content).toBeNull();

		// Tool message with tool_call_id
		expect(messages[2]).toEqual({ role: 'tool', content: 'Content of test.md', tool_call_id: 'call_1' });
	});

	it('serializes tool call arguments in request body', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'test' });
		const req: ChatRequest = {
			messages: [
				{ role: 'user', content: 'test' },
				{ role: 'assistant', content: '', toolCallId: 'call_1', toolName: 'read_note', toolArgs: { path: 'notes/test.md' } },
				{ role: 'tool', content: 'result', toolCallId: 'call_1' },
			],
		};
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req) as { messages: Array<Record<string, unknown>> };
		const assistantMsg = body.messages[1]!;
		const toolCall = (assistantMsg.tool_calls as Array<Record<string, unknown>>)[0]!;
		const fn = toolCall.function as Record<string, unknown>;
		expect(fn.arguments).toBe('{"path":"notes/test.md"}');
	});

	it('buildRequestBody - thinking disabled - 上送 thinking.type', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'deepseek-v4-pro' });
		const req: ChatRequest = {
			messages: [{ role: 'user', content: '起标题' }],
			options: { maxTokens: 96, thinking: 'disabled' },
		};
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req) as {
			thinking?: { type: string };
			max_tokens?: number;
		};
		expect(body.thinking).toEqual({ type: 'disabled' });
		expect(body.max_tokens).toBe(96);
	});

	it('buildRequestBody - thinking enabled - 上送 thinking.type', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'deepseek-v4-pro' });
		const req: ChatRequest = {
			messages: [{ role: 'user', content: '深想一下' }],
			options: { thinking: 'enabled' },
		};
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req) as {
			thinking?: { type: string };
		};
		expect(body.thinking).toEqual({ type: 'enabled' });
	});

	it('buildRequestBody - 已知不支持端点 - 不下发 thinking', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' });
		const req: ChatRequest = { messages: [{ role: 'user', content: 'hi' }] };
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req);
		expect(body).not.toHaveProperty('thinking');
	});

	it('buildRequestBody - assistant 带 reasoning - 回传 reasoning_content', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'deepseek-reasoner' });
		const req: ChatRequest = {
			messages: [
				{ role: 'user', content: '查文档' },
				{
					role: 'assistant',
					content: '',
					reasoning: '先列目录',
					toolCallId: 'call_1',
					toolName: 'list_files',
					toolArgs: { path: 'Guides' },
				},
				{ role: 'tool', content: '[]', toolCallId: 'call_1' },
			],
		};
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req) as {
			messages: Array<Record<string, unknown>>;
		};
		const assistantMsg = body.messages[1]!;
		expect(assistantMsg.reasoning_content).toBe('先列目录');
		expect(assistantMsg).toHaveProperty('tool_calls');
	});

	it('buildRequestBody - 流式请求 - 上送 stream_options.include_usage', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'test' });
		const req: ChatRequest = { messages: [{ role: 'user', content: 'hi' }] };
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req);
		expect(body.stream).toBe(true);
		expect(body.stream_options).toEqual({ include_usage: true });
	});

	it('buildRequestBody - 无 reasoning - 不上送 reasoning_content 字段', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'test' });
		const req: ChatRequest = {
			messages: [{ role: 'assistant', content: 'hi' }],
		};
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req) as {
			messages: Array<Record<string, unknown>>;
		};
		expect(body.messages[0]).not.toHaveProperty('reasoning_content');
	});

	it('buildRequestBody - 含孤立 tool - 上送前剥掉', () => {
		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk-test', model: 'test' });
		const req: ChatRequest = {
			messages: [
				{ role: 'tool', content: 'orphan', toolCallId: 'A' },
				{ role: 'assistant', content: '', toolCallId: 'B', toolName: 'read_note', toolArgs: {} },
				{ role: 'tool', content: 'ok', toolCallId: 'B' },
			],
		};
		const body = (adapter as unknown as { buildRequestBody: (req: ChatRequest) => Record<string, unknown> }).buildRequestBody(req) as {
			messages: Array<Record<string, unknown>>;
		};
		expect(body.messages).toHaveLength(2);
		expect(body.messages[0]!.role).toBe('assistant');
		expect(body.messages[1]).toEqual({ role: 'tool', content: 'ok', tool_call_id: 'B' });
	});

	it('countTokens returns rough estimate', () => {
		const llm = new OpenAICompatLLM({
			apiBase: 'https://api.deepseek.com',
			apiKey: 'sk-test',
			model: 'deepseek-chat',
		});
		const count = llm.countTokens('Hello world');
		expect(count).toBeGreaterThan(0);
	});

	it('handles malformed SSE chunk gracefully', async () => {
		// 混合合法与非法 JSON 行,非法行应被跳过。
		const sseText = 'data: {not valid json\ndata: {"choices":[{"delta":{"content":"ok"}}]}\ndata: [DONE]\n';

		mockRequestUrl.mockResolvedValueOnce({
			status: 200,
			text: sseText,
		});

		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk', model: 'm' });
		const stream = adapter.chat({ messages: [] });
		const collected: string[] = [];
		for await (const delta of stream) {
			if (delta.text) collected.push(delta.text);
		}
		// 非法行跳过后,合法行仍被解析
		expect(collected).toEqual(['ok']);
	});

	it('handles multiple tool_calls in single response', async () => {
		const sseText = buildSseText([
			'{"choices":[{"delta":{"content":"Let me check both."},"index":0}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc1","type":"function","function":{"name":"read_note","arguments":"{\\"path\\":\\"a.md\\"}"}}]},"index":0}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":1,"id":"tc2","type":"function","function":{"name":"read_note","arguments":"{\\"path\\":\\"b.md\\"}"}}]},"index":0}]}',
			'[DONE]',
		]);

		mockRequestUrl.mockResolvedValueOnce({
			status: 200,
			text: sseText,
		});

		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk', model: 'm' });
		const toolCalls: Array<{ id: string; name: string }> = [];
		for await (const delta of adapter.chat({ messages: [] })) {
			if (delta.toolCall) toolCalls.push({ id: delta.toolCall.id, name: delta.toolCall.name });
		}
		expect(toolCalls).toHaveLength(2);
		expect(toolCalls).toEqual(expect.arrayContaining([
			{ id: 'tc1', name: 'read_note' },
			{ id: 'tc2', name: 'read_note' },
		]));
	});

	it('handles network error', async () => {
		// requestUrl 网络错误直接 reject
		mockRequestUrl.mockRejectedValueOnce(new Error('Network error'));

		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk', model: 'm' });
		const stream = adapter.chat({ messages: [] });

		await expect(async () => {
			for await (const _ of stream) { /* consume */ }
		}).rejects.toThrow('Network error');
	});

	it('throws on empty response body', async () => {
		mockRequestUrl.mockResolvedValueOnce({
			status: 200,
			text: '',
		});

		const adapter = new OpenAICompatLLM({ apiBase: 'http://test', apiKey: 'sk', model: 'm' });

		await expect(async () => {
			for await (const _ of adapter.chat({ messages: [] })) { /* consume */ }
		}).rejects.toThrow('empty body');
	});

	// 关键路径:用 http://test 触发 node https 失败 → 降级到 requestUrl mock 路径
	// (降级路径复用 processSSEEvent,支持 reasoning_content / usage)
	it('parses reasoning_content from deepseek-reasoner', async () => {
		const sseText = buildSseText([
			'{"choices":[{"delta":{"reasoning_content":"思考中"}}]}',
			'{"choices":[{"delta":{"reasoning_content":"继续"}}]}',
			'{"choices":[{"delta":{"content":"答案"}}]}',
			'[DONE]',
		]);

		mockRequestUrl.mockResolvedValueOnce({ status: 200, text: sseText });

		const llm = new OpenAICompatLLM({
			apiBase: 'http://test',
			apiKey: 'sk-test',
			model: 'deepseek-reasoner',
		});

		const deltas: Array<{ text?: string; reasoning?: string }> = [];
		for await (const delta of llm.chat({ messages: [{ role: 'user', content: 'Hi' }] })) {
			if (delta.reasoning) deltas.push({ reasoning: delta.reasoning });
			if (delta.text) deltas.push({ text: delta.text });
		}

		expect(deltas).toEqual([
			{ reasoning: '思考中' },
			{ reasoning: '继续' },
			{ text: '答案' },
		]);
	});

	it('parses usage from stream end', async () => {
			const sseText = buildSseText([
				'{"choices":[{"delta":{"content":"hi"}}]}',
				'{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
				'[DONE]',
			]);

			mockRequestUrl.mockResolvedValueOnce({ status: 200, text: sseText });

			const llm = new OpenAICompatLLM({
				apiBase: 'http://test',
				apiKey: 'sk-test',
				model: 'deepseek-chat',
			});

			let usageDelta: { promptTokens: number; completionTokens: number } | undefined;
			for await (const delta of llm.chat({ messages: [{ role: 'user', content: 'Hi' }] })) {
				if (delta.usage) usageDelta = delta.usage;
			}

			expect(usageDelta).toEqual({ promptTokens: 10, completionTokens: 5 });
		});

		it('请求挂起期间 abort - 立即抛错且不降级 requestUrl', async () => {
			// 用户报告:刚发请求点停止没反应 — abort 必须穿透到 HTTP 层销毁请求
			mockHttpBehavior = 'pending';
			try {
				const llm = new OpenAICompatLLM({
					apiBase: 'http://test',
					apiKey: 'sk-test',
					model: 'deepseek-chat',
				});
				const controller = new AbortController();
				const req: ChatRequest = {
					messages: [{ role: 'user', content: 'Hi' }],
					signal: controller.signal,
				};

				const iter = llm.chat(req);
				// 请求已发出(mock pending),此刻点停止
				setTimeout(() => controller.abort(), 20);

				await expect(async () => {
					for await (const _delta of iter) {
						void _delta;
					}
				}).rejects.toThrow();
				// 关键路径:abort 引发的失败禁止降级 requestUrl(否则再发一个不可取消的请求)
				expect(mockRequestUrl).not.toHaveBeenCalled();
			} finally {
				mockHttpBehavior = 'error';
			}
		}, 3000);

		it('响应头已到、流还在挂起时 abort - 立即抛错且不降级 requestUrl', async () => {
			// 修复:HTTP 200 后卸掉 abort 监听,思考阶段点停止只能干等下一个 token
			mockHttpBehavior = 'headers-then-hang';
			try {
				const llm = new OpenAICompatLLM({
					apiBase: 'http://test',
					apiKey: 'sk-test',
					model: 'deepseek-chat',
				});
				const controller = new AbortController();
				const consumed = (async () => {
					for await (const _delta of llm.chat({
						messages: [{ role: 'user', content: 'Hi' }],
						signal: controller.signal,
					})) {
						void _delta;
					}
				})();
				await new Promise((r) => setTimeout(r, 30));
				expect(hangingRes, '响应头应已到达').not.toBeNull();
				controller.abort();
				await expect(consumed).rejects.toThrow(/请求已取消/);
				expect(mockRequestUrl).not.toHaveBeenCalled();
			} finally {
				hangingRes = null;
				mockHttpBehavior = 'error';
			}
		}, 1500);

		it('signal 已 aborted - 不发请求直接抛错', async () => {
			mockHttpBehavior = 'pending';
			try {
				const llm = new OpenAICompatLLM({
					apiBase: 'http://test',
					apiKey: 'sk-test',
					model: 'deepseek-chat',
				});
				const controller = new AbortController();
				controller.abort();
				const req: ChatRequest = {
					messages: [{ role: 'user', content: 'Hi' }],
					signal: controller.signal,
				};

				await expect(async () => {
					for await (const _delta of llm.chat(req)) {
						void _delta;
					}
				}).rejects.toThrow();
				expect(mockRequestUrl).not.toHaveBeenCalled();
			} finally {
				mockHttpBehavior = 'error';
			}
		}, 3000);
});

// 关键路径:两条公开入口使用同一数据集，保证降级不会改变分类。
describe.each(['sse','fallback'] as const)('参数契约公开入口 %s',path => {
	beforeEach(() => { mockRequestUrl.mockReset(); mockHttpBehavior=path==='sse'? 'sse':'error'; mockSseText=''; capturedStreamBody=''; });
	function response(raw: string,finish?: string) {
		return [
			{ choices: [{ delta: { tool_calls: [{ index: 0,id: 'call-1',function: { name: 'apply_patch',arguments: raw.slice(0,3) } }] } }] },
			{ choices: [{ delta: { tool_calls: [{ index: 0,function: { arguments: raw.slice(3) } }] } }] },
			{ choices: [{ delta: {},...(finish? { finish_reason: finish }:{}) }] },
		].map(x => `data: ${JSON.stringify(x)}\n\n`).join('')+'data: [DONE]\n\n';
	}
	it.each([
		['*** Begin Patch\n*** End of Patch','tool_calls','invalid-json'],
		['*** Begin Patch\n*** Update File: notes/a.md\n@@\n-乙\n+乙二\n*** End Patch','tool_calls','invalid-json'],
		['{"patch":','length','output-limit'],['[]','tool_calls','invalid-shape'],
		['null','tool_calls','invalid-shape'],['"abc"','tool_calls','invalid-shape'],
		['1','tool_calls','invalid-shape'],['true','tool_calls','invalid-shape'],
		['{"patch":"text"}','tool_calls',null],['{"raw":"MCP business input"}','tool_calls',null],
		['*** Begin Patch',undefined,'invalid-json'],
	])('参数解析 - %s 和 %s - 共享分类 %s',async (raw,finish,kind) => {
		mockSseText=response(raw as string,finish as string|undefined);
		mockRequestUrl.mockResolvedValue({ status: 200,text: mockSseText });
		const llm=new OpenAICompatLLM({ apiBase: 'https://example.com',apiKey: 'test',model: 'test' });
		const calls=[]; for await(const delta of llm.chat({ messages: [{ role: 'user',content: '调用' }] })) if(delta.toolCall) calls.push(delta.toolCall);
		expect(calls).toHaveLength(1); expect(calls[0]?.argsIssue?.kind??calls[0]?.argsIssue).toBe(kind);
		expect(calls[0]?.args).toEqual(kind? {}:JSON.parse(raw as string));
	});
	it.each([[true,true],[true,false],[false,true],[false,false]])('出站请求 - reload %s 新元数据 %s - 失败协议移除且合法 raw 正常',async (reload,modern) => {
		mockSseText='data: [DONE]\n\n'; mockRequestUrl.mockResolvedValue({ status: 200,text: mockSseText });
		const messages=[
			{ role: 'user' as const,content: '修改' },
			{ role: 'assistant' as const,content: '正文',reasoning: '思考',toolCallId: 'bad',toolName: 'apply_patch',toolArgs: modern? {}:{ raw: '私有失败参数' },...(modern? { toolArgsIssue: { kind: 'invalid-json' as const,raw: '私有失败参数' } }:{}) },
			{ role: 'tool' as const,content: 'Error: 拒绝',toolCallId: 'bad' },
			{ role: 'assistant' as const,content: '',reasoning: '有效思考',toolCallId: 'good',toolName: 'mcp',toolArgs: { raw: '合法业务' },toolArgsIssue: null },
			{ role: 'tool' as const,content: '结果',toolCallId: 'good' },
		];
		const llm=new OpenAICompatLLM({ apiBase: 'https://example.com',apiKey: 'test',model: 'test' });
		for await(const delta of llm.chat({ messages: reload? JSON.parse(JSON.stringify(messages)):messages })) void delta;
		const body=JSON.parse(path==='sse'? capturedStreamBody:mockRequestUrl.mock.calls[0]![0].body);
		expect(JSON.stringify(body.messages)).not.toMatch(/私有失败参数|"bad"/);
		expect(body.messages.find((m: { content: string }) => m.content?.includes('正文'))?.reasoning_content).toBe('思考');
		const good=body.messages.find((m: { tool_calls?: unknown[] }) => m.tool_calls);
		expect(JSON.parse(good.tool_calls[0].function.arguments)).toEqual({ raw: '合法业务' });
		expect(body.messages.find((m: { tool_call_id?: string }) => m.tool_call_id==='good')).toBeDefined();
	});
});

describe('OpenCode Go 会话头', () => {
	beforeEach(() => {
		mockRequestUrl.mockReset();
		mockHttpBehavior = 'error';
		mockSseText = '';
		capturedStreamBody = '';
	});

	async function collectOnce(llm: OpenAICompatLLM): Promise<void> {
		mockRequestUrl.mockResolvedValueOnce({ status: 200, text: buildSseText(['data: [DONE]']) });
		for await (const delta of llm.chat({ messages: [{ role: 'user', content: 'hi' }] })) void delta;
	}

	function lastHeaders(): Record<string, string> {
		const call = mockRequestUrl.mock.calls.at(-1)?.[0] as { headers?: Record<string, string> } | undefined;
		return call?.headers ?? {};
	}

	it('opencode 域名 - 自动带上会话头 - 同一实例多次请求保持一致', async () => {
		const llm = new OpenAICompatLLM({ apiBase: 'https://opencode.ai/zen/go', apiKey: 'k', model: 'm' });
		await collectOnce(llm);
		const first = lastHeaders()['x-opencode-session'];
		expect(first).toMatch(/^[0-9a-f-]{36}$/);
		await collectOnce(llm);
		expect(lastHeaders()['x-opencode-session']).toBe(first);
	});

	it('opencode 子域 - 同样注入 - 其他域名不注入', async () => {
		const sub = new OpenAICompatLLM({ apiBase: 'https://go.opencode.ai/v1', apiKey: 'k', model: 'm' });
		await collectOnce(sub);
		expect(lastHeaders()['x-opencode-session']).toBeDefined();

		const other = new OpenAICompatLLM({ apiBase: 'https://api.deepseek.com', apiKey: 'k', model: 'm' });
		await collectOnce(other);
		expect(lastHeaders()['x-opencode-session']).toBeUndefined();
	});

	it('显式配置的请求头 - 原样透传 - 用户值优先于自动注入', async () => {
		const llm = new OpenAICompatLLM({
			apiBase: 'https://opencode.ai/zen/go',
			apiKey: 'k',
			model: 'm',
			headers: { 'X-Opencode-Session': 'caller-value', 'X-Tenant': 't1' },
		});
		await collectOnce(llm);
		const headers = lastHeaders();
		expect(headers['X-Tenant']).toBe('t1');
		expect(headers['x-opencode-session']).toBeUndefined();
		expect(Object.entries(headers).filter(([name]) => name.toLowerCase() === 'x-opencode-session').map(([, v]) => v)).toEqual(['caller-value']);
	});
});

describe('工具批次的出站协议', () => {
	type Msg = ChatRequest['messages'][number];
	function pair(id: string, reasoning?: string, batch?: string, content = ''): Msg[] {
		return [
			{ role: 'assistant', content, toolName: 'read_note', toolCallId: id, toolArgs: { path: id }, reasoning, toolBatchId: batch },
			{ role: 'tool', content: 'result-' + id, toolCallId: id },
		];
	}
	function wire(messages: Msg[]) {
		const adapter = new OpenAICompatLLM({ apiBase: 'https://example.com', apiKey: 'test', model: 'model' });
		return (adapter as unknown as {
			buildRequestBody(req: ChatRequest): { messages: Array<Record<string, unknown>> };
		}).buildRequestBody({ messages }).messages;
	}

	it.each([true, false])('批量读取 - 旧会话 %s - 只回传一份思考和全部调用、结果', legacy => {
		const ids = ['a', 'b', 'c', 'd'];
		const input = ids.flatMap((id, i) => pair(id, legacy || !i ? '分析' : undefined, legacy ? undefined : 'batch', i ? '' : '先查'));
		const before = structuredClone(input);
		expect(wire(input)).toEqual([
			{ role: 'assistant', content: '先查', reasoning_content: '分析', tool_calls: ids.map(id => ({
				id, type: 'function', function: { name: 'read_note', arguments: JSON.stringify({ path: id }) },
			})) },
			...ids.map(id => ({ role: 'tool', content: 'result-' + id, tool_call_id: id })),
		]);
		expect(input).toEqual(before);
	});

	it('旧批次 - 多次投影 - 幂等且不改写会话，残缺调用保持独立', () => {
		const history = [...pair('a', '思考'), ...pair('b', '思考'), pair('c', '思考')[0]!];
		const projected = dedupeToolReasoning(history);
		expect(projected.filter(msg => msg.reasoning)).toHaveLength(2);
		expect(projected[0]?.toolBatchId).toBeTruthy();
		expect(projected[2]?.toolBatchId).toBe(projected[0]?.toolBatchId);
		expect(projected[4]).toEqual(history[4]);
		expect(history.filter(msg => msg.reasoning)).toHaveLength(3);
		expect(dedupeToolReasoning(projected)).toEqual(projected);
		expect(wire(projected)).toEqual(wire(history));
	});

	it('同批无思考 - 只根据批次标记合并 - 不注入推理字段', () => {
		const messages = wire([...pair('a', undefined, 'batch'), ...pair('b', undefined, 'batch')]);
		expect(messages).toHaveLength(3);
		expect(messages[0]?.tool_calls).toHaveLength(2);
		expect(messages[0]).not.toHaveProperty('reasoning_content');
	});

	it('旧会话 - 缺少同批证据或两个批次相邻 - 不丢失独立步骤', () => {
		for (const input of [
			[...pair('a'), ...pair('b')],
			[...pair('a', '甲'), ...pair('b', '乙')],
			[...pair('a', '甲'), ...pair('b', '甲', undefined, '新步骤')],
			[...pair('a', '甲'), ...pair('a', '甲')],
			[...pair('a', '甲', 'x'), ...pair('b', '甲', 'y')],
			[...pair('a', '甲'), { role: 'user' as const, content: '再来' }, ...pair('b', '甲')],
			[...pair('a', '甲'), { role: 'system' as const, content: '新指令' }, ...pair('b', '甲')],
		]) {
			expect(wire(input).filter(msg => msg.tool_calls)).toHaveLength(2);
		}
	});

	it('首个工具参数错误 - 保留说明和思考并只上送有效调用', () => {
		const input = [...pair('bad', '分析', 'batch'), ...pair('good', undefined, 'batch')];
		input[0]!.toolArgsIssue = { kind: 'invalid-json', raw: '私密信息' };
		const messages = wire(input);
		expect(JSON.stringify(messages)).not.toContain('私密信息');
		expect(messages).toEqual([
			expect.objectContaining({ role: 'assistant', content: expect.stringContaining('未执行'), reasoning_content: '分析',
				tool_calls: [expect.objectContaining({ id: 'good' })] }),
			{ role: 'tool', content: 'result-good', tool_call_id: 'good' },
		]);
	});

	it('不同步骤复用调用编号，失败记录不能移除下一步的成功结果', () => {
		const input = [...pair('same', '分析', 'step1'), ...pair('same', '重试', 'step2')];
		input[0]!.toolArgsIssue = { kind: 'invalid-json', raw: '私密信息' };
		const messages = wire(input);
		expect(messages).toHaveLength(3);
		expect(messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'same', content: 'result-same' });
	});

	it('同一步中途激活技能，技能指令在配对结果后出现', () => {
		const skill: Msg = { role: 'system', content: '[skill:demo]\n规则' };
		const messages = wire([...pair('a', '分析', 'batch'), skill, ...pair('b', undefined, 'batch')]);
		expect(messages[0]?.tool_calls).toHaveLength(2);
		expect(messages.map(m => m.role)).toEqual(['assistant', 'tool', 'tool', 'system']);
		expect(messages.at(-1)).toEqual(skill);
	});
});
