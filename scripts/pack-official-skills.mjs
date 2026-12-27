/**
 * @file scripts/pack-official-skills.mjs
 * @description 从官方技能原件生成本地测试包，使用商店运行时校验后再交付。
 * @module scripts/pack-official-skills
 * @depends npm pack, jiti, skills/skill-frontmatter, skills/store
 */

import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createJiti } from 'jiti';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const jiti = createJiti(import.meta.url, { fsCache: false });
const { parseSkillFrontmatter } = await jiti.import('../src/skills/skill-frontmatter.ts');
const { isExactSemver } = await jiti.import('../src/skills/store/skill-index.ts');
const { extractAndValidateSkillPackage } = await jiti.import('../src/skills/store/skill-package.ts');

// 日记仍随插件交付。并存期只从内置目录取原件，禁止复制出第二套正文和模板。
const PACKAGES = [
	{
		name: 'install-diary-plugins', version: '1.0.0-beta.1', root: 'src/skills/builtin',
		refs: ['daily-note-template.md', 'month-note-template.md'],
	},
	{ name: 'diary-month-ledger', version: '1.0.0-beta.1', root: 'src/skills/builtin', refs: [] },
	{ name: 'knowledge-mining', version: '1.0.0-beta.1', root: 'official-skills', refs: ['analysis.md'] },
];

const { values, positionals } = parseArgs({
	options: { out: { type: 'string' }, 'min-app-version': { type: 'string' } },
	allowPositionals: true,
});
const minAppVersion = values['min-app-version'];
if (!values.out || !minAppVersion || !isExactSemver(minAppVersion)) {
	throw new Error('请指定 --out <输出目录> 和 --min-app-version <精确的测试宿主版本>');
}
const selected = PACKAGES.filter(item => !positionals.length || item.name === positionals[0]);
if (positionals.length > 1 || selected.length === 0) throw new Error('请指定一个已登记的官方技能名，或留空打包全部。');

async function pack({ name, version, root, refs }, temp) {
	const source = path.join(ROOT, root, name);
	const cwd = path.join(temp, name);
	const skill = await readFile(path.join(source, 'SKILL.md'));
	if (skill.byteLength > 8192) throw new Error(`${name} 的 SKILL.md 超过 8192 字节`);
	const pkg = {
		name: `@ratel-works/obsidian-skill-${name}`,
		version,
		// 修复:写包前提取描述也须禁用脚本文件头，与安装和加载共用解析规则。
		description: parseSkillFrontmatter(skill.toString('utf8')).data.description,
		license: 'Apache-2.0',
		repository: { type: 'git', url: 'git+https://github.com/golddream-y/obsidian-ratel.git' },
		files: ['SKILL.md', 'LICENSE', ...refs.map(ref => `references/${ref}`)],
		ratel: { skill: name, minAppVersion },
	};
	// 只打包明确列出的原件，不把开发工具、草稿或其他技能带入压缩包。
	await mkdir(cwd);
	await writeFile(path.join(cwd, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
	await writeFile(path.join(cwd, 'SKILL.md'), skill);
	await copyFile(path.join(ROOT, 'LICENSE'), path.join(cwd, 'LICENSE'));
	if (refs.length) await mkdir(path.join(cwd, 'references'));
	for (const ref of refs) {
		await copyFile(path.join(source, 'references', ref), path.join(cwd, 'references', ref));
	}

	// 缓存、配置和中间产物均限制在临时目录中，不触发安装钩子或访问 registry。
	const args = ['pack', '--offline', '--ignore-scripts', '--json', '--no-update-notifier',
		'--cache', path.join(temp, 'cache'), '--userconfig', path.join(temp, 'npmrc')];
	const npm = process.env.npm_execpath;
	const output = execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args,
		{ cwd, encoding: 'utf8' });
	const [{ filename, integrity }] = JSON.parse(output);
	const tarball = path.join(cwd, filename);
	// 官方渠道与包名共同决定是否必须校验分析声明及对照问题。
	const { files } = extractAndValidateSkillPackage(await readFile(tarball), {
		name, version, package: pkg.name, minAppVersion, hasScripts: false,
		channel: 'official', status: 'active', description: pkg.description, integrity,
	});
	for (const file of pkg.files) {
		if (!files.get(file)?.byteLength) throw new Error(`${name} 缺少有效的 ${file}`);
	}
	await copyFile(tarball, path.join(values.out, filename));
	return { name, package: pkg.name, version, minAppVersion, filename, integrity };
}

await mkdir(values.out, { recursive: true });
const temp = await mkdtemp(path.join(tmpdir(), 'ratel-pack-'));
try {
	const results = [];
	for (const item of selected) results.push(await pack(item, temp));
	console.log(JSON.stringify(results, null, 2));
} finally {
	await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
