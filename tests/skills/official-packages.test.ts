/**
 * @file tests/skills/official-packages.test.ts
 * @description 离线打包三项官方技能，验证独立安装、普通激活和参考文件读取。
 * @module tests/skills/official-packages
 * @depends npm pack, skills/store, skills/skill-loader, tools/activate-skill, tools/read-skill-reference, core/knowledge-explore-tools
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillFsAdapter } from '../../src/adapters/skill-fs';
import { exploreDefinitions, validCall } from '../../src/core/knowledge-explore-tools';
import { parseSkillFrontmatter } from '../../src/skills/skill-frontmatter';
import { SkillLoader } from '../../src/skills/skill-loader';
import { SkillRegistry } from '../../src/skills/skill-registry';
import type { SkillIndexEntry } from '../../src/skills/store/skill-index';
import { SkillInstaller } from '../../src/skills/store/skill-installer';
import { extractAndValidateSkillPackage } from '../../src/skills/store/skill-package';
import { createActivateSkillTool } from '../../src/tools/activate-skill';
import { createReadSkillReferenceTool } from '../../src/tools/read-skill-reference';

const SCRIPT = path.resolve('scripts/pack-official-skills.mjs');
// 仅供安装器测试，不作为已验证的发布版本。
const TEST_HOST = '2.0.0-test.1';
const KNOWLEDGE_PACKAGE = { name: 'knowledge-mining', version: '1.0.0', refs: ['analysis.md'] };
const SKILLS = [
	KNOWLEDGE_PACKAGE,
	{ name: 'install-diary-plugins', version: '1.0.0', refs: ['daily-note-template.md', 'month-note-template.md'] },
	{ name: 'diary-month-ledger', version: '1.0.0', refs: [] },
];

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'ratel-official-skills-'));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

function pack(...args: string[]) {
	return spawnSync(process.execPath, [SCRIPT, '--out', dir, ...args], {
		encoding: 'utf8',
		timeout: 30_000,
	});
}

type PackageCase = (typeof SKILLS)[number];

/** 逐包核对 tarball 的真实字节与 npm 输出，不借用清单样例里的校验值。 */
async function packOne({ name, version, refs }: PackageCase) {
	const result = pack('--min-app-version', TEST_HOST, name);
	expect(result.status, result.stderr).toBe(0);
	const filename = `ratel-works-obsidian-skill-${name}-${version}.tgz`;
	expect(await readdir(dir)).toEqual([filename]);
	const bytes = await readFile(path.join(dir, filename));
	const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
	expect(JSON.parse(result.stdout)).toMatchObject([{ filename, integrity }]);

	const entry: SkillIndexEntry = {
		name, package: `@ratel-works/obsidian-skill-${name}`, version,
		channel: 'official', status: 'active', minAppVersion: TEST_HOST, integrity,
		hasScripts: false, description: name, license: 'Apache-2.0',
		repo: 'https://github.com/golddream-y/obsidian-ratel',
	};
	// 日记的互相推荐只出现在商店条目中，单装不能顺带下载另一项。
	if (name === 'install-diary-plugins') entry.peers = ['diary-month-ledger'];
	if (name === 'diary-month-ledger') entry.peers = ['install-diary-plugins'];
	const { files } = extractAndValidateSkillPackage(bytes, entry);
	const content = ['SKILL.md', ...refs.map(ref => `references/${ref}`)];
	expect([...files.keys()].sort()).toEqual(['LICENSE', 'package.json', ...content].sort());
	expect(files.get('LICENSE')).toEqual(await readFile('LICENSE'));
	expect(files.get('SKILL.md')?.byteLength).toBeLessThanOrEqual(8192);
	const pkg = JSON.parse(Buffer.from(files.get('package.json')!).toString('utf8'));
	expect(pkg).toMatchObject({
		name: entry.package, version: entry.version, license: entry.license,
		repository: { url: expect.stringContaining(entry.repo!) },
	});
	expect(pkg.ratel).toEqual({ skill: name, minAppVersion: TEST_HOST });
	for (const key of ['scripts', 'dependencies', 'devDependencies', 'peerDependencies', 'peers']) {
		expect(pkg).not.toHaveProperty(key);
	}

	return { bytes, entry, filename, content };
}

/** 下载端只提供当前这一份包，其余步骤均经由商店安装器和实际文件系统。 */
async function installOne({ entry, filename, bytes }: Awaited<ReturnType<typeof packOne>>) {
	const { name, integrity } = entry;
	const globalSkillsDir = path.join(dir, 'skills');
	const tarball = `https://registry.npmjs.org/${entry.package}/-/${filename}`;
	const installer = new SkillInstaller({
		globalSkillsDir, appVersion: TEST_HOST,
		requestUrl: async ({ url }) => {
			if (url === tarball) return { status: 200, arrayBuffer: Uint8Array.from(bytes).buffer };
			expect(url).toBe(`https://registry.npmjs.org/${encodeURIComponent(entry.package)}`);
			return { status: 200, json: { versions: { [entry.version]: { dist: { tarball, integrity } } } } };
		},
	});
	await expect(installer.install(entry, [])).resolves.toMatchObject({ kind: 'installed', version: entry.version });
	expect(await installer.describeInstalled([entry])).toMatchObject([{ name, drift: false, dirExists: true }]);
	const { skills, warnings } = await new SkillLoader([new SkillFsAdapter('global', globalSkillsDir)]).loadAll();
	expect(warnings).toEqual([]);
	expect(skills).toMatchObject([{ source: 'global', manifest: { name, enabled: true, activation: 'auto' } }]);
	const registry = new SkillRegistry();
	registry.reload(skills, warnings);
	return { registry, globalSkillsDir };
}

describe('官方技能离线打包', () => {
	it('打包 - 文件头指定脚本语言 - 在读取描述时拒绝，尚未复制资源或启动 npm', async () => {
		// 仅复用项目依赖和源码。夹具只有纯数据且不提供许可证，避免误入后续打包步骤。
		for (const name of ['node_modules', 'src']) {
			await symlink(path.resolve(name), path.join(dir, name), 'junction');
		}
		const script = path.join(dir, 'scripts', path.basename(SCRIPT));
		const source = path.join(dir, 'official-skills', 'knowledge-mining');
		await mkdir(path.dirname(script));
		await copyFile(SCRIPT, script);
		await mkdir(source, { recursive: true });
		await writeFile(path.join(source, 'SKILL.md'), '---js\n{"description":"测试描述"}\n---\n');
		const out = path.join(dir, 'out');
		const result = spawnSync(process.execPath, [
			script, '--out', out, '--min-app-version', TEST_HOST, 'knowledge-mining',
		], { encoding: 'utf8', timeout: 10_000 });
		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain('技能文件头不支持 JavaScript');
		expect(await readdir(out)).toEqual([]);
	});

	it.each([
		{ label: '未提供最低版本', args: [] },
		{ label: '提供版本范围', args: ['--min-app-version', '^2.0.0'] },
	])('打包 - $label - 拒绝生成包', async ({ args }) => {
		const result = pack(...args);
		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain('--min-app-version');
		expect(await readdir(dir)).toEqual([]);
	});

	it('打包 - 未指定单项 - 输出三个独立的 npm 包', async () => {
		const result = pack('--min-app-version', TEST_HOST);
		expect(result.status, result.stderr).toBe(0);
		expect((await readdir(dir)).sort()).toEqual(SKILLS.map(({ name, version }) =>
			`ratel-works-obsidian-skill-${name}-${version}.tgz`,
		).sort());
	}, 30_000);

	it('知识挖掘 - 普通说明 - 先取方法，按授权范围分析，在聊天里交付报告链接', async () => {
		const source = await readFile('official-skills/knowledge-mining/SKILL.md', 'utf8');
		const { data, content } = parseSkillFrontmatter(source);
		expect(data).not.toHaveProperty('analysis');
		expect(data).not.toHaveProperty('peers');
		expect(content).toMatch(/read_skill_reference[\s\S]*vector_overview/);
		expect(content).toMatch(/全库/);
		expect(content).toContain('vector_overview({"words":true,"excerpts":true})');
		expect(content).toMatch(/默认.*false/);
		expect(content).toMatch(/24 次.*12 段.*480/);
		expect(content).toMatch(/未获.*原文.*统计/);
		expect(content).toContain('绕过限制');
		expect(content).toMatch(/render_report[\s\S]*article[\s\S]*\[e1\]/);
		expect(content).toMatch(/聊天[\s\S]*\[[^\]]+\]\(url\)/);
		expect(content).toMatch(/不要自动打开.*另建文件/);
	});

	it('知识挖掘 - 方法中给出的取证调用 - 示例使用真实工具接受的参数', async () => {
		const method = await readFile('official-skills/knowledge-mining/references/analysis.md', 'utf8');
		const definitions = exploreDefinitions(true);
		const calls = Array.from(method.matchAll(/(vector_\w+|read_evidence)\((\{[^}]*\})\)/g));
		for (const [example, name, args] of calls) {
			expect(validCall({ id: 'example', name: name!, args: JSON.parse(args!) }, definitions), example).toBe(true);
		}
		expect(calls.map(match => match[1])).toEqual(expect.arrayContaining([
			'vector_relations', 'vector_evolution', 'vector_cluster', 'vector_neighbors', 'read_evidence',
		]));
	});

	it('知识挖掘 - 分析方法 - 跨领域抽样、检验不同解释并回到作者的选择', async () => {
		const method = await readFile('official-skills/knowledge-mining/references/analysis.md', 'utf8');
		expect(method).toMatch(/两期.*分母.*占比/);
		expect(method).toMatch(/抽样.*边缘.*小主题/);
		expect(method).toMatch(/跨领域.*两端.*模板/);
		expect(method).toMatch(/原句.*本人.*团队.*摘录/);
		expect(method).toMatch(/同一事件.*转述.*一次/);
		expect(method).toMatch(/竞争解释.*独立来源/);
		expect(method).toMatch(/反例.*撤回/);
		expect(method).toMatch(/记录者.*归因.*推测/);
		expect(method).toMatch(/先后.*不能证明因果/);
		expect(method).toMatch(/长期趋势.*局部案例.*全库/);
		expect(method).toMatch(/证据.*改变选择.*照旧/);
	});

	it('知识挖掘 - 通过普通会话激活 - 按正文参数读取方法，禁用后拒绝再次读取', async () => {
		const { name } = KNOWLEDGE_PACKAGE;
		const { registry } = await installOne(await packOne(KNOWLEDGE_PACKAGE));
		const appendToSession = vi.fn<(skill: string, instructions: string) => void>();
		const activate = createActivateSkillTool(registry, {
			name: 'activate_skill', description: '激活技能', parameters: {},
		}, { hasInSession: () => false, appendToSession });
		await activate.execute({ name });
		const instructions = registry.get(name)!.instructions;
		expect(appendToSession).toHaveBeenCalledWith(name, instructions);
		// 用正文中实际给出的参数执行，防止把 references/ 前缀误传给工具。
		const call = instructions.match(/read_skill_reference\((\{[^}]+\})\)/);
		expect(call).not.toBeNull();
		const args = JSON.parse(call![1]!);
		expect(args).toEqual({ skillName: name, path: 'analysis.md' });
		const reader = createReadSkillReferenceTool(registry, {
			name: 'read_skill_reference', description: '读取参考', parameters: {},
		});
		await expect(reader.execute(args)).resolves.toBe(
			await readFile('official-skills/knowledge-mining/references/analysis.md', 'utf8'),
		);
		registry.setEnabled(name, false);
		await expect(reader.execute(args)).rejects.toThrow();
		await expect(activate.execute({ name })).rejects.toThrow();
	}, 30_000);

	it('网站技能装入当前库 - 参考资料从库根读取 - 禁止链接越界', async () => {
		const name = 'lesson-review';
		const folder = '.ratel/skills/' + name;
		const refs = path.join(dir, folder, 'references');
		await mkdir(refs, { recursive: true });
		await writeFile(path.join(refs, 'example.md'), '说明');
		const { skills, warnings } = await new SkillLoader([{
			rootDir: '.ratel/skills', source: 'vault', listSkillFolders: async () => [name],
			readSkillManifest: async () => '---\nname: lesson-review\ndescription: 测试说明\n---\n读参考',
		}]).loadAll();
		const registry = new SkillRegistry();
		registry.reload(skills, warnings);
		const reader = createReadSkillReferenceTool(registry, {
			name: 'read_skill_reference', description: '读取参考', parameters: {},
		}, () => dir);
		await expect(reader.execute({ skillName: name, path: 'example.md' })).resolves.toBe('说明');
		await writeFile(path.join(dir, folder, 'private.md'), '不属于参考目录');
		await symlink(path.join(dir, folder, 'private.md'), path.join(refs, 'internal.md'));
		await expect(reader.execute({ skillName: name, path: 'internal.md' })).rejects.toThrow();
		await writeFile(path.join(dir, 'outside.md'), '越界');
		await symlink(path.join(dir, 'outside.md'), path.join(refs, 'link.md'));
		await expect(reader.execute({ skillName: name, path: 'link.md' })).rejects.toThrow();
	});

	it.each(SKILLS)('单装 $name - 空目录 - 仅加载本技能及其原始资源', async item => {
		const { name, refs } = item;
		const packed = await packOne(item);
		const { registry, globalSkillsDir } = await installOne(packed);
		const source = path.join('official-skills', name);
		for (const rel of packed.content) {
			expect(await readFile(path.join(globalSkillsDir, name, rel))).toEqual(await readFile(path.join(source, rel)));
		}
		const reader = createReadSkillReferenceTool(registry, {
			name: 'read_skill_reference', description: '读取参考', parameters: {},
		});
		for (const ref of refs) {
			await expect(reader.execute({ skillName: name, path: ref })).resolves.toBe(
				await readFile(path.join(source, 'references', ref), 'utf8'),
			);
		}
	}, 30_000);
});
