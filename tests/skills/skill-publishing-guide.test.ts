/**
 * @file tests/skills/skill-publishing-guide.test.ts
 * @description 用开发指南的示例验证实际商店安装契约及收录表单，不上传 npm 或创建 Issue。
 * @module tests/skills/skill-publishing-guide
 * @depends npm pack, yaml, skills/store/skill-package
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it, expect } from 'vitest';
import { parse } from 'yaml';
import { extractAndValidateSkillPackage } from '../../src/skills/store/skill-package';
import { parseSkillFrontmatter } from '../../src/skills/skill-frontmatter';

const manual = 'docs/contributing/publish-skill.md';

it('开发指南 - 从示例直接打包 - 通过商店的安装校验', async () => {
	const catalog = JSON.parse(await readFile('site/reference/api/manifest.json', 'utf8'));
	const guide = await readFile('site/reference/api/' + catalog.latestStable + '/authoring.md', 'utf8');
	const skill = guide.match(/^```markdown\n([\s\S]*?)^```/m)![1]!;
	const doc = await readFile(manual, 'utf8');
	const json = doc.match(/^```json\n([\s\S]*?)^```/m)![1]!;
	const pkg = JSON.parse(json);
	const name = parseSkillFrontmatter(skill).data.name;
	expect(name).toEqual(pkg.ratel.skill);
	const dir = await mkdtemp(path.join(tmpdir(), 'ratel-publishing-doc-'));
	try {
		await writeFile(path.join(dir, 'SKILL.md'), skill);
		await writeFile(path.join(dir, 'package.json'), json);
		const npm = process.env.npm_execpath;
		const args = ['pack', '--ignore-scripts', '--offline', '--json'];
		const output = execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args,
			{ cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
		const [{ filename, integrity }] = JSON.parse(output);
		const { files } = extractAndValidateSkillPackage(await readFile(path.join(dir, filename)), {
			name: pkg.ratel.skill, package: pkg.name, version: pkg.version, license: pkg.license, integrity,
			minAppVersion: pkg.ratel.minAppVersion, hasScripts: false, channel: 'recommended',
			status: 'active', description: pkg.description,
		});
		expect([...files.keys()].sort()).toEqual(['SKILL.md', 'package.json']);
		expect(doc).toContain(filename);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30_000);

it('技能收录表单 - 作者发包与申请 - 声明最低插件版本、核验信息和脚本用途', async () => {
	const form = parse(await readFile('.github/ISSUE_TEMPLATE/skill-submission.yml', 'utf8'));
	const fields = new Map<string, { validations?: {required?: boolean} }>(
		form.body.filter((q: { id?: string }) => q.id).map((q: {id: string}) => [q.id, q]));
	for (const id of ['skill-name', 'summary', 'description', 'package', 'version', 'min-app-version',
		'integrity', 'repo', 'license', 'channel', 'channel-reason', 'has-scripts']) {
		expect(fields.get(id)?.validations?.required, id).toBe(true);
	}
	expect(fields.has('scripts-purpose')).toBe(true);
	expect(JSON.stringify(form)).toContain('publish-skill.md');
});
