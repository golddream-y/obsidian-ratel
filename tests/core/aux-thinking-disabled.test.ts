/**
 * @file tests/core/aux-thinking-disabled.test.ts
 * @description 辅助短任务默认关闭 thinking — 查询改写、意图分类、重排
 * @module tests/core/aux-thinking-disabled
 */

import { describe, it, expect } from 'vitest';
import { rewriteQuery } from '../../src/core/query-rewriter';
import { classifyIntent } from '../../src/core/intent-classifier';
import { LlmReranker } from '../../src/adapters/reranker-llm';
import type { ChatDelta, ChatRequest, LLMClient } from '../../src/ports/llm';

/** 记录最后一次请求的 options,并按需返回一段文本。 */
function makeCapturingLlm(output: string) {
	const requests: ChatRequest[] = [];
	const llm: LLMClient = {
		async *chat(req: ChatRequest): AsyncIterable<ChatDelta> {
			requests.push(req);
			yield { text: output };
		},
		supportsImages: false,
		countTokens: () => 10,
	};
	return { llm, requests };
}

describe('辅助任务的 thinking 策略', () => {
	it('查询改写 - 显式 disabled', async () => {
		const { llm, requests } = makeCapturingLlm('改写一\n改写二');

		await rewriteQuery('原问题', { llm });

		expect(requests).toHaveLength(1);
		expect(requests[0]!.options?.thinking).toBe('disabled');
	});

	it('意图分类 - 显式 disabled', async () => {
		const { llm, requests } = makeCapturingLlm('rag');

		await classifyIntent('找一下笔记', { llm });

		expect(requests).toHaveLength(1);
		expect(requests[0]!.options?.thinking).toBe('disabled');
	});

	it('重排 - 显式 disabled', async () => {
		const { llm, requests } = makeCapturingLlm('[{"id":"a","score":0.9}]');
		const reranker = new LlmReranker({
			llm,
			maxCandidates: 5,
			maxCharsPerDoc: 200,
		});

		await reranker.rerank('查询', [{ id: 'a', text: '正文' }], 1);

		expect(requests).toHaveLength(1);
		expect(requests[0]!.options?.thinking).toBe('disabled');
	});
});
