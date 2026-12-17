/**
 * @file tests/skills/store/skill-installer.test.ts
 * @description 安装流水线、回滚、卸载与 drift 行为测试(S-SKILL-STORE §12.2-§12.12)
 * @module tests/skills/store/skill-installer
 */

import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillInstaller, SkillStoreError, computeUpdateStatus } from '../../../src/skills/store/skill-installer';
import type { SkillIndexEntry, RequestUrlLike } from '../../../src/skills/store/skill-index';
import { readStoreState, resolveStorePaths } from '../../../src/skills/store/store-state';
import { buildTarball, type TarEntryInput } from '../../helpers/tar-builder';

const fsControl = vi.hoisted(() => ({
	/** 返回 true 时注入 rename 失败,用于验证失败矩阵。 */
	shouldFailRename: null as null | ((from: string, to: string) => boolean),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return {
		...actual,
		rename: async (from: string, to: string) => {
			if (fsControl.shouldFailRename?.(String(from), String(to))) {
				throw new Error('injected rename failure');
			}
			return actual.rename(from, to);
		},
	};
});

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
	fsControl.shouldFailRename = null;
});

afterEach(async () => {
	fsControl.shouldFailRename = null;
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

/** 构造安装器。 */
function makeInstaller(requestUrl: RequestUrlLike): SkillInstaller {
	let counter = 0;
	return new SkillInstaller({
		globalSkillsDir,
		appVersion: '1.6.0',
		requestUrl,
		now: () => new Date('2026-12-17T02:10:00Z'),
		id: () => `id-${++counter}`,
	});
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

		await installerV2.rollback('daily-ledger');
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
		const installerV2 = makeInstaller(makeRegistry(v2.integrity, v2.bytes));
		// 只让「临时目录 → 目标目录」这一步失败
		fsControl.shouldFailRename = (from, to) =>
			to === path.join(globalSkillsDir, 'daily-ledger') && from.includes(`${path.sep}.store${path.sep}tmp`);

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
		const installer = makeInstaller(makeRegistry(integrity, bytes));
		fsControl.shouldFailRename = (_from, to) => to.endsWith('state.json');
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
		const one = makeTarball({ skillName: 'skill-one' });
		const two = makeTarball({ skillName: 'skill-two' });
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

/** 判断路径不存在。 */
async function pathAbsent(target: string): Promise<boolean> {
	try {
		await access(target);
		return false;
	} catch {
		return true;
	}
}
