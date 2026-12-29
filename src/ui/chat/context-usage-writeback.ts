/**
 * @file src/ui/chat/context-usage-writeback.ts
 * @description message.end 最后一步的 API 用量，仅用于消息统计
 * @module ui/chat/context-usage-writeback
 */

/** message.end payload 的最小形状 */
export type MessageEndPayload = {
	tokens: number;
	promptTokens?: number;
	completionTokens?: number;
	stepPromptTokens?: number;
	stepCompletionTokens?: number;
};

/**
 * 从 message.end 取最后一次请求的实际用量。
 *
 * 每一步的 prompt 都含当时的整段历史。下一轮可能不再携带推理等内容，
 * 状态栏和压缩判断统一使用 tokens 提供的下一轮出站投影。
 *
 * @param payload - message.end 的 payload
 * @returns 最后一步未报告用量时返回 undefined
 */
export function resolveApiUsedTokens(payload: MessageEndPayload): number | undefined {
	if (payload.promptTokens != null && payload.completionTokens != null) {
		return payload.promptTokens + payload.completionTokens;
	}
	return undefined;
}
