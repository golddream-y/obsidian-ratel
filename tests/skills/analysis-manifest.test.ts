/**
 * @file tests/skills/analysis-manifest.test.ts
 * @description 验证分析声明的加载降级和官方包约束。
 * @module tests/skills/analysis-manifest
 */

import { describe, expect, it } from 'vitest';
import { SkillLoader } from '../../src/skills/skill-loader';
import { validateSkillPackage } from '../../src/skills/store/skill-package';
import type { SkillIndexEntry } from '../../src/skills/store/skill-index';

const analysis = { version: 1, selection: 'cross-topic', view: 'relations' };
const entry: SkillIndexEntry = {
	name: 'knowledge-mining', channel: 'official', status: 'active', description: '对照',
	package: '@ratel-works/obsidian-skill-knowledge-mining', version: '1.0.0', integrity: 'sha512-test',
	minAppVersion: '1.7.0', hasScripts: false,
};

function manifest(value: unknown): string {
	return `---\nname: knowledge-mining\ndescription: 对照\nanalysis: ${JSON.stringify(value)}\n---\n用法`;
}

function load(value: unknown) {
	return new SkillLoader([{
		source: 'vault', rootDir: 'skills',
		listSkillFolders: async () => [entry.name],
		readSkillManifest: async () => manifest(value),
	}]).loadAll();
}

describe('分析声明', () => {
	it('加载 - 仅含已支持字段 - 保存声明供宿主检查', async () => {
		const { skills, warnings } = await load(analysis);
		expect(skills[0]?.manifest.analysis).toEqual(analysis);
		expect(warnings).toHaveLength(0);
	});

	it.each([
		{ version: 2 }, { selection: 'all' }, { view: 'other' }, { path: 'other.md' }, { tools: [] },
	])('加载 - 不支持的声明 %j - 忽略能力并保留普通技能', async (invalid) => {
		const { skills, warnings } = await load({ ...analysis, ...invalid });
		expect(skills[0]?.instructions).toBe('用法');
		expect(skills[0]?.manifest.analysis).toBeUndefined();
		expect(warnings[0]?.message).toContain('analysis');
	});
});

function filesFor(pkgName = entry.package) {
	return new Map([
		['SKILL.md', Buffer.from(manifest(analysis))],
		['references/analysis.md', Buffer.from('共同点？')],
		['package.json', Buffer.from(JSON.stringify({
			name: pkgName, version: entry.version, description: '对照', license: 'MIT', repository: 'repo',
			files: ['SKILL.md', 'references'], ratel: { skill: entry.name, minAppVersion: entry.minAppVersion },
		}))],
	]);
}

describe('官方知识挖掘包', () => {
	it('解析 - 脚本语言文件头 - 安装与本地加载均不接受', async () => {
		const raw = `---js\n${JSON.stringify({ name: entry.name, description: '对照', analysis })}\n---\n用法`;
		const files = filesFor();
		files.set('SKILL.md', Buffer.from(raw));
		const { skills } = await new SkillLoader([{
			source: 'global', rootDir: 'skills',
			listSkillFolders: async () => [entry.name], readSkillManifest: async () => raw,
		}]).loadAll();
		expect(skills).toHaveLength(0);
		expect(() => validateSkillPackage({ files }, entry)).toThrow();
	});

	it('校验 - package.json 附含普通脚本 - 官方分析包拒绝', () => {
		const files = filesFor();
		const pkg = JSON.parse(files.get('package.json')!.toString());
		files.set('package.json', Buffer.from(JSON.stringify({ ...pkg, scripts: { test: 'test' } })));
		expect(() => validateSkillPackage({ files }, entry)).toThrow();
	});

	it('校验 - 清单和实际包名不一致 - 拒绝', () => {
		expect(() => validateSkillPackage({ files: filesFor('other') }, entry)).toThrow();
	});

	it('校验 - 声明附带额外字段或缺失 - 拒绝', () => {
		for (const data of [null, { ...analysis, endpoint: 'other' }]) {
			const files = filesFor();
			files.set('SKILL.md', Buffer.from(manifest(data)));
			expect(() => validateSkillPackage({ files }, entry)).toThrow();
		}
	});

	it('校验 - 声明脚本或配套技能 - 拒绝', () => {
		const files = filesFor();
		expect(() => validateSkillPackage({ files }, { ...entry, peers: ['diary'] })).toThrow();
		files.set('scripts/run.js', Buffer.from(''));
		expect(() => validateSkillPackage({ files }, { ...entry, hasScripts: true })).toThrow();
	});

	it('校验 - 对照问题为空或缺失 - 拒绝', () => {
		const files = filesFor();
		files.delete('references/analysis.md');
		expect(() => validateSkillPackage({ files }, entry)).toThrow();
		files.set('references/analysis.md', Buffer.from('   '));
		expect(() => validateSkillPackage({ files }, entry)).toThrow();
	});

	it('校验 - 整份 SKILL.md 超过 8192 字节 - 拒绝', () => {
		const files = filesFor();
		const header = manifest(analysis);
		files.set('SKILL.md', Buffer.from(header + 'x'.repeat(8192 - Buffer.byteLength(header))));
		expect(() => validateSkillPackage({ files }, entry)).not.toThrow();
		files.set('SKILL.md', Buffer.from(header + '字'.repeat(3000)));
		expect(() => validateSkillPackage({ files }, entry)).toThrow();
	});

	it('校验 - 同名第三方普通技能 - 无需分析声明和对照问题', () => {
		const files = filesFor('other');
		files.set('SKILL.md', Buffer.from(manifest(null)));
		files.delete('references/analysis.md');
		expect(() => validateSkillPackage({ files }, { ...entry, channel: 'recommended', package: 'other' })).not.toThrow();
	});
});
