/**
 * @file tests/adapters/plugin-update-notice.test.ts
 * @description 以模拟宿主和时钟验证正式版检查、共享订阅及设置跳转
 * @module tests/adapters/plugin-update-notice
 */

import type { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluginUpdateNotice } from '../../src/adapters/plugin-update-notice';

const requestUrl = vi.hoisted(() => vi.fn());
vi.mock('obsidian', () => ({ requestUrl }));

const SIX_HOURS = 6 * 60 * 60 * 1_000;
const TWO_HOURS = 2 * 60 * 60 * 1_000;
const HALF_HOUR = 30 * 60 * 1_000;

function manifest(version = '2.10.0') {
	return {
		schemaVersion: 1,
		pluginId: 'ratel-vault',
		latestStable: version,
		versions: [{ pluginVersion: version, manifest: version + '/manifest.json' }],
		previews: [],
	};
}

function response(json: unknown = manifest(), status = 200) {
	return { status, json };
}

function pendingRequest() {
	let resolve!: (value: ReturnType<typeof response>) => void;
	requestUrl.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
	return resolve;
}

function service(installed = '2.9.9', setting?: unknown) {
	return createPluginUpdateNotice({ setting } as unknown as App, installed);
}

beforeEach(() => {
	vi.useFakeTimers();
	requestUrl.mockReset().mockResolvedValue(response());
});

afterEach(() => {
	vi.useRealTimers();
});

describe('插件更新提醒', () => {
	it('检查版本 - 多个视图订阅 - 延迟三秒只向固定地址发送一次无参数 GET', async () => {
		const notice = service();
		await vi.advanceTimersByTimeAsync(SIX_HOURS);
		const first = vi.fn();
		const second = vi.fn();
		notice.subscribe(first);
		await vi.advanceTimersByTimeAsync(2_999);
		notice.subscribe(second);
		expect(requestUrl).not.toHaveBeenCalled();
		expect(first).toHaveBeenCalledWith(null);
		await vi.advanceTimersByTimeAsync(1);
		expect(requestUrl).toHaveBeenCalledExactlyOnceWith({
			method: 'GET',
			url: 'https://golddream-y.github.io/obsidian-ratel/api/manifest.json',
			throw: false,
		});
		expect(first).toHaveBeenLastCalledWith('2.10.0');
		expect(second).toHaveBeenLastCalledWith('2.10.0');
	});

	it.each(['2.10.0', '2.10.1', '3.0.0'])('检查版本 - 本机为 %s - 无提醒并缓存六小时', async (version) => {
		const listener = vi.fn();
		service(version).subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000 + SIX_HOURS - 1);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
		expect(requestUrl).toHaveBeenCalledTimes(1);
	});

	it.each(['2.1.0-beta.1', '2.1', '2.1.0+dev', ''])('检查版本 - 本机非正式版 %s - 跳过检查', async (version) => {
		const listener = vi.fn();
		service(version).subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
		expect(requestUrl).not.toHaveBeenCalled();
	});

	it.each([
		['结构版本错误', response({ ...manifest(), schemaVersion: 2 })],
		['其他插件', response({ ...manifest(), pluginId: 'other' })],
		['目标只在预览列表', response({ ...manifest(), versions: [], previews: manifest().versions })],
		['目标和正式列表不符', response({ ...manifest(), versions: manifest('2.9.9').versions })],
		['预览版本', response(manifest('3.0.0-beta.1'))],
		['含构建信息', response(manifest('3.0.0+preview'))],
		['段数不对', response(manifest('3.1'))],
		['前导零', response(manifest('3.01.0'))],
		['清单为空', response(null)],
		['响应失败', response(manifest(), 503)],
	] as const)('检查版本 - %s - 忽略并在半小时后重试', async (_name, invalid) => {
		requestUrl.mockResolvedValueOnce(invalid);
		const listener = vi.fn();
		service().subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000 + HALF_HOUR - 1);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
		expect(requestUrl).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
	});

	it('连续失败 - 超时、无效清单和断网 - 依次等半小时、两小时，之后每六小时再试', async () => {
		const late = pendingRequest();
		requestUrl.mockResolvedValueOnce(response(null)).mockRejectedValue(new Error('离线'));
		const notice = service();
		const close = notice.subscribe(vi.fn());
		await vi.advanceTimersByTimeAsync(3_000 + 8_000 + HALF_HOUR - 1);
		expect(requestUrl).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(requestUrl).toHaveBeenCalledTimes(2);
		close();
		late(response());
		await vi.advanceTimersByTimeAsync(HALF_HOUR);
		const listener = vi.fn();
		notice.subscribe(listener);
		await vi.advanceTimersByTimeAsync(TWO_HOURS - HALF_HOUR - 1);
		expect(requestUrl).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		for (const count of [3, 4]) {
			await vi.advanceTimersByTimeAsync(SIX_HOURS - 1);
			expect(requestUrl).toHaveBeenCalledTimes(count);
			await vi.advanceTimersByTimeAsync(1);
			expect(requestUrl).toHaveBeenCalledTimes(count + 1);
		}
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
	});

	it('恢复检查 - 成功读取同版清单 - 六小时后若再次失败，从半小时开始重试', async () => {
		requestUrl.mockResolvedValueOnce(response(null))
			.mockResolvedValueOnce(response(manifest('2.9.9')))
			.mockRejectedValueOnce(new Error('离线'));
		const listener = vi.fn();
		service().subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000 + HALF_HOUR + SIX_HOURS - 1);
		expect(requestUrl).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(HALF_HOUR);
		expect(requestUrl).toHaveBeenCalledTimes(3);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
		await vi.advanceTimersByTimeAsync(1);
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
	});

	it('刷新提醒 - 官网暂时不可达 - 保留已确认版本直到读到有效清单', async () => {
		requestUrl.mockResolvedValueOnce(response()).mockRejectedValueOnce(new Error('离线'))
			.mockResolvedValueOnce(response(manifest('2.9.9')));
		const listener = vi.fn();
		service().subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000 + SIX_HOURS + HALF_HOUR - 1);
		expect(requestUrl).toHaveBeenCalledTimes(2);
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
		await vi.advanceTimersByTimeAsync(1);
		expect(listener).toHaveBeenLastCalledWith(null);
	});

	it('共享缓存 - 关闭全部视图再打开 - 立即复用版本并按剩余时间刷新', async () => {
		const notice = service();
		const close = notice.subscribe(vi.fn());
		await vi.advanceTimersByTimeAsync(3_000);
		close();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(SIX_HOURS - 1);
		const listener = vi.fn();
		notice.subscribe(listener);
		expect(listener).toHaveBeenCalledExactlyOnceWith('2.10.0');
		expect(requestUrl).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(requestUrl).toHaveBeenCalledTimes(2);
	});

	it('复用在途请求 - 关闭后重开 - 取消旧回调并向新视图交付一次结果', async () => {
		const resolve = pendingRequest();
		const notice = service();
		const first = vi.fn();
		const close = notice.subscribe(first);
		await vi.advanceTimersByTimeAsync(3_000);
		close();
		expect(vi.getTimerCount()).toBe(0);
		const second = vi.fn();
		notice.subscribe(second);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(requestUrl).toHaveBeenCalledTimes(1);
		resolve(response());
		await vi.advanceTimersByTimeAsync(0);
		expect(first).toHaveBeenCalledExactlyOnceWith(null);
		expect(second).toHaveBeenLastCalledWith('2.10.0');
	});

	it('检查超时 - 八秒后才收到旧响应 - 不覆盖重试得到的新结果', async () => {
		const resolve = pendingRequest();
		const listener = vi.fn();
		service().subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000 + 8_000 + HALF_HOUR - 1);
		expect(requestUrl).toHaveBeenCalledTimes(1);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
		await vi.advanceTimersByTimeAsync(1);
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
		resolve(response(manifest('3.0.0')));
		await vi.advanceTimersByTimeAsync(0);
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
	});

	it('检查超时 - 全部视图关闭期间收到迟到响应 - 重开仍按原截止时间退避', async () => {
		const resolve = pendingRequest();
		const notice = service();
		const close = notice.subscribe(vi.fn());
		await vi.advanceTimersByTimeAsync(3_000);
		close();
		await vi.advanceTimersByTimeAsync(8_000 + 1_000);
		resolve(response(manifest('3.0.0')));
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(0);
		const listener = vi.fn();
		notice.subscribe(listener);
		await vi.advanceTimersByTimeAsync(HALF_HOUR - 1_001);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
		await vi.advanceTimersByTimeAsync(1);
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
	});

	it('清理服务 - 请求过程中卸载 - 不再计时、发起请求或回调', async () => {
		const resolve = pendingRequest();
		const notice = service();
		const listener = vi.fn();
		notice.subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000);
		notice.dispose();
		expect(vi.getTimerCount()).toBe(0);
		resolve(response());
		await vi.advanceTimersByTimeAsync(SIX_HOURS);
		expect(requestUrl).toHaveBeenCalledTimes(1);
		expect(listener).toHaveBeenCalledExactlyOnceWith(null);
	});
});

describe('插件更新设置跳转', () => {
	it('打开设置 - 宿主返回目标页 - 直达第三方插件且保留提醒', async () => {
		const openTabById = vi.fn((id: string) => ({ id }));
		const notice = service('2.9.9', { openTabById });
		const listener = vi.fn();
		notice.subscribe(listener);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(notice.openSettings()).toBe(true);
		expect(openTabById).toHaveBeenCalledExactlyOnceWith('community-plugins');
		expect(listener).toHaveBeenLastCalledWith('2.10.0');
	});

	it('打开设置 - 旧版宿主只更新活动页 - 先打开窗口再确认页签', () => {
		const setting = {
			open: vi.fn(),
			activeTab: { id: 'editor' },
			openTabById: vi.fn((id: string) => { setting.activeTab = { id }; }),
		};
		expect(service('2.9.9', setting).openSettings()).toBe(true);
		expect(setting.open).toHaveBeenCalledBefore(setting.openTabById);
	});

	it.each([
		['无设置窗口', undefined],
		['无定位方法', { open: vi.fn() }],
		['无目标页', { openTabById: (): null => null }],
		['无法确认', { openTabById: (): undefined => undefined }],
		['定位到其他页', { openTabById: () => ({ id: 'editor' }) }],
		['宿主报错', { openTabById: () => { throw new Error('定位失败'); } }],
	] as const)('打开设置 - %s - 交给界面提示手动路径', (_name, setting) => {
		expect(service('2.9.9', setting).openSettings()).toBe(false);
	});
});
