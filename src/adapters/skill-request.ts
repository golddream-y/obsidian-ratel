/**
 * @file src/adapters/skill-request.ts
 * @description 保持商店响应懒读取，下载压缩包时不触发 JSON 解析。
 * @module adapters/skill-request
 */
import type { RequestUrlLikeResponse } from '../skills/store/skill-index';

/** 只在清单或注册表需要文本时读取，注册表复用安装器的 JSON 解析和错误处理。 */
export function adaptStoreResponse(response: { status: number; text: string; arrayBuffer: ArrayBuffer }): RequestUrlLikeResponse {
	return {
		status: response.status,
		get text() {return response.text;},
		get arrayBuffer() {return response.arrayBuffer;},
	};
}
