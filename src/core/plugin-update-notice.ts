/**
 * @file src/core/plugin-update-notice.ts
 * @description 在单个插件实例内共享正式版提醒与检查调度
 * @module core/plugin-update-notice
 * @depends utils/path-safety
 */

import { RATEL_PLUGIN_ID } from '../utils/path-safety';

const INITIAL_DELAY_MS = 3_000;
const TIMEOUT_MS = 8_000;
const REFRESH_MS = 6 * 60 * 60 * 1_000;
// 前两次失败提前重试，之后沿用正常检查间隔。
const RETRY_DELAYS_MS = [30 * 60 * 1_000, 2 * 60 * 60 * 1_000];

type Listener = (version: string | null) => void;
type Version = [number, number, number];
type Check = { deadline: number };

/** 聊天视图订阅最新版本，插件卸载时统一结束服务。 */
export interface PluginUpdateNotice {
	subscribe(listener: Listener): () => void;
	openSettings(): boolean;
	dispose(): void;
}

function parseStable(version: string): Version | null {
	const parts = version.split('.');
	// 正式版只认三段十进制整数，无前导零、预览标签或构建后缀。
	if (parts.length !== 3 || !parts.every(part => /^(0|[1-9]\d*)$/.test(part))) return null;
	const parsed: Version = [Number(parts[0]), Number(parts[1]), Number(parts[2])];
	return parsed.every(Number.isSafeInteger) ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/** 无效清单返回 undefined，只有有效清单才能用 null 撤回旧提醒。 */
function updateFromManifest(value: unknown, installed: Version): string | null | undefined {
	if (!isRecord(value) || value.schemaVersion !== 1 || value.pluginId !== RATEL_PLUGIN_ID) return undefined;
	const { latestStable, versions } = value;
	if (typeof latestStable !== 'string' || !Array.isArray(versions)) return undefined;
	const latest = parseStable(latestStable);
	if (!latest || !versions.some(item => isRecord(item) && item.pluginVersion === latestStable)) return undefined;
	const difference = latest[0] - installed[0] || latest[1] - installed[1] || latest[2] - installed[2];
	return difference > 0 ? latestStable : null;
}

/**
 * 只有聊天视图订阅时才安排检查，实例之间不共用缓存。
 *
 * @param installedVersion - 当前插件实际加载的版本
 * @param readManifest - 只读取官网公开版本清单
 * @returns 新订阅立即收到当前提醒，最后一个订阅退出后停止计时
 */
export function createUpdateSubscription(
	installedVersion: string,
	readManifest: () => Promise<unknown>,
): Pick<PluginUpdateNotice, 'subscribe' | 'dispose'> {
	const installed = parseStable(installedVersion);
	const listeners = new Set<Listener>();
	let current: string | null = null;
	let active: Check | undefined;
	let nextCheckAt: number | undefined;
	let consecutiveFailures = 0;
	let timer: number | undefined;
	let disposed = false;

	function schedule() {
		window.clearTimeout(timer);
		if (!installed || listeners.size === 0) return;
		// 关键路径:关闭后重开仍沿用原请求的截止时间或上次检查的缓存期限。
		const due = active?.deadline ?? nextCheckAt;
		timer = window.setTimeout(() => {
			if (active) finish(active, undefined);
			else void check(installed);
		}, due === undefined ? INITIAL_DELAY_MS : Math.max(0, due - Date.now()));
	}

	async function check(local: Version) {
		const request = { deadline: Date.now() + TIMEOUT_MS };
		active = request;
		schedule();
		let result: string | null | undefined;
		try {
			result = updateFromManifest(await readManifest(), local);
		} catch {
			// 断网和无效响应一样静默退避，不干扰聊天。
			result = undefined;
		}
		finish(request, result);
	}

	function finish(request: Check, result: string | null | undefined) {
		// 关键路径:宿主请求无法取消。卸载、超时或重试后，旧响应不得改写提醒。
		if (active !== request) return;
		active = undefined;
		const now = Date.now();
		if (now >= request.deadline) result = undefined;
		let delay = REFRESH_MS;
		if (result === undefined) {
			delay = RETRY_DELAYS_MS[consecutiveFailures] ?? REFRESH_MS;
			consecutiveFailures++;
		} else {
			// 有效清单即使没有新版本，也说明检查已经恢复。
			consecutiveFailures = 0;
		}
		nextCheckAt = Math.min(now, request.deadline) + delay;
		schedule();
		if (result === undefined || result === current) return;
		current = result;
		for (const listener of listeners) listener(current);
	}

	return {
		subscribe(listener) {
			if (disposed) return () => {};
			listeners.add(listener);
			listener(current);
			if (listeners.size === 1) schedule();
			return () => {
				listeners.delete(listener);
				if (listeners.size === 0) window.clearTimeout(timer);
			};
		},
		dispose() {
			disposed = true;
			active = undefined;
			listeners.clear();
			window.clearTimeout(timer);
		},
	};
}
