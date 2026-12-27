/**
 * @file tests/skills/official-packages.test.ts
 * @description 离线打包三项官方技能，验证独立安装、资源读取和知识挖掘复核。
 * @module tests/skills/official-packages
 * @depends npm pack, skills/store, skills/skill-loader, ui/knowledge, adapters/knowledge-storage
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeDecisions } from '../../src/adapters/knowledge-storage';
import { SkillFsAdapter } from '../../src/adapters/skill-fs';
import type RatelVaultPlugin from '../../src/main';
import type { LLMClient } from '../../src/ports/llm';
import { KNOWLEDGE_SKILL_NAME, resolveKnowledgeEntry } from '../../src/skills/analysis-entry';
import { parseSkillFrontmatter } from '../../src/skills/skill-frontmatter';
import { SkillLoader } from '../../src/skills/skill-loader';
import { SkillRegistry } from '../../src/skills/skill-registry';
import type { SkillIndexEntry } from '../../src/skills/store/skill-index';
import { SkillInstaller } from '../../src/skills/store/skill-installer';
import { extractAndValidateSkillPackage } from '../../src/skills/store/skill-package';
import { createReadSkillReferenceTool } from '../../src/tools/read-skill-reference';
import { KnowledgeController } from '../../src/ui/knowledge/controller';
import { KnowledgeLaunch } from '../../src/ui/knowledge/launch';

const SCRIPT = path.resolve('scripts/pack-official-skills.mjs');
// 仅供安装器测试，不作为已验证的发布版本。
const TEST_HOST = '2.0.0-test.1';
const KNOWLEDGE_PACKAGE = { name: KNOWLEDGE_SKILL_NAME, refs: ['analysis.md'] };
const SKILLS = [
	KNOWLEDGE_PACKAGE,
	{ name: 'install-diary-plugins', refs: ['daily-note-template.md', 'month-note-template.md'] },
	{ name: 'diary-month-ledger', refs: [] },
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
async function packOne({ name, refs }: PackageCase) {
	const result = pack('--min-app-version', TEST_HOST, name);
	expect(result.status, result.stderr).toBe(0);
	const filename = `ratel-works-obsidian-skill-${name}-1.0.0-beta.1.tgz`;
	expect(await readdir(dir)).toEqual([filename]);
	const bytes = await readFile(path.join(dir, filename));
	const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
	expect(JSON.parse(result.stdout)).toMatchObject([{ filename, integrity }]);

	const entry: SkillIndexEntry = {
		name, package: `@ratel-works/obsidian-skill-${name}`, version: '1.0.0-beta.1',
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

	return { bytes, entry, filename, content, files };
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
	return { registry, installer, globalSkillsDir };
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
		expect((await readdir(dir)).sort()).toEqual(SKILLS.map(({ name }) =>
			`ratel-works-obsidian-skill-${name}-1.0.0-beta.1.tgz`,
		).sort());
	}, 30_000);

	it('知识挖掘 - 单装后手选官网两篇材料 - 确认后可回查原句，停用后拒绝再次发送', async () => {
		const { registry, installer } = await installOne(await packOne(KNOWLEDGE_PACKAGE));
		const entry = await resolveKnowledgeEntry(registry, installer, TEST_HOST);
		if (!entry.ok) throw new Error(entry.reason);
		const proposal = '这次我提议，先确认出了问题怎么退回旧版本，再定上线日期。';
		const decision = '新店开业前，运营团队决定把证照核验放在公布日期之前。';
		const notes = new Map([
			['产品上线复盘.md', '以前排完期才发现没有回滚预案。' + proposal],
			['门店筹备纪要.md', '上家店因证照没办齐推迟开业。' + decision],
		]);
		const paths = [...notes.keys()];
		// 只提供入口守卫用到的宿主能力，文件查询限制在这两篇虚构材料内。
		const launch = new KnowledgeLaunch({
			skillRegistry: registry, skillInstaller: installer, vault: { fileExists: async file => notes.has(file) },
		} as RatelVaultPlugin, dir, TEST_HOST);
		const facts = [
			{ id: 'f1', source: 1, quote: proposal, action: '提议', mode: '记录' },
			{ id: 'f2', source: 2, quote: decision, action: '决定', mode: '记录' },
		];
		const claim = '两份记录都把核验放在关键时间点之前。';
		const difference = '上线是定日期前的提议，开店是公布日期前的团队决定。';
		const chat = vi.fn<LLMClient['chat']>(async function* () {
			const relations = [{ kind: 'analogy', support: ['f1', 'f2'], against: [], claim, difference }];
			yield { text: JSON.stringify({ facts, relations, unknowns: ['后来是否照做？'] }), finishReason: 'stop' };
		});
		const openPanel = async () => {
			const controller = new KnowledgeController({
				questions: entry.questions,
				check: () => launch.current(entry.identity),
				host: () => ({
					identity: 'manual', dimensions: 512, current: () => true, busy: () => false,
					files: () => [...paths], allowed: file => notes.has(file), read: async file => notes.get(file)!,
					stat: file => ({ mtime: 1, size: Buffer.byteLength(notes.get(file)!) }),
					worker: { prepare: vi.fn(), add: vi.fn(), discover: vi.fn(), dispose: vi.fn() },
				}),
				model: () => ({ label: 'test', context: 8000, client: { chat } }),
				decisions: new KnowledgeDecisions(dir), open: vi.fn(), save: vi.fn(),
			});
			await controller.scan({}, vi.fn());
			return controller;
		};
		const panel = await openPanel();
		const preview = await panel.compare(paths);
		expect(preview.questions).toBe(entry.questions);
		expect(panel.previewBudget({})).toMatchObject({ allowed: true });
		expect(chat).not.toHaveBeenCalled();
		expect(await panel.analyze()).toMatchObject(facts);
		const [request] = chat.mock.calls[0]!;
		expect(request.messages).toEqual([
			{ role: 'system', content: expect.stringContaining(entry.questions) },
			{ role: 'user', content: JSON.stringify([...notes.values()]) },
		]);
		for (const file of paths) expect(JSON.stringify(request.messages)).not.toContain(file);
		expect(request.tools).toBeUndefined();
		expect(request.options).toEqual({ maxTokens: preview.outputLimit, thinking: 'disabled' });
		expect(panel.discoveries()).toMatchObject([{ claim, difference, support: facts }]);
		expect(await panel.knowledge()).toEqual([]);
		await panel.reviewDiscovery(panel.discoveries()[0]!, { kind: 'confirmed' });
		panel.cancel();

		const reopened = await openPanel();
		const saved = await reopened.knowledge();
		expect(saved).toMatchObject([{ claim, difference, paths, nodes: [{ action: '提议' }, { action: '决定' }] }]);
		const { excerpts } = await reopened.inspect(saved[0]!);
		expect(excerpts.map(part => part.text)).toEqual([...notes.values()]);
		expect(reopened.previewBudget({})).toMatchObject({ allowed: true });
		registry.setEnabled(KNOWLEDGE_SKILL_NAME, false);
		expect(await launch.resolve()).toEqual({ ok: false, reason: 'disabled' });
		await expect(reopened.analyze()).rejects.toThrow();
		expect(chat).toHaveBeenCalledOnce();
	}, 30_000);

	it.each(SKILLS)('单装 $name - 空目录 - 仅加载本技能及其原始资源', async ({ name, refs }) => {
		const packed = await packOne({ name, refs });
		const { registry, installer, globalSkillsDir } = await installOne(packed);
		const { content, files } = packed;
		const source = path.join(name === 'knowledge-mining' ? 'official-skills' : 'src/skills/builtin', name);
		for (const rel of content) {
			expect(await readFile(path.join(globalSkillsDir, name, rel))).toEqual(await readFile(path.join(source, rel)));
		}
		if (name === 'knowledge-mining') {
			const { data } = parseSkillFrontmatter(Buffer.from(files.get('SKILL.md')!).toString('utf8'));
			expect(data.analysis).toEqual({ version: 1, selection: 'cross-topic', view: 'relations' });
			expect(data).not.toHaveProperty('peers');
			expect(registry.get(name)?.instructions).toContain('references/analysis.md');
			const questions = await readFile(path.join(globalSkillsDir, name, 'references/analysis.md'), 'utf8');
			expect(questions).toContain('原句');
			expect(questions).toContain('反例');
			expect(await resolveKnowledgeEntry(registry, installer, TEST_HOST)).toMatchObject({
				ok: true, questions: questions.trim(),
			});
			expect(await resolveKnowledgeEntry(registry, installer, '1.7.0')).toEqual({
				ok: false, reason: 'incompatible',
			});
		} else {
			const reader = createReadSkillReferenceTool(registry, {
				name: 'read_skill_reference', description: '读取模板', parameters: {},
			});
			for (const ref of refs) {
				await expect(reader.execute({ skillName: name, path: ref })).resolves.toBe(
					await readFile(path.join(source, 'references', ref), 'utf8'),
				);
			}
		}
	}, 30_000);
});
