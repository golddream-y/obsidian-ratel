/**
 * @file src/skills/store/with-timeout.ts
 * @description 商店网络请求超时 — 索引与 tarball 下载共用(S-SKILL-STORE §5.1)
 * @module skills/store/with-timeout
 * @depends none
 */

/** 超时错误 — 调用方按类型区分为可识别失败。 */
export class TimeoutError extends Error {
	constructor(readonly timeoutMs: number) {
		super(`timeout after ${timeoutMs}ms`);
		this.name = 'TimeoutError';
	}
}

/**
 * 给任意 promise 加超时;超时后拒绝 `TimeoutError`,原 promise 的结果被忽略。
 *
 * 关键路径:`window.setTimeout` 兼容 Obsidian 弹出窗口;清理定时器避免残留。
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new TimeoutError(timeoutMs)), timeoutMs);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(err: unknown) => {
				window.clearTimeout(timer);
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}
