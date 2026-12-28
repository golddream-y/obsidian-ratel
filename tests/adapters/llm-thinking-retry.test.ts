/**
 * @file tests/adapters/llm-thinking-retry.test.ts
 * @description 请求体 thinking 默认值、端点能力门控、400 去掉字段重试一次（不重复产出）
 * @module tests/adapters/llm-thinking-retry
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { OpenAICompatLLM } from '../../src/adapters/llm-openai-compat';
import {
	isThinkingUnsupportedForSession,
	resetThinkingSessionMemory,
} from '../../src/adapters/thinking-policy';
import type { ChatDelta, ChatRequest } from '../../src/ports/llm';

const okSse = [
	'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
	'data: [DONE]\n\n',
];

const rejectBody =
	'{"error":{"message":"Unrecognized request argument supplied: thinking","type":"invalid_request_error"}}';

/** 取私有 buildRequestBody 的请求体。 */
function buildBody(
	apiBase: string,
	model: string,
	options?: ChatRequest['options'],
): Record<string, unknown> {
	const adapter = new OpenAICompatLLM({ apiBase, apiKey: 'sk-test', model });
	return (
		adapter as unknown as {
			buildRequestBody: (req: ChatRequest) => Record<string, unknown>;
		}
	).buildRequestBody({ messages: [{ role: 'user', content: 'hi' }], options });
}

/** 收集流式增量。 */
async function collect(stream: AsyncIterable<ChatDelta>): Promise<ChatDelta[]> {
	const deltas: ChatDelta[] = [];
	for await (const delta of stream) deltas.push(delta);
	return deltas;
}

describe('thinking 请求体策略', () => {
	beforeEach(() => {
		resetThinkingSessionMemory();
	});

	it('主循环未指定 - 默认下发 enabled', () => {
		expect(buildBody('https://api.deepseek.com', 'deepseek-chat').thinking).toEqual({
			type: 'enabled',
		});
	});

	it('辅助任务显式 disabled - 按 disabled 下发', () => {
		expect(
			buildBody('https://api.deepseek.com', 'deepseek-chat', { thinking: 'disabled' })
				.thinking,
		).toEqual({ type: 'disabled' });
	});

	it('已知不支持端点 - 省略字段 - 不发 disabled', () => {
		expect(buildBody('https://api.openai.com/v1', 'gpt-4o').thinking).toBeUndefined();
		expect(buildBody('http://localhost:11434/v1', 'qwen3', { thinking: 'disabled' }).thinking)
			.toBeUndefined();
	});

	it('未知端点 - 先按支持发送', () => {
		expect(buildBody('https://llm-gateway.example/v1', 'custom').thinking).toEqual({
			type: 'enabled',
		});
	});
});

describe('未知端点 400 回退', () => {
	beforeEach(() => {
		resetThinkingSessionMemory();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		{code:400,perRequest:true}, {code:0,perRequest:true},
		{code:400,perRequest:false}, {code:0,perRequest:false},
	])('单次核验 - 请求级 $perRequest 接口失败 $code - 不重发或降级', async ({code,perRequest}) => {
		const adapter = new OpenAICompatLLM({
			apiBase: 'https://llm-gateway.example/v1', apiKey: '', model: 'custom-model', singleAttempt: !perRequest,
		});
		const request = vi.fn(async () => {
			if (!code) throw new Error('断开');
			return {stream: Readable.from([rejectBody]), statusCode: code};
		});
		const fallback = vi.fn();
		Object.assign(adapter,{requestStream:request, chatViaRequestUrl:fallback});
		await expect(collect(adapter.chat({messages:[{role:'user',content:'hi'}],singleAttempt:perRequest}))).rejects.toThrow();
		expect(request).toHaveBeenCalledOnce();
		expect(fallback).not.toHaveBeenCalled();
	});

	it('400 与 thinking 相关 - 去掉字段重试一次 - 只产出一次内容', async () => {
		const adapter = new OpenAICompatLLM({
			apiBase: 'https://llm-gateway.example/v1',
			apiKey: 'sk-test',
			model: 'custom-model',
		});
		const bodies: string[] = [];
		let call = 0;
		(adapter as unknown as { requestStream: unknown }).requestStream = vi.fn(
			async (_url: URL, options: { body: string }) => {
				bodies.push(options.body);
				call += 1;
				return call === 1
					? { stream: Readable.from([rejectBody]), statusCode: 400 }
					: { stream: Readable.from(okSse), statusCode: 200 };
			},
		);

		const deltas = await collect(
			adapter.chat({ messages: [{ role: 'user', content: 'hi' }] }),
		);

		expect(call).toBe(2);
		expect(bodies[0]).toContain('"thinking"');
		expect(bodies[1]).not.toContain('"thinking"');
		expect(deltas.filter((delta) => delta.text)).toHaveLength(1);
		expect(deltas.filter((delta) => delta.toolCall)).toHaveLength(0);
		// 本会话记住该端点不支持
		expect(isThinkingUnsupportedForSession('https://llm-gateway.example/v1', 'custom-model')).toBe(
			true,
		);
	});

	it('400 与 thinking 无关 - 不重试直接报错', async () => {
		const adapter = new OpenAICompatLLM({
			apiBase: 'https://llm-gateway.example/v1',
			apiKey: 'sk-test',
			model: 'custom-model',
		});
		let call = 0;
		(adapter as unknown as { requestStream: unknown }).requestStream = vi.fn(async () => {
			call += 1;
			return {
				stream: Readable.from(['{"error":{"message":"model not found"}}']),
				statusCode: 400,
			};
		});

		await expect(
			collect(adapter.chat({ messages: [{ role: 'user', content: 'hi' }] })),
		).rejects.toThrow(/400/);
		expect(call).toBe(1);
	});
});
