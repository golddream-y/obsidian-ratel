/**
 * @file tests/adapters/thinking-policy.test.ts
 * @description thinking 下发策略 — 端点能力判定、会话记忆与 400 回退识别
 * @module tests/adapters/thinking-policy
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
	isThinkingFieldRejection,
	isThinkingUnsupportedForSession,
	markThinkingUnsupportedForSession,
	resetThinkingSessionMemory,
	resolveThinkingCapability,
	shouldSendThinkingField,
} from '../../src/adapters/thinking-policy';

describe('resolveThinkingCapability', () => {
	it('DeepSeek 官方端点 - 支持', () => {
		expect(resolveThinkingCapability('https://api.deepseek.com', 'deepseek-chat')).toBe(
			'supported',
		);
	});

	it('网关上的 deepseek 模型 - 按模型名判支持', () => {
		expect(resolveThinkingCapability('https://gateway.example/v1', 'deepseek-v4-pro')).toBe(
			'supported',
		);
	});

	it('本机 Ollama - 不支持', () => {
		expect(resolveThinkingCapability('http://localhost:11434/v1', 'qwen3')).toBe(
			'unsupported',
		);
	});

	it('OpenAI 与 Azure 官方端点 - 不支持', () => {
		expect(resolveThinkingCapability('https://api.openai.com/v1', 'gpt-4o')).toBe(
			'unsupported',
		);
		expect(
			resolveThinkingCapability('https://demo.openai.azure.com/openai/v1', 'gpt-4o'),
		).toBe('unsupported');
	});

	it('自建聚合网关 - 未知 - 先按支持发', () => {
		const apiBase = 'https://llm-gateway.example/v1';
		expect(resolveThinkingCapability(apiBase, 'custom-model')).toBe('unknown');
		expect(shouldSendThinkingField(apiBase, 'custom-model')).toBe(true);
	});
});

describe('会话内不支持记忆', () => {
	beforeEach(() => {
		resetThinkingSessionMemory();
	});

	it('标记后不再下发 - 只影响该端点与模型', () => {
		const apiBase = 'https://llm-gateway.example/v1';
		markThinkingUnsupportedForSession(apiBase, 'custom-model');

		expect(isThinkingUnsupportedForSession(apiBase, 'custom-model')).toBe(true);
		expect(shouldSendThinkingField(apiBase, 'custom-model')).toBe(false);
		// 其它模型不受牵连
		expect(shouldSendThinkingField(apiBase, 'other-model')).toBe(true);
	});

	it('未标记时 - 已知支持与未知端点都下发', () => {
		expect(shouldSendThinkingField('https://api.deepseek.com', 'deepseek-chat')).toBe(true);
		expect(shouldSendThinkingField('https://llm-gateway.example/v1', 'x')).toBe(true);
		expect(shouldSendThinkingField('https://api.openai.com/v1', 'gpt-4o')).toBe(false);
	});
});

describe('isThinkingFieldRejection', () => {
	it('400 + 明确提到 thinking - 判定为字段被拒', () => {
		expect(
			isThinkingFieldRejection(400, '{"error":{"message":"Unrecognized request argument: thinking"}}'),
		).toBe(true);
		expect(isThinkingFieldRejection(400, 'thinking is not supported for this model')).toBe(
			true,
		);
	});

	it('400 + 未知字段措辞 - 判定为字段被拒', () => {
		expect(isThinkingFieldRejection(400, 'unknown field: foo')).toBe(true);
	});

	it('非 400 或与字段无关的错误 - 不重试', () => {
		expect(isThinkingFieldRejection(500, 'unknown field: thinking')).toBe(false);
		expect(isThinkingFieldRejection(401, 'Invalid API key')).toBe(false);
		expect(isThinkingFieldRejection(400, 'model not found')).toBe(false);
	});
});
