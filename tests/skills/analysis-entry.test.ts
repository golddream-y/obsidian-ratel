/**
 * @file tests/skills/analysis-entry.test.ts
 * @description 在临时目录用真实安装器检验知识挖掘的离线入口与失效条件。
 * @module tests/skills/analysis-entry
 */

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillFsAdapter } from '../../src/adapters/skill-fs';
import { KNOWLEDGE_SKILL_NAME as name, resolveKnowledgeEntry } from '../../src/skills/analysis-entry';
import { SkillLoader } from '../../src/skills/skill-loader';
import { SkillRegistry } from '../../src/skills/skill-registry';
import { SkillInstaller } from '../../src/skills/store/skill-installer';
import { resolveStorePaths, writeStoreStateAtomic, type StoreSkillRecord } from '../../src/skills/store/store-state';
import { buildTarball } from '../helpers/tar-builder';

const packageName = '@ratel-works/obsidian-skill-knowledge-mining';
const appVersion = '2.0.0';
const questions = '哪两段原文支持相同做法？';
const manifest = `---
name: knowledge-mining
description: 本地对照
analysis:
  version: 2
  selection: whole-vault
  view: atlas
---
用法`;
let root: string;
let dir: string;
let ref: string;
let registry: SkillRegistry;
let offline: SkillInstaller;
const network = vi.fn();

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), 'ratel-analysis-'));
	dir = path.join(root, name);
	ref = path.join(dir, 'references/analysis.md');
	registry = new SkillRegistry();
	offline = new SkillInstaller({ globalSkillsDir: root, appVersion, requestUrl: network });
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
	expect(network).not.toHaveBeenCalled();
});

async function reload() {
	const { skills, warnings } = await new SkillLoader([new SkillFsAdapter('global', root)]).loadAll();
	registry.reload(skills, warnings);
}

async function install(version = '1.0.0', prompt = questions, minAppVersion = '2.0.0-test.1', source = manifest) {
	const pkg = {
		name: packageName, version, description: '本地对照', license: 'MIT', repository: 'repo',
		files: ['SKILL.md', 'references'], ratel: { skill: name, minAppVersion },
	};
	const bytes = buildTarball([
		{ path: 'package/SKILL.md', data: source },
		{ path: 'package/references/analysis.md', data: prompt + '\n' },
		{ path: 'package/package.json', data: JSON.stringify(pkg) },
	]);
	const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
	const dist = { integrity, tarball: 'https://registry.npmjs.org/mock.tgz' };
	const installer = new SkillInstaller({
		globalSkillsDir: root, appVersion,
		requestUrl: async ({ url }) => url === dist.tarball
			? { status: 200, arrayBuffer: Uint8Array.from(bytes).buffer }
			: { status: 200, text: JSON.stringify({ versions: { [version]: { dist } } }) },
	});
	await installer.install({
		name, package: packageName, version, minAppVersion, integrity, channel: 'official',
		status: 'active', description: '本地对照', hasScripts: false,
	}, []);
	await reload();
}

const resolve = (version = appVersion) => resolveKnowledgeEntry(registry, offline, version);

async function identity() {
	const entry = await resolve();
	expect(entry.ok).toBe(true);
	if (!entry.ok) throw new Error(entry.reason);
	return entry.identity;
}

describe('离线知识挖掘入口', () => {
	it('打开 - 未安装或已经卸载 - 不允许从旧注册表进入', async () => {
		expect(await resolve()).toEqual({ ok: false, reason: 'missing' });
		await install();
		await offline.uninstall(name);
		expect(await resolve()).toEqual({ ok: false, reason: 'missing' });
	});

	it('打开 - 生效的是官方原件 - 保留对照问题并在普通重载后保持身份', async () => {
		await install();
		const first = await identity();
		await reload();
		expect(await resolve()).toEqual({ ok: true, identity: first, installIdentity:expect.any(String), questions: '用法\n\n'+questions });
	});

	it('位置留存 - 重启后运行代次归零 - 同一安装可复核位置但不复用旧授权',async()=>{
		await install();
		await identity();
		registry.setEnabled(name,false);
		registry.setEnabled(name,true);
		const before=await resolve();
		registry=new SkillRegistry();
		await reload();
		const after=await resolve();
		if (!before.ok || !after.ok) throw Error('有效安装应可用');
		expect(after.identity).not.toEqual(before.identity);
		expect(after.installIdentity).toBeTruthy();
		expect(after.installIdentity).toEqual(before.installIdentity);
		await install('1.1.0');
		const upgraded=await resolve();
		if (!upgraded.ok) throw Error('新安装应可用');
		expect(upgraded.installIdentity).not.toEqual(before.installIdentity);
	});

	it('重新检查 - 停用再启用 - 旧授权不再可用', async () => {
		await install();
		const first = await identity();
		registry.setEnabled(name, false);
		expect(await resolve()).toEqual({ ok: false, reason: 'disabled' });
		registry.applyEnabledOverrides({ [name]: true });
		expect(await identity()).not.toBe(first);
	});

	it('重新检查 - 同名库内版本或另一全局目录 - 禁止代用商店版本', async () => {
		await install();
		const first = await identity();
		const skill = registry.get(name)!;
		registry.reload([{ ...skill, source: 'vault' }], []);
		expect(await resolve()).toEqual({ ok: false, reason: 'shadowed' });
		registry.reload([{ ...skill, dir: root }], []);
		expect(await resolve()).toEqual({ ok: false, reason: 'shadowed' });
		await reload();
		expect(await identity()).not.toBe(first);
	});

	it('打开 - 兼容版本取自本版记录 - 升级和回滚后的问题与身份随之变化', async () => {
		await install();
		const first = await identity();
		await install('1.1.0', '成立条件？', '2.0.0');
		expect(await resolve('2.0.0-rc.1')).toEqual({ ok: false, reason: 'incompatible' });
		expect(await resolve()).toMatchObject({ ok: true, questions: '用法\n\n成立条件？' });
		expect(await identity()).not.toBe(first);
		await offline.rollback(name, []);
		await reload();
		expect(await resolve('2.0.0-test.1')).toMatchObject({ ok: true, questions: '用法\n\n'+questions });
		expect(await identity()).not.toBe(first);
	});

	it('启动 - 用户改写对照后升级再回滚 - 持续拒绝直到原件恢复', async () => {
		await install();
		await writeFile(ref, '保留修改');
		await install('1.1.0', '成立条件？');
		await offline.rollback(name, []);
		await reload();
		expect(await resolve()).toEqual({ ok: false, reason: 'modified' });
		expect(await readFile(ref, 'utf8')).toBe('保留修改');
		await writeFile(ref, questions + '\n');
		expect(await resolve()).toMatchObject({ ok: true, questions: '用法\n\n'+questions });
	});

	it.each(['修改声明', '删除问题', '新增脚本', '符号链接'])('重查 - %s - 入口失效', async (change) => {
		await install();
		expect((await resolve()).ok).toBe(true);
		if (change === '修改声明') await writeFile(path.join(dir, 'SKILL.md'), manifest + '修改');
		if (change === '删除问题') await rm(ref);
		if (change === '新增脚本') await writeFile(path.join(dir, 'other.js'), '');
		if (change === '符号链接') {
			await rename(dir, dir + '-other');
			await symlink(dir + '-other', dir, 'junction');
		}
		expect(await resolve()).toEqual({ ok: false, reason: 'modified' });
	});

	it.each<Partial<StoreSkillRecord>>([
		{ minAppVersion: undefined }, { version: 'latest' }, { package: 'other' },
		{ channel: 'recommended' }, { integrity: 'sha512-invalid' }, { files: {} },
	])('打开 - 本地记录缺失或异常 %j - 拒绝授权且保留文件', async (patch) => {
		await install();
		const { state } = await offline.getState();
		Object.assign(state.skills[name]!, patch);
		await writeStoreStateAtomic(resolveStorePaths(root).statePath, state);
		expect(await resolve()).toEqual({ ok: false, reason: 'invalid' });
		expect(await readFile(ref, 'utf8')).toContain(questions);
	});

	it('打开 - 清单损坏或丢失 - 保留用户目录并提示修复', async () => {
		await install();
		const { statePath } = resolveStorePaths(root);
		await writeFile(statePath, '{');
		expect(await resolve()).toEqual({ ok: false, reason: 'invalid' });
		await rm(statePath);
		expect(await resolve()).toEqual({ ok: false, reason: 'invalid' });
		expect(await readFile(ref, 'utf8')).toContain(questions);
	});

	it('重新检查 - 读取过程中停用 - 不能返回有效入口', async () => {
		await install();
		const pending = resolve();
		registry.setEnabled(name, false);
		expect(await pending).toEqual({ ok: false, reason: 'disabled' });
	});
});

it('升级 - 已安装旧版官方包 - 只提示更新且不扩大选读权限',async()=>{
	await install('1.0.0',questions,'1.7.0',manifest.replace('version: 2','version: 1').replace('whole-vault','cross-topic').replace('atlas','relations'));
	expect(await resolve()).toEqual({ok:false,reason:'incompatible'});
});
