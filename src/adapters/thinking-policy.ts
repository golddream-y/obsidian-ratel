/**
 * @file src/adapters/thinking-policy.ts
 * @description thinking 字段的下发策略 — 端点能力判定、会话级不支持记忆、400 回退识别
 * @module adapters/thinking-policy
 * @depends utils
 */

import { isLocalHost } from '../secrets/ratel-secrets';

/** 模型是否接受 `thinking` 字段。 */
export type ThinkingCapability = 'supported' | 'unsupported' | 'unknown';

/** 主循环默认值:DeepSeek V4 默认开思考。 */
export const DEFAULT_MAIN_THINKING = 'enabled' as const;

/** 会话内已确认不支持 thinking 的端点（`apiBase|model`）。 */
const unsupportedEndpoints = new Set<string>();

/** 端点 + 模型的会话键。 */
export function thinkingEndpointKey(apiBase: string, model: string): string {
	return `${apiBase.replace(/\/+$/, '').toLowerCase()}|${model.toLowerCase()}`;
}

/**
 * 判定端点/模型对 `thinking` 字段的支持情况。
 *
 * - `supported`:DeepSeek 官方或模型名带 deepseek 的端点。
 * - `unsupported`:本机 Ollama、OpenAI/Azure/Anthropic/Google 官方端点。
 * - `unknown`:自建网关、聚合服务等 —— 先按支持发送，被 400 拒绝后再记住。
 *
 * @param apiBase - 端点地址
 * @param model - 模型名
 */
export function resolveThinkingCapability(
	apiBase: string,
	model: string,
): ThinkingCapability {
	const base = apiBase.toLowerCase();
	const name = model.toLowerCase();
	if (base.includes('deepseek') || name.includes('deepseek')) return 'supported';
	if (isLocalHost(apiBase)) return 'unsupported';
	try {
		const host = new URL(base).hostname;
		const knownUnsupported = [
			/(^|\.)openai\.com$/,
			/(^|\.)openai\.azure\.com$/,
			/(^|\.)anthropic\.com$/,
			/(^|\.)googleapis\.com$/,
			/(^|\.)generativelanguage\.googleapis\.com$/,
		];
		if (knownUnsupported.some((pattern) => pattern.test(host))) return 'unsupported';
	} catch {
		// 非法地址按未知处理：先发，靠 400 回退兜底。
	}
	return 'unknown';
}

/** 本会话内该端点是否已被确认不支持 thinking。 */
export function isThinkingUnsupportedForSession(apiBase: string, model: string): boolean {
	return unsupportedEndpoints.has(thinkingEndpointKey(apiBase, model));
}

/** 记住该端点不支持 thinking，后续请求不再下发。 */
export function markThinkingUnsupportedForSession(apiBase: string, model: string): void {
	unsupportedEndpoints.add(thinkingEndpointKey(apiBase, model));
}

/** 清空会话记忆 —— 供测试在用例之间复位。 */
export function resetThinkingSessionMemory(): void {
	unsupportedEndpoints.clear();
}

/**
 * 是否在请求体里带 `thinking`。
 *
 * 已知不支持或本会话被拒绝过的端点一律省略字段（发 `disabled` 同样会被判为未知参数）。
 *
 * @param apiBase - 端点地址
 * @param model - 模型名
 */
export function shouldSendThinkingField(apiBase: string, model: string): boolean {
	if (isThinkingUnsupportedForSession(apiBase, model)) return false;
	return resolveThinkingCapability(apiBase, model) !== 'unsupported';
}

/**
 * 判断 HTTP 400 是否由 `thinking` 字段引起，可用于「去掉字段重试一次」。
 *
 * @param status - HTTP 状态码
 * @param detail - 响应体前若干字符
 */
export function isThinkingFieldRejection(status: number, detail: string): boolean {
	if (status !== 400) return false;
	const text = detail.toLowerCase();
	const mentionsThinking = /thinking|reasoning/.test(text);
	const unknownField =
		/unknown|unrecogni[sz]ed|unsupported|not support|invalid|extra field|additional propert/.test(
			text,
		);
	return mentionsThinking || unknownField;
}
