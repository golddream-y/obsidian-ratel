/**
 * @file tests/skills/store/store-state.test.ts
 * @description 托管清单、treeHash 与 drift 行为测试(S-SKILL-STORE §12.6/§12.7)
 * @module tests/skills/store/store-state
 */

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	collectFingerprints,
	computeTreeHash,
	createEmptyStoreState,
	detectDrift,
	readStoreState,
	repairCorruptStoreState,
	resolveStorePaths,
	revokeChangedScriptTrust,
	writeStoreStateAtomic,
} from '../../../src/skills/store/store-state';

let dir: string;

afterEach(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
});

/** 建一个临时技能目录。 */
async function makeSkillDir(files: Record<string, string>): Promise<string> {
	dir = await mkdtemp(path.join(tmpdir(), 'ratel-store-'));
	const skillDir = path.join(dir, 'demo');
	for (const [rel, content] of Object.entries(files)) {
		const abs = path.join(skillDir, rel);
		await mkdir(path.dirname(abs), { recursive: true });
		await writeFile(abs, content, 'utf-8');
	}
	return skillDir;
}

describe('treeHash 与指纹', () => {
	it('treeHash - 路径与文件集合相同 - 结果稳定且与插入顺序无关', () => {
		const a = computeTreeHash({ 'SKILL.md': 'sha256:a', 'scripts/x.js': 'sha256:b' });
		const b = computeTreeHash({ 'scripts/x.js': 'sha256:b', 'SKILL.md': 'sha256:a' });
		expect(a).toBe(b);
		expect(a.startsWith('sha256:')).toBe(true);
	});

	it('指纹采集 - 含 scripts 子集 - treeHash 与逐文件指纹一致', async () => {
		const skillDir = await makeSkillDir({
			'SKILL.md': 'body',
			'references/a.md': 'ref',
			'scripts/report.js': 'export {}',
		});
		const prints = await collectFingerprints(skillDir);
		expect(Object.keys(prints.files).sort()).toEqual(['SKILL.md', 'references/a.md', 'scripts/report.js']);
		expect(Object.keys(prints.scripts)).toEqual(['scripts/report.js']);
		expect(prints.treeHash).toBe(computeTreeHash(prints.files));
	});

	it('drift - 修改 SKILL.md - 只报出该文件', async () => {
		const skillDir = await makeSkillDir({ 'SKILL.md': 'v1', 'references/a.md': 'same' });
		const before = await collectFingerprints(skillDir);
		await writeFile(path.join(skillDir, 'SKILL.md'), 'v2', 'utf-8');
		const after = await collectFingerprints(skillDir);
		const result = detectDrift({ files: before.files, treeHash: before.treeHash }, after);
		expect(result).toEqual({ drift: true, changed: ['SKILL.md'] });
	});

	it('drift - 新增与删除文件 - 都被列出', async () => {
		const skillDir = await makeSkillDir({ 'SKILL.md': 'v1', 'references/a.md': 'same' });
		const before = await collectFingerprints(skillDir);
		await mkdir(path.join(skillDir, 'assets'), { recursive: true });
		await writeFile(path.join(skillDir, 'assets/logo.svg'), '<svg/>', 'utf-8');
		await rm(path.join(skillDir, 'references/a.md'));
		const after = await collectFingerprints(skillDir);
		const result = detectDrift({ files: before.files, treeHash: before.treeHash }, after);
		expect(result.changed).toEqual(['assets/logo.svg', 'references/a.md']);
	});

	it('drift - 内容未变 - 不报 drift', async () => {
		const skillDir = await makeSkillDir({ 'SKILL.md': 'v1' });
		const before = await collectFingerprints(skillDir);
		const after = await collectFingerprints(skillDir);
		expect(detectDrift({ files: before.files, treeHash: before.treeHash }, after)).toEqual({
			drift: false,
			changed: [],
		});
	});
});

describe('脚本信任撤销', () => {
	it('授权核对 - 运行工具使用 scripts 目录内的相对路径 - 仅保留原件未变的授权', () => {
		const trusted = ['demo/report.js', 'demo/sub/keep.js', 'demo/sub/gone.js', 'demo/new.js', 'other/report.js'];
		const next = revokeChangedScriptTrust(
			trusted,
			'demo',
			{ 'scripts/report.js': 'old', 'scripts/sub/keep.js': 'same', 'scripts/sub/gone.js': 'old' },
			{ 'scripts/report.js': 'new', 'scripts/sub/keep.js': 'same', 'scripts/new.js': 'new' },
		);
		expect(next).toEqual(['demo/sub/keep.js', 'other/report.js']);
	});

	it('授权核对 - 运行路径也有一层 scripts - 不把顶层同名原件当成嵌套脚本', () => {
		const next = revokeChangedScriptTrust(
			['demo/report.js', 'demo/scripts/report.js'],
			'demo',
			{ 'scripts/report.js': 'same', 'scripts/scripts/report.js': 'old' },
			{ 'scripts/report.js': 'same', 'scripts/scripts/report.js': 'new' },
		);
		expect(next).toEqual(['demo/report.js']);
	});

	it('脚本内容变化 - 撤销该脚本授权 - 未变化脚本与其他技能保留', () => {
		const trusted = ['demo/scripts/a.js', 'demo/scripts/b.js', 'other/scripts/a.js'];
		const next = revokeChangedScriptTrust(
			trusted,
			'demo',
			{ 'scripts/a.js': 'sha256:old', 'scripts/b.js': 'sha256:same' },
			{ 'scripts/a.js': 'sha256:new', 'scripts/b.js': 'sha256:same' },
		);
		expect(next).toEqual(['demo/scripts/b.js', 'other/scripts/a.js']);
	});

	it('脚本被删除 - 撤销授权;新增脚本不自动授权', () => {
		const trusted = ['demo/scripts/gone.js'];
		const next = revokeChangedScriptTrust(
			trusted,
			'demo',
			{ 'scripts/gone.js': 'sha256:x' },
			{ 'scripts/new.js': 'sha256:y' },
		);
		expect(next).toEqual([]);
	});
});

describe('托管清单读写', () => {
	it('清单不存在 - 返回空清单且不标记损坏', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		const result = await readStoreState(paths.statePath);
		expect(result.corrupt).toBe(false);
		expect(result.state.skills).toEqual({});
	});

	it('JSON 损坏 - 标记 corrupt 且保留空清单,不删目录', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		await mkdir(paths.storeDir, { recursive: true });
		await writeFile(paths.statePath, '{broken', 'utf-8');
		const result = await readStoreState(paths.statePath);
		expect(result.corrupt).toBe(true);
		expect(result.state.skills).toEqual({});
	});

	it('schemaVersion 不认 - 标记 corrupt', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		await mkdir(paths.storeDir, { recursive: true });
		await writeFile(paths.statePath, JSON.stringify({ schemaVersion: 2, updatedAt: '', skills: {} }), 'utf-8');
		expect((await readStoreState(paths.statePath)).corrupt).toBe(true);
	});

	it('记录字段缺失或类型不符 - 标记 corrupt 且不保留半份清单', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		await mkdir(paths.storeDir, { recursive: true });
		const valid = {
			package: 'demo',
			channel: 'official',
			version: '1.0.0',
			integrity: 'sha512-x',
			installedAt: '2026-12-10T08:00:00Z',
			updatedAt: '2026-12-17T02:10:00Z',
			treeHash: 'sha256:t',
			files: { 'SKILL.md': 'sha256:a' },
			scripts: {},
		};
		const cases: unknown[] = [
			{ schemaVersion: 1, updatedAt: 'x', skills: [] },
			{ schemaVersion: 1, updatedAt: 'x', skills: { demo: null } },
			{ schemaVersion: 1, updatedAt: 'x', skills: { demo: { ...valid, files: undefined } } },
			{ schemaVersion: 1, updatedAt: 'x', skills: { demo: { ...valid, scripts: [] } } },
			{ schemaVersion: 1, updatedAt: 'x', skills: { demo: { ...valid, previous: { version: '0.9.0' } } } },
			{ schemaVersion: 1, updatedAt: 'x', skills: { '../escape': valid } },
		];
		for (const raw of cases) {
			await writeFile(paths.statePath, JSON.stringify(raw), 'utf-8');
			const result = await readStoreState(paths.statePath);
			expect(result.corrupt, JSON.stringify(raw)).toBe(true);
			expect(result.state.skills).toEqual({});
		}
	});

	it('未知字段 - 不视为损坏 - 读取后保留', async () => {		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		await mkdir(paths.storeDir, { recursive: true });
		await writeFile(
			paths.statePath,
			JSON.stringify({
				schemaVersion: 1,
				updatedAt: 'x',
				futureField: true,
				skills: {
					demo: {
						package: 'demo',
						channel: 'official',
						version: '1.0.0',
						integrity: 'sha512-x',
						installedAt: '2026-12-10T08:00:00Z',
						updatedAt: '2026-12-17T02:10:00Z',
						treeHash: 'sha256:t',
						files: {},
						scripts: {},
						lastCheckedAt: '2026-12-17T02:12:00Z',
					},
				},
			}),
			'utf-8',
		);
		const result = await readStoreState(paths.statePath);
		expect(result.corrupt).toBe(false);
		expect(result.state.skills.demo?.lastCheckedAt).toBe('2026-12-17T02:12:00Z');
	});

	it('原子写入 - 回读得到同一份清单', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		const state = createEmptyStoreState(new Date('2026-12-17T02:10:00Z'));
		state.skills.demo = {
			package: 'demo',
			channel: 'official',
			version: '1.0.0',
			integrity: 'sha512-x',
			installedAt: '2026-12-10T08:00:00Z',
			updatedAt: '2026-12-17T02:10:00Z',
			treeHash: 'sha256:t',
			files: {},
			scripts: {},
		};
		await writeStoreStateAtomic(paths.statePath, state);
		const result = await readStoreState(paths.statePath);
		expect(result.corrupt).toBe(false);
		expect(result.state.skills.demo?.version).toBe('1.0.0');
	});

	it('修复损坏清单 - 原文件备份 - 新清单为空且不碰技能目录', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		await mkdir(paths.storeDir, { recursive: true });
		await mkdir(path.join(dir, 'daily-ledger', 'references'), { recursive: true });
		await writeFile(path.join(dir, 'daily-ledger', 'SKILL.md'), '# 保留', 'utf-8');
		const broken = '{"schemaVersion":1,"skills":{"daily-ledger":null}}';
		await writeFile(paths.statePath, broken, 'utf-8');

		const result = await repairCorruptStoreState(paths.statePath, new Date('2026-12-17T02:10:00Z'));
		expect(result.backupPath).toBe(`${paths.statePath}.corrupt-2026-12-17T02-10-00-000Z`);
		expect(await readFile(result.backupPath!, 'utf-8')).toBe(broken);

		const repaired = await readStoreState(paths.statePath);
		expect(repaired.corrupt).toBe(false);
		expect(repaired.state.skills).toEqual({});
		expect(await readFile(path.join(dir, 'daily-ledger', 'SKILL.md'), 'utf-8')).toBe('# 保留');
		expect((await readdir(path.join(dir, 'daily-ledger'))).sort()).toEqual(['SKILL.md', 'references']);
	});

	it('修复时备份失败 - 原清单保持 - 不写空清单', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		await mkdir(paths.storeDir, { recursive: true });
		const broken = '{"schemaVersion":1,"skills":{"daily-ledger":null}}';
		await writeFile(paths.statePath, broken, 'utf-8');
		const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' });

		await expect(
			repairCorruptStoreState(paths.statePath, new Date('2026-12-17T02:10:00Z'), {
				rename: async () => {
					throw denied;
				},
			}),
		).rejects.toThrow('permission denied');

		expect(await readFile(paths.statePath, 'utf-8')).toBe(broken);
		expect((await readdir(paths.storeDir)).filter((name) => name.includes('.corrupt-'))).toEqual([]);
	});

	it('修复时原清单不存在 - 不创建备份 - 写入空清单', async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'ratel-state-'));
		const paths = resolveStorePaths(dir);
		const result = await repairCorruptStoreState(paths.statePath, new Date('2026-12-17T02:10:00Z'));
		expect(result.backupPath).toBeNull();
		const repaired = await readStoreState(paths.statePath);
		expect(repaired.corrupt).toBe(false);
		expect(repaired.state.skills).toEqual({});
	});
});
