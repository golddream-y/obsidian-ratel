/**
 * @file tests/skills/analysis-manifest.test.ts
 * @description 验证旧版分析声明的加载兼容性及各渠道共用的包校验。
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

describe('旧版分析声明', () => {
	it.each([analysis, { version: 2, selection: 'whole-vault', view: 'atlas' }])(
		'加载 - 历史版本 $version - 保留原始声明和技能正文', async value => {
			const { skills, warnings } = await load(value);
			expect(skills[0]?.manifest.analysis).toEqual(value);
			expect(skills[0]?.instructions).toBe('用法');
			expect(warnings).toHaveLength(0);
		},
	);

	it.each([
		{ version: 2 }, { selection: 'all' }, { view: 'other' }, { path: 'other.md' }, { tools: [] },
	])('加载 - 不支持的声明 %j - 忽略能力并保留普通技能', async (invalid) => {
		const { skills, warnings } = await load({ ...analysis, ...invalid });
		expect(skills[0]?.instructions).toBe('用法');
		expect(skills[0]?.manifest.analysis).toBeUndefined();
		expect(warnings[0]?.message).toContain('analysis');
	});
});

function filesFor(pkgName = entry.package, scripts?: Record<string, string>) {
	return new Map([
		['SKILL.md', Buffer.from(`---\nname: ${entry.name}\ndescription: 对照\n---\n用法`)],
		['package.json', Buffer.from(JSON.stringify({
			name: pkgName, version: entry.version, description: '对照', license: 'MIT', repository: 'repo',
			files: ['SKILL.md'], scripts, ratel: { skill: entry.name, minAppVersion: entry.minAppVersion },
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

	it('安装 - 历史包带旧声明和方法 - 仍可安装', () => {
		const files = filesFor();
		files.set('SKILL.md', Buffer.from(manifest(analysis)));
		files.set('references/analysis.md', Buffer.from('共同点？'));
		expect(() => validateSkillPackage({ files }, entry)).not.toThrow();
	});
});

describe.each([entry, { ...entry, channel: 'recommended' as const, package: 'other' }])(
	'知识挖掘技能包 $channel', item => {
		it('安装 - 只有普通技能说明 - 无需专用声明和特定参考文件', () => {
			expect(() => validateSkillPackage({ files: filesFor(item.package) }, item)).not.toThrow();
		});

		it('校验 - 清单和实际包名不一致 - 拒绝', () => {
			expect(() => validateSkillPackage({ files: filesFor('mismatch') }, item)).toThrow('packageJson: name');
		});

		it('校验 - 安装钩子与普通 npm 命令 - 仅拒绝安装钩子', () => {
			const files = filesFor(item.package, { postinstall: 'test' });
			expect(() => validateSkillPackage({ files }, item)).toThrow('installScript: postinstall');
			const ordinary = filesFor(item.package, { test: 'test' });
			expect(() => validateSkillPackage({ files: ordinary }, item)).not.toThrow();
		});

		it('校验 - 包内含技能脚本 - 必须与索引的脚本标记一致', () => {
			const files = filesFor(item.package);
			files.set('scripts/run.js', Buffer.from('export {}'));
			expect(() => validateSkillPackage({ files }, item)).toThrow('hasScripts');
			expect(() => validateSkillPackage({ files }, { ...item, hasScripts: true })).not.toThrow();
		});
	},
);
