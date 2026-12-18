/**
 * @file tests/skills/store/skill-index.test.ts
 * @description 技能商店索引解析与缓存行为测试(S-SKILL-STORE §12.1/§12.12)
 * @module tests/skills/store/skill-index
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	SkillIndexClient,
	compareSemver,
	isExactSemver,
	isMinAppVersionSatisfied,
	parseSkillIndex,
	type SkillIndexEntry,
	type SkillIndexLoadResult,
} from '../../../src/skills/store/skill-index';

const BASE_ENTRY: SkillIndexEntry = {
	name: 'daily-ledger',
	channel: 'official',
	status: 'active',
	description: '每日台账',
	package: '@acme/ratel-skill-daily-ledger',
	version: '1.2.0',
	integrity: 'sha512-abc123==',
	minAppVersion: '1.6.0',
	hasScripts: false,
};

/** 生成合法索引原文,可替换单个条目。 */
function rawIndex(entries: unknown[] = [BASE_ENTRY]): string {
	return JSON.stringify({ schemaVersion: 1, updatedAt: '2026-12-17T00:00:00Z', skills: entries });
}

describe('索引解析校验', () => {
	it('合法索引 - 解析通过 - 返回强类型条目', () => {
		const result = parseSkillIndex(rawIndex());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.index.skills[0]?.name).toBe('daily-ledger');
	});

	it('schemaVersion 未知 - 整份不可用 - 不降级猜测', () => {
		const result = parseSkillIndex(JSON.stringify({ schemaVersion: 2, updatedAt: '', skills: [] }));
		expect(result).toEqual({ ok: false, code: 'schema' });
	});

	it('JSON 损坏 - 整份不可用', () => {
		expect(parseSkillIndex('{oops')).toEqual({ ok: false, code: 'json' });
	});

	it('version 带 ^ - 该条目非法导致整份不可用', () => {
		const result = parseSkillIndex(rawIndex([{ ...BASE_ENTRY, version: '^1.2.0' }]));
		expect(result).toEqual({ ok: false, code: 'version', detail: 'daily-ledger' });
	});

	it('integrity 非 sha512 - 整份不可用', () => {
		const result = parseSkillIndex(rawIndex([{ ...BASE_ENTRY, integrity: 'sha1-abc' }]));
		expect(result).toEqual({ ok: false, code: 'integrity', detail: 'daily-ledger' });
	});

	it('name 非法 - 整份不可用', () => {
		const result = parseSkillIndex(rawIndex([{ ...BASE_ENTRY, name: 'Daily_Ledger' }]));
		expect(result).toEqual({ ok: false, code: 'name' });
	});

	it('缺 description - 整份不可用', () => {
		const result = parseSkillIndex(rawIndex([{ ...BASE_ENTRY, description: '  ' }]));
		expect(result).toEqual({ ok: false, code: 'fields', detail: 'daily-ledger.description' });
	});

	it('同名条目重复 - 整份不可用', () => {
		const result = parseSkillIndex(rawIndex([BASE_ENTRY, { ...BASE_ENTRY }]));
		expect(result).toEqual({ ok: false, code: 'duplicate', detail: 'daily-ledger' });
	});

	it('peers 指向不存在条目 - 整份不一致', () => {
		const result = parseSkillIndex(rawIndex([{ ...BASE_ENTRY, peers: ['missing'] }]));
		expect(result).toEqual({ ok: false, code: 'peers', detail: 'daily-ledger -> missing' });
	});

	it('peers 指向不同 channel - 整份不一致', () => {
		const other = { ...BASE_ENTRY, name: 'weekly-review', channel: 'recommended', package: 'weekly-review' };
		const result = parseSkillIndex(rawIndex([{ ...BASE_ENTRY, peers: ['weekly-review'] }, other]));
		expect(result).toEqual({ ok: false, code: 'peers', detail: 'daily-ledger -> weekly-review' });
	});

	it('条目数超过 200 - 整份不可用', () => {
		const entries = Array.from({ length: 201 }, (_, i) => ({
			...BASE_ENTRY,
			name: `skill-${i}`,
			package: `skill-${i}`,
		}));
		expect(parseSkillIndex(rawIndex(entries))).toEqual({ ok: false, code: 'entryCount' });
	});

	it('minAppVersion 高于当前插件版本 - 判定不可安装', () => {
		expect(isMinAppVersionSatisfied(BASE_ENTRY, '1.5.0')).toBe(false);
		expect(isMinAppVersionSatisfied(BASE_ENTRY, '1.6.0')).toBe(true);
		expect(isMinAppVersionSatisfied(BASE_ENTRY, '1.7.0')).toBe(true);
	});

	it('semver 工具 - 精确判断与预发布比较', () => {
		expect(isExactSemver('1.2.0')).toBe(true);
		expect(isExactSemver('latest')).toBe(false);
		expect(compareSemver('1.6.0', '1.5.9')).toBe(1);
		expect(compareSemver('1.6.0-beta.1', '1.6.0')).toBe(-1);
		expect(compareSemver('1.6.0-beta.2', '1.6.0-beta.10')).toBe(-1);
	});
});

describe('索引加载与缓存', () => {
	let dir: string;

	afterEach(async () => {
		if (dir) await rm(dir, { recursive: true, force: true });
	});

	it('网络成功 - 写磁盘缓存 - 下次断网回落缓存并标注抓取时间', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const cachePath = path.join(dir, 'skill-index-cache.json');
		const requestUrl = vi.fn(async () => ({ status: 200, text: rawIndex() }));
		const client = new SkillIndexClient({
			requestUrl,
			cachePath,
			now: () => new Date('2026-12-17T02:10:00Z'),
		});

		const first = await client.load();
		expect(first.source).toBe('network');
		expect(first.fetchedAt).toBe('2026-12-17T02:10:00.000Z');
		const disk = JSON.parse(await readFile(cachePath, 'utf-8')) as { fetchedAt: string };
		expect(disk.fetchedAt).toBe('2026-12-17T02:10:00.000Z');

		// 新实例 + 网络失败 → 回落磁盘缓存
		const offline = new SkillIndexClient({
			requestUrl: async () => {
				throw new Error('offline');
			},
			cachePath,
		});
		const second = await offline.load();
		expect(second).toMatchObject({ source: 'cache', fetchedAt: '2026-12-17T02:10:00.000Z' });
		expect(second.index?.skills.length).toBe(1);

		// 关键路径:内存命中必须沿用「缓存」来源,不能把离线回落标成联网。
		const third = await offline.load();
		expect(third).toMatchObject({ source: 'cache', fetchedAt: '2026-12-17T02:10:00.000Z' });
	});

	it('无网络且无缓存 - 返回离线态而非空商店', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const client = new SkillIndexClient({
			requestUrl: async () => {
				throw new Error('offline');
			},
			cachePath: path.join(dir, 'missing.json'),
		});
		const result: SkillIndexLoadResult = await client.load();
		expect(result).toEqual({ index: null, source: 'none', error: 'network' });
	});

	it('索引地址 404 - 返回 notFound 而非网络不可达', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const client = new SkillIndexClient({
			requestUrl: async () => ({ status: 404, text: 'Not Found' }),
			cachePath: path.join(dir, 'missing.json'),
		});
		const result: SkillIndexLoadResult = await client.load();
		expect(result).toEqual({ index: null, source: 'none', error: 'notFound' });
	});

	it('索引地址 404 但有磁盘缓存 - 回落缓存不报错', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const cachePath = path.join(dir, 'skill-index-cache.json');
		await writeFile(
			cachePath,
			JSON.stringify({ fetchedAt: '2026-12-01T00:00:00.000Z', raw: rawIndex() }),
			'utf-8',
		);
		const client = new SkillIndexClient({
			requestUrl: async () => ({ status: 404, text: 'Not Found' }),
			cachePath,
		});
		const result = await client.load();
		expect(result.source).toBe('cache');
		expect(result.index?.schemaVersion).toBe(1);
	});

	it('网络返回非法索引 - 不写缓存且回落旧缓存', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const cachePath = path.join(dir, 'skill-index-cache.json');
		await writeFile(
			cachePath,
			JSON.stringify({ fetchedAt: '2026-12-01T00:00:00.000Z', raw: rawIndex() }),
			'utf-8',
		);
		const client = new SkillIndexClient({
			requestUrl: async () => ({ status: 200, text: '{"schemaVersion":9}' }),
			cachePath,
		});
		const result = await client.load();
		expect(result.source).toBe('cache');
		expect(result.index?.schemaVersion).toBe(1);
	});

	it('内存缓存 10 分钟内不重复请求 - force 时强制刷新', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		let calls = 0;
		let now = new Date('2026-12-17T00:00:00Z');
		const client = new SkillIndexClient({
			requestUrl: async () => {
				calls += 1;
				return { status: 200, text: rawIndex() };
			},
			cachePath: path.join(dir, 'cache.json'),
			now: () => now,
		});
		await client.load();
		now = new Date('2026-12-17T00:05:00Z');
		await client.load();
		expect(calls).toBe(1);
		await client.load(true);
		expect(calls).toBe(2);
	});

	it('请求永不 resolve - 超时返回 timeout 而不是永久等待', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const client = new SkillIndexClient({
			requestUrl: () => new Promise(() => {}),
			cachePath: path.join(dir, 'cache.json'),
			timeoutMs: 20,
		});
		const result = await client.load();
		expect(result).toEqual({ index: null, source: 'none', error: 'timeout' });
	});

	it('请求超时但有磁盘缓存 - 回落缓存而不是离线失败', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-index-'));
		const cachePath = path.join(dir, 'skill-index-cache.json');
		await writeFile(
			cachePath,
			JSON.stringify({ fetchedAt: '2026-12-01T00:00:00.000Z', raw: rawIndex() }),
			'utf-8',
		);
		const client = new SkillIndexClient({
			requestUrl: () => new Promise(() => {}),
			cachePath,
			timeoutMs: 20,
		});
		const result = await client.load();
		expect(result.source).toBe('cache');
		expect(result.index?.schemaVersion).toBe(1);
		expect(result.fetchedAt).toBe('2026-12-01T00:00:00.000Z');
	});
});
