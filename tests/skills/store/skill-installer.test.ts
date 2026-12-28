/**
 * @file tests/skills/store/skill-installer.test.ts
 * @description 安装流水线、回滚、卸载与 drift 行为测试(S-SKILL-STORE §12.2-§12.12)
 * @module tests/skills/store/skill-installer
 */

import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillInstaller, SkillStoreError, computeUpdateStatus } from '../../../src/skills/store/skill-installer';
import type { SkillInstallerOptions } from '../../../src/skills/store/skill-installer';
import type { SkillIndexEntry, RequestUrlLike } from '../../../src/skills/store/skill-index';
import { readStoreState, resolveStorePaths } from '../../../src/skills/store/store-state';
import { SkillLoader } from '../../../src/skills/skill-loader';
import { SkillFsAdapter } from '../../../src/adapters/skill-fs';
import type { SkillPort } from '../../../src/ports/skill-port';
import { buildTarball, type TarEntryInput } from '../../helpers/tar-builder';

const SKILL_MD = ['---', 'name: daily-ledger', 'description: 每日台账', '---', '', '# 用法', ''].join('\n');

/** 构造索引条目;integrity 由调用方按真实 tarball 计算。 */
function makeEntry(integrity: string, overrides: Partial<SkillIndexEntry> = {}): SkillIndexEntry {
	return {
		name: 'daily-ledger',
		channel: 'official',
		status: 'active',
		description: '每日台账',
		package: '@acme/ratel-skill-daily-ledger',
		version: '1.2.0',
		integrity,
		minAppVersion: '1.6.0',
		hasScripts: false,
		...overrides,
	};
}

/** 构造 tarball 与对应 integrity。 */
function makeTarball(options: {
	version?: string;
	skillName?: string;
	hasScripts?: boolean;
	files?: TarEntryInput[];
	packageOverrides?: Record<string, unknown>;
} = {}): { bytes: Buffer; integrity: string } {
	const version = options.version ?? '1.2.0';
	const skillName = options.skillName ?? 'daily-ledger';
	const skillMd = ['---', `name: ${skillName}`, 'description: 每日台账', '---', '', '# 用法', ''].join('\n');
	const pkg = {
		name: '@acme/ratel-skill-daily-ledger',
		version,
		description: '每日台账',
		license: 'MIT',
		repository: { type: 'git', url: 'https://github.com/acme/skill-daily-ledger' },
		files: ['SKILL.md', 'references/', 'scripts/'],
		ratel: { skill: skillName, minAppVersion: '1.6.0' },
		...(options.packageOverrides ?? {}),
	};
	const entries: TarEntryInput[] = [
		{ path: 'package/', type: '5' },
		{ path: 'package/SKILL.md', data: skillMd },
		{ path: 'package/package.json', data: JSON.stringify(pkg) },
		...(options.files ?? []),
	];
	const bytes = buildTarball(entries);
	const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
	return { bytes, integrity };
}

/** 假 registry:按包名返回元数据与 tarball。 */
function makeRegistry(integrity: string, bytes: Buffer, tarballUrl?: string): RequestUrlLike {
	const dist = {
		integrity,
		tarball: tarballUrl ?? 'https://registry.npmjs.org/@acme/ratel-skill-daily-ledger/-/pkg.tgz',
	};
	return async ({ url }) => {
		if (url.endsWith('.tgz')) {
			return { status: 200, arrayBuffer: toArrayBuffer(bytes) };
		}
		return {
			status: 200,
			text: JSON.stringify({
				// 测试同时覆盖 1.2.0 与 1.3.0,tarball 与 integrity 由用例控制。
				versions: { '1.2.0': { dist }, '1.3.0': { dist } },
			}),
		};
	};
}

/** Buffer → ArrayBuffer(独立副本)。 */
function toArrayBuffer(bytes: Buffer): ArrayBuffer {
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

let dir: string;
let globalSkillsDir: string;

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'ratel-installer-'));
	globalSkillsDir = path.join(dir, 'skills');
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

/** 构造安装器;失败矩阵通过可注入的 rename / writeState 实现。 */
function makeInstaller(
	requestUrl: RequestUrlLike,
	overrides: Partial<Pick<SkillInstallerOptions, 'rename' | 'writeState' | 'appVersion'>> = {},
): SkillInstaller {
	let counter = 0;
	return new SkillInstaller({
		globalSkillsDir,
		appVersion: '1.6.0',
		requestUrl,
		now: () => new Date('2026-12-17T02:10:00Z'),
		id: () => `id-${++counter}`,
		...overrides,
	});
}

/** 让第 n 次 rename 调用失败。 */
function failRenameAt(call: number): (from: string, to: string) => Promise<void> {
	let count = 0;
	return async (from, to) => {
		count += 1;
		if (count === call) throw new Error(`injected rename failure at #${call}`);
		await rename(from, to);
	};
}

/** `.store/tmp` 当前条目(目录不存在视为空)。 */
async function listTmp(): Promise<string[]> {
	try {
		return await readdir(path.join(globalSkillsDir, '.store', 'tmp'));
	} catch {
		return [];
	}
}

describe('全新安装', () => {
	it('合法包 - 落盘且写清单 - package.json 不落盘', async () => {
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		const result = await installer.install(makeEntry(integrity), []);

		expect(result.kind).toBe('installed');
		const skillDir = path.join(globalSkillsDir, 'daily-ledger');
		expect(await readFile(path.join(skillDir, 'SKILL.md'), 'utf-8')).toContain('name: daily-ledger');
		await expect(readFile(path.join(skillDir, 'package.json'), 'utf-8')).rejects.toThrow();

		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills['daily-ledger']).toMatchObject({ version: '1.2.0', integrity });
		expect(state.skills['daily-ledger']?.treeHash.startsWith('sha256:')).toBe(true);
	});

	it('完整性不一致 - 失败且目标目录不存在、清单无新增', async () => {
		const { bytes, integrity } = makeTarball();
		const tampered = Buffer.from(bytes);
		tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
		const installer = makeInstaller(makeRegistry(integrity, tampered));
		await expect(installer.install(makeEntry(integrity), [])).rejects.toMatchObject({ code: 'hashMismatch' });
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills).toEqual({});
	});

	it('registry integrity 与索引不一致 - 不下载且无副作用', async () => {
		const { bytes } = makeTarball();
		const installer = makeInstaller(makeRegistry('sha512-other', bytes));
		await expect(installer.install(makeEntry('sha512-index'), [])).rejects.toMatchObject({
			code: 'integrityMismatch',
		});
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
	});

	it('tarball host 非 registry.npmjs.org - 拒用', async () => {
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes, 'https://evil.example.com/pkg.tgz'));
		await expect(installer.install(makeEntry(integrity), [])).rejects.toMatchObject({ code: 'tarballHost' });
	});

	it('网络失败 - 报 network 且无副作用', async () => {
		const installer = makeInstaller(async () => {
			throw new Error('offline');
		});
		await expect(installer.install(makeEntry('sha512-x'), [])).rejects.toMatchObject({ code: 'network' });
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
	});

	it('包内 dependencies 非空 - 判 packageInvalid 且不落盘', async () => {
		const { bytes, integrity } = makeTarball({ packageOverrides: { dependencies: { x: '1.0.0' } } });
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		await expect(installer.install(makeEntry(integrity), [])).rejects.toMatchObject({ code: 'packageInvalid' });
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
	});

	it('目录存在但清单无条目 - 视为手动技能并拒绝覆盖', async () => {
		const manualDir = path.join(globalSkillsDir, 'daily-ledger');
		await mkdir(manualDir, { recursive: true });
		await writeFile(path.join(manualDir, 'SKILL.md'), 'manual', 'utf-8');
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		await expect(installer.install(makeEntry(integrity), [])).rejects.toMatchObject({ code: 'manualOccupied' });
		expect(await readFile(path.join(manualDir, 'SKILL.md'), 'utf-8')).toBe('manual');
	});

	it('minAppVersion 高于当前插件版本 - 不发起下载', async () => {
		const requestUrl = vi.fn();
		const installer = makeInstaller(requestUrl);
		await expect(
			installer.install(makeEntry('sha512-x', { minAppVersion: '2.0.0' }), []),
		).rejects.toMatchObject({ code: 'appVersionTooLow' });
		expect(requestUrl).not.toHaveBeenCalled();
	});

	it('status=removed - 拒绝安装', async () => {
		const installer = makeInstaller(vi.fn());
		await expect(
			installer.install(makeEntry('sha512-x', { status: 'removed' }), []),
		).rejects.toMatchObject({ code: 'notActive' });
	});
});

describe('更新、回滚与卸载', () => {
	it('回滚 - 不同渠道和版本要求 - 还原独立的安装记录并保留本地修改痕迹', async () => {
		const one = makeTarball({
			packageOverrides: { name: 'other' },
			files: [{ path: 'package/references/one.md', data: '原件' }],
		});
		const installer = makeInstaller(makeRegistry(one.integrity, one.bytes));
		const first = makeEntry(one.integrity, { channel: 'recommended', package: 'other' });
		await installer.install(first, []);
		const original = (await installer.getState()).state.skills[first.name]!;
		const reference = path.join(globalSkillsDir, first.name, 'references', 'one.md');
		await writeFile(reference, '保留用户修改');

		const two = makeTarball({ version: '1.3.0' });
		const next = makeEntry(two.integrity, { version: '1.3.0', minAppVersion: '1.7.0' });
		const upgraded = makeInstaller(makeRegistry(two.integrity, two.bytes), { appVersion: '1.7.0' });
		await upgraded.install(next, []);
		const current = (await upgraded.getState()).state.skills[first.name]!;
		const offline = makeInstaller(vi.fn());
		await offline.rollback(first.name, []);
		const restored = (await offline.getState()).state.skills[first.name]!;
		expect(restored.treeHash).toBe(original.treeHash);
		expect(restored.files).toEqual(original.files);
		expect(await readFile(reference, 'utf8')).toBe('保留用户修改');
		expect((await offline.describeInstalled([]))[0]?.changed).toEqual(['references/one.md']);
		const identity = (entry: SkillIndexEntry) => ({
			package: entry.package, channel: entry.channel, version: entry.version,
			minAppVersion: entry.minAppVersion, integrity: entry.integrity,
		});
		expect(current).toMatchObject({ ...identity(next), previous: identity(first) });
		expect(restored).toMatchObject({ ...identity(first), previous: identity(next) });
	});

	it('更新 - 旧版进入 previous - 回滚后版本与 treeHash 恢复', async () => {
		const v1 = makeTarball({ version: '1.2.0' });
		const installerV1 = makeInstaller(makeRegistry(v1.integrity, v1.bytes));
		await installerV1.install(makeEntry(v1.integrity, { version: '1.2.0' }), []);
		const { state: stateV1 } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		const treeHashV1 = stateV1.skills['daily-ledger']?.treeHash;

		// 更新到 1.3.0(正文变化)
		const v2 = makeTarball({
			version: '1.3.0',
			files: [{ path: 'package/references/new.md', data: 'new' }],
			packageOverrides: { version: '1.3.0' },
		});
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		const update = await installerV2.install(makeEntry(v2.integrity, { version: '1.3.0' }), []);
		expect(update.kind).toBe('updated');

		const { state: afterUpdate } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(afterUpdate.skills['daily-ledger']?.previous?.version).toBe('1.2.0');

		await installerV2.rollback('daily-ledger', []);
		const { state: afterRollback } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(afterRollback.skills['daily-ledger']?.version).toBe('1.2.0');
		expect(afterRollback.skills['daily-ledger']?.treeHash).toBe(treeHashV1);
		expect(afterRollback.skills['daily-ledger']?.previous?.version).toBe('1.3.0');
	});

	it('更新时新目录 rename 失败 - 旧目录还原且清单保持旧值', async () => {
		const v1 = makeTarball({ version: '1.2.0' });
		const installerV1 = makeInstaller(makeRegistry(v1.integrity, v1.bytes));
		await installerV1.install(makeEntry(v1.integrity, { version: '1.2.0' }), []);
		const { state: before } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);

		const v2 = makeTarball({ version: '1.3.0', packageOverrides: { version: '1.3.0' } });
		// 第 1 次 rename 把旧目录挪到 prev,第 2 次才是「临时目录 → 目标目录」。
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes), {
			rename: failRenameAt(2),
		});

		await expect(
			installerV2.install(makeEntry(v2.integrity, { version: '1.3.0' }), []),
		).rejects.toMatchObject({ code: 'installFailed' });

		const { state: after } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(after.skills['daily-ledger']?.version).toBe('1.2.0');
		expect(after.skills['daily-ledger']?.treeHash).toBe(before.skills['daily-ledger']?.treeHash);
		expect(await readFile(path.join(globalSkillsDir, 'daily-ledger', 'SKILL.md'), 'utf-8')).toContain('daily-ledger');
	});

	it('卸载 - 目录与清单条目均清除 - 返回脚本列表', async () => {
		const { bytes, integrity } = makeTarball({
			hasScripts: true,
			files: [{ path: 'package/scripts/report.js', data: 'export {}' }],
		});
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		await installer.install(makeEntry(integrity, { hasScripts: true }), []);
		const result = await installer.uninstall('daily-ledger');
		expect(result.scripts).toEqual(['scripts/report.js']);
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills).toEqual({});
	});

	it('卸载未安装的技能 - 报 notInstalled', async () => {
		const installer = makeInstaller(vi.fn());
		await expect(installer.uninstall('daily-ledger')).rejects.toBeInstanceOf(SkillStoreError);
	});

	it('state.json 写入失败 - 删除新目录并报 stateWriteFailed', async () => {
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes), {
			writeState: async () => {
				throw new Error('injected state write failure');
			},
		});
		await expect(installer.install(makeEntry(integrity), [])).rejects.toMatchObject({
			code: 'stateWriteFailed',
		});
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills).toEqual({});
	});

	it('更新后脚本内容变化 - 撤销该脚本授权', async () => {
		const v1 = makeTarball({
			hasScripts: true,
			files: [{ path: 'package/scripts/report.js', data: 'v1' }],
		});
		const installerV1 = makeInstaller(makeRegistry(v1.integrity, v1.bytes));
		await installerV1.install(makeEntry(v1.integrity, { hasScripts: true }), ['daily-ledger/scripts/report.js']);

		const v2 = makeTarball({
			version: '1.3.0',
			hasScripts: true,
			files: [{ path: 'package/scripts/report.js', data: 'v2' }],
			packageOverrides: { version: '1.3.0' },
		});
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		const result = await installerV2.install(makeEntry(v2.integrity, { version: '1.3.0', hasScripts: true }), [
			'daily-ledger/scripts/report.js',
			'other/scripts/x.js',
		]);
		expect(result.revokedScripts).toEqual(['daily-ledger/scripts/report.js']);
		expect(result.trustedScripts).toEqual(['other/scripts/x.js']);
	});
});

describe('已安装视图', () => {
	it('目录被外部删除 - dirExists=false', async () => {
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		await installer.install(makeEntry(integrity), []);
		await rm(path.join(globalSkillsDir, 'daily-ledger'), { recursive: true, force: true });

		const views = await installer.describeInstalled([makeEntry(integrity)]);
		expect(views[0]).toMatchObject({ dirExists: false, drift: false });
	});

	it('手改 SKILL.md - 标记 drift 并定位到具体文件', async () => {
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		await installer.install(makeEntry(integrity), []);
		await writeFile(path.join(globalSkillsDir, 'daily-ledger', 'SKILL.md'), `${SKILL_MD}\n手改`, 'utf-8');

		const views = await installer.describeInstalled([makeEntry(integrity)]);
		expect(views[0]).toMatchObject({ drift: true, changed: ['SKILL.md'] });
	});

	it('外部删除后重新安装 - 按全新安装处理并恢复条目', async () => {
		const { bytes, integrity } = makeTarball();
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		await installer.install(makeEntry(integrity), []);
		await rm(path.join(globalSkillsDir, 'daily-ledger'), { recursive: true, force: true });
		const again = await installer.install(makeEntry(integrity), []);
		expect(again.kind).toBe('installed');
		const views = await installer.describeInstalled([makeEntry(integrity)]);
		expect(views[0]?.dirExists).toBe(true);
	});
});

describe('更新状态判定', () => {
	it('索引版本更高 - update;相同 - latest;更低 - localNewer', () => {
		expect(computeUpdateStatus({ version: '1.2.0' }, makeEntry('sha512-x', { version: '1.3.0' }), '1.6.0')).toBe('update');
		expect(computeUpdateStatus({ version: '1.2.0' }, makeEntry('sha512-x'), '1.6.0')).toBe('latest');
		expect(computeUpdateStatus({ version: '1.4.0' }, makeEntry('sha512-x'), '1.6.0')).toBe('localNewer');
		expect(computeUpdateStatus({ version: '1.2.0' }, makeEntry('sha512-x', { status: 'removed' }), '1.6.0')).toBe(
			'removed',
		);
		expect(
			computeUpdateStatus({ version: '1.2.0' }, makeEntry('sha512-x', { minAppVersion: '2.0.0' }), '1.6.0'),
		).toBe('appVersionTooLow');
	});
});

describe('事务与信任回归', () => {
	it('卸载 - 同时删除上一版备份目录 - 不留下旧版文件', async () => {
		const v1 = makeTarball({ version: '1.2.0' });
		const installerV1 = makeInstaller(makeRegistry(v1.integrity, v1.bytes));
		await installerV1.install(makeEntry(v1.integrity, { version: '1.2.0' }), []);
		const v2 = makeTarball({ version: '1.3.0', packageOverrides: { version: '1.3.0' } });
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		await installerV2.install(makeEntry(v2.integrity, { version: '1.3.0' }), []);
		const prevDir = path.join(globalSkillsDir, '.store', 'prev', 'daily-ledger');
		expect(await pathAbsent(prevDir)).toBe(false);

		await installerV2.uninstall('daily-ledger');
		expect(await pathAbsent(prevDir)).toBe(true);
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
	});

	it('全新安装 - 同名旧信任全部撤销 - 其他技能不受影响', async () => {
		const { bytes, integrity } = makeTarball({
			files: [{ path: 'package/scripts/report.js', data: 'export {}' }],
		});
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		const result = await installer.install(makeEntry(integrity, { hasScripts: true }), [
			'daily-ledger/scripts/report.js',
			'daily-ledger/scripts/gone.js',
			'other/scripts/x.js',
		]);
		expect(result.revokedScripts).toEqual([
			'daily-ledger/scripts/report.js',
			'daily-ledger/scripts/gone.js',
		]);
		expect(result.trustedScripts).toEqual(['other/scripts/x.js']);
	});

	it('目录被外部删除后重装 - 脚本内容变化仍撤销授权', async () => {
		const v1 = makeTarball({
			version: '1.2.0',
			files: [{ path: 'package/scripts/report.js', data: 'v1' }],
		});
		const installerV1 = makeInstaller(makeRegistry(v1.integrity, v1.bytes));
		await installerV1.install(makeEntry(v1.integrity, { hasScripts: true }), []);
		await rm(path.join(globalSkillsDir, 'daily-ledger'), {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 20,
		});

		const v2 = makeTarball({
			version: '1.3.0',
			files: [{ path: 'package/scripts/report.js', data: 'v2' }],
			packageOverrides: { version: '1.3.0' },
		});
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		const result = await installerV2.install(makeEntry(v2.integrity, { version: '1.3.0', hasScripts: true }), [
			'daily-ledger/scripts/report.js',
		]);
		expect(result.revokedScripts).toEqual(['daily-ledger/scripts/report.js']);
		expect(result.trustedScripts).toEqual([]);
	});

	it('并发安装两个技能 - 同一安装器串行 - 两条清单记录都保留', async () => {
		const one = makeTarball({ skillName: 'skill-one', packageOverrides: { name: '@acme/one' } });
		const two = makeTarball({ skillName: 'skill-two', packageOverrides: { name: '@acme/two' } });
		const entryOne = makeEntry(one.integrity, { name: 'skill-one', package: '@acme/one' });
		const entryTwo = makeEntry(two.integrity, { name: 'skill-two', package: '@acme/two' });
		const requestUrl: RequestUrlLike = async ({ url }) => {
			if (url.endsWith('/one.tgz')) return { status: 200, arrayBuffer: toArrayBuffer(one.bytes) };
			if (url.endsWith('/two.tgz')) return { status: 200, arrayBuffer: toArrayBuffer(two.bytes) };
			const isOne = url.includes('%40acme%2Fone');
			return {
				status: 200,
				text: JSON.stringify({
					versions: {
						'1.2.0': {
							dist: {
								integrity: isOne ? one.integrity : two.integrity,
								tarball: `https://registry.npmjs.org/${isOne ? 'one' : 'two'}.tgz`,
							},
						},
					},
				}),
			};
		};
		const installer = makeInstaller(requestUrl);

		await Promise.all([installer.install(entryOne, []), installer.install(entryTwo, [])]);

		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(Object.keys(state.skills).sort()).toEqual(['skill-one', 'skill-two']);
		expect(await pathAbsent(path.join(globalSkillsDir, 'skill-one'))).toBe(false);
		expect(await pathAbsent(path.join(globalSkillsDir, 'skill-two'))).toBe(false);
	});
});

describe('回滚脚本信任与失败矩阵', () => {
	/** 安装 v1 与 v2 两份脚本,返回可回滚的安装器。 */
	async function prepareRollback(oldScript: string, newScript: string): Promise<SkillInstaller> {
		const v1 = makeTarball({
			files: [{ path: 'package/scripts/report.js', data: oldScript }],
		});
		const installerV1 = makeInstaller(makeRegistry(v1.integrity, v1.bytes));
		await installerV1.install(makeEntry(v1.integrity, { hasScripts: true }), []);
		const v2 = makeTarball({
			version: '1.3.0',
			files: [{ path: 'package/scripts/report.js', data: newScript }],
			packageOverrides: { version: '1.3.0' },
		});
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		await installerV2.install(makeEntry(v2.integrity, { version: '1.3.0', hasScripts: true }), []);
		return installerV2;
	}

	it('回滚到脚本内容不同的旧版 - 撤销该脚本授权', async () => {
		const installer = await prepareRollback('v1', 'v2');
		const result = await installer.rollback('daily-ledger', [
			'daily-ledger/scripts/report.js',
			'other/scripts/x.js',
		]);
		expect(result.version).toBe('1.2.0');
		expect(result.revokedScripts).toEqual(['daily-ledger/scripts/report.js']);
		expect(result.trustedScripts).toEqual(['other/scripts/x.js']);
	});

	it('回滚到脚本内容相同的旧版 - 保留授权', async () => {
		const installer = await prepareRollback('same', 'same');
		const result = await installer.rollback('daily-ledger', ['daily-ledger/scripts/report.js']);
		expect(result.revokedScripts).toEqual([]);
		expect(result.trustedScripts).toEqual(['daily-ledger/scripts/report.js']);
	});

	it.each(['daily-ledger/report.js', 'daily-ledger/scripts/report.js'])(
		'回滚 - 原本相同的脚本备份已改写 - 撤销 %s 授权并保留原始指纹', async (scriptId) => {
			const installer = await prepareRollback('same', 'same');
			const original = (await installer.getState()).state.skills['daily-ledger']!.scripts;
			await writeFile(path.join(globalSkillsDir, '.store/prev/daily-ledger/scripts/report.js'), '修改');
			const result = await installer.rollback('daily-ledger', [scriptId]);
			expect(result.trustedScripts).toEqual([]);
			expect(result.revokedScripts).toEqual([scriptId]);
			expect((await installer.getState()).state.skills['daily-ledger']?.scripts).toEqual(original);
		},
	);

	it('当前版本没有脚本基线 - 回滚撤销该技能名下全部授权', async () => {
		const v1 = makeTarball({ files: [{ path: 'package/scripts/report.js', data: 'v1' }] });
		await makeInstaller(makeRegistry(v1.integrity, v1.bytes)).install(
			makeEntry(v1.integrity, { hasScripts: true }),
			[],
		);
		const v2 = makeTarball({ version: '1.3.0', packageOverrides: { version: '1.3.0' } });
		const installer = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		await installer.install(makeEntry(v2.integrity, { version: '1.3.0' }), []);

		const result = await installer.rollback('daily-ledger', [
			'daily-ledger/scripts/report.js',
			'other/scripts/x.js',
		]);
		expect(result.revokedScripts).toEqual(['daily-ledger/scripts/report.js']);
		expect(result.trustedScripts).toEqual(['other/scripts/x.js']);
	});

	it('回滚第 2 步 rename 失败 - 当前版本与清单不变', async () => {
		const installer = await prepareRollback('v1', 'v2');
		const failing = makeInstaller(vi.fn(), { rename: failRenameAt(2) });
		await expect(failing.rollback('daily-ledger', [])).rejects.toMatchObject({ code: 'installFailed' });
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills['daily-ledger']?.version).toBe('1.3.0');
		expect(await readFile(path.join(globalSkillsDir, 'daily-ledger', 'scripts', 'report.js'), 'utf-8')).toBe('v2');
		expect(await listTmp()).toEqual([]);
	});

	it('回滚 - 第三步改名失败 - 保留当前版和手改的备份', async () => {
		await prepareRollback('v1', 'v2');
		const backup = path.join(globalSkillsDir, '.store/prev/daily-ledger/scripts/report.js');
		await writeFile(backup, '保留我的修改');
		const installer = makeInstaller(vi.fn(), { rename: failRenameAt(3) });
		await expect(installer.rollback('daily-ledger', [])).rejects.toMatchObject({ code: 'installFailed' });
		expect(await readFile(backup, 'utf8')).toBe('保留我的修改');
		expect(await readFile(path.join(globalSkillsDir, 'daily-ledger/scripts/report.js'), 'utf8')).toBe('v2');
		expect(await listTmp()).toEqual([]);
	});

	it('回滚清单写入失败 - 目录还原为当前版本且清单不变', async () => {
		await prepareRollback('v1', 'v2');
		const failing = makeInstaller(vi.fn(), {
			writeState: async () => {
				throw new Error('injected rollback state write failure');
			},
		});
		await expect(failing.rollback('daily-ledger', [])).rejects.toMatchObject({ code: 'stateWriteFailed' });
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills['daily-ledger']?.version).toBe('1.3.0');
		expect(await readFile(path.join(globalSkillsDir, 'daily-ledger', 'scripts', 'report.js'), 'utf-8')).toBe('v2');
		const prevScript = path.join(globalSkillsDir, '.store', 'prev', 'daily-ledger', 'scripts', 'report.js');
		expect(await readFile(prevScript, 'utf-8')).toBe('v1');
		expect(await listTmp()).toEqual([]);
	});
});

describe('卸载失败矩阵与临时目录', () => {
	it('卸载 - 目录、prev、清单与信任输入同步清空 - tmp 无残留', async () => {
		const v1 = makeTarball({
			files: [{ path: 'package/scripts/report.js', data: 'v1' }],
		});
		await makeInstaller(makeRegistry(v1.integrity, v1.bytes)).install(
			makeEntry(v1.integrity, { hasScripts: true }),
			[],
		);
		const v2 = makeTarball({
			version: '1.3.0',
			files: [{ path: 'package/scripts/report.js', data: 'v2' }],
			packageOverrides: { version: '1.3.0' },
		});
		const installer = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		await installer.install(makeEntry(v2.integrity, { version: '1.3.0', hasScripts: true }), []);
		expect(await pathAbsent(path.join(globalSkillsDir, '.store', 'prev', 'daily-ledger'))).toBe(false);

		const result = await installer.uninstall('daily-ledger');
		expect(result.scripts).toEqual(['scripts/report.js']);
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
		expect(await pathAbsent(path.join(globalSkillsDir, '.store', 'prev', 'daily-ledger'))).toBe(true);
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills).toEqual({});
		expect(await listTmp()).toEqual([]);
	});

	it('卸载清单写入失败 - 目录已删、条目保留供清理', async () => {
		const { bytes, integrity } = makeTarball();
		await makeInstaller(makeRegistry(integrity, bytes)).install(makeEntry(integrity), []);
		const failing = makeInstaller(vi.fn(), {
			writeState: async () => {
				throw new Error('injected uninstall state write failure');
			},
		});
		await expect(failing.uninstall('daily-ledger')).rejects.toMatchObject({ code: 'stateWriteFailed' });
		expect(await pathAbsent(path.join(globalSkillsDir, 'daily-ledger'))).toBe(true);
		const { state } = await readStoreState(resolveStorePaths(globalSkillsDir).statePath);
		expect(state.skills['daily-ledger']?.version).toBe('1.2.0');
	});
});

describe('§12.9 vault 同名覆盖', () => {
	it('商店更新全局版本后 - vault 版仍是生效来源', async () => {
		const v1 = makeTarball();
		await makeInstaller(makeRegistry(v1.integrity, v1.bytes)).install(makeEntry(v1.integrity), []);
		const vaultMd = ['---', 'name: daily-ledger', 'description: 库内版本', '---', '', '# vault', ''].join('\n');
		const vaultPort: SkillPort = {
			source: 'vault',
			rootDir: path.join(dir, 'vault'),
			listSkillFolders: async () => ['daily-ledger'],
			readSkillManifest: async () => vaultMd,
		};
		const loader = new SkillLoader([new SkillFsAdapter('global', globalSkillsDir), vaultPort]);
		const before = await loader.loadAll();
		expect(before.skills.find((skill) => skill.manifest.name === 'daily-ledger')?.source).toBe('vault');

		const v2 = makeTarball({ version: '1.3.0', packageOverrides: { version: '1.3.0' } });
		await makeInstaller(makeRegistry(v2.integrity, v2.bytes)).install(
			makeEntry(v2.integrity, { version: '1.3.0' }),
			[],
		);
		const after = await loader.loadAll();
		const effective = after.skills.find((skill) => skill.manifest.name === 'daily-ledger');
		expect(effective?.source).toBe('vault');
		expect(effective?.instructions).toBe('# vault');
	});
});

/** 判断路径不存在。 */
async function pathAbsent(target: string): Promise<boolean> {
	try {
		await access(target);
		return false;
	} catch {
		return true;
	}
}
