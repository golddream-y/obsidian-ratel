/**
 * @file tests/skills/store/skill-package.test.ts
 * @description 技能包解包白名单与内容校验测试(S-SKILL-STORE §12.2-§12.4)
 * @module tests/skills/store/skill-package
 */

import { describe, expect, it } from 'vitest';
import {
	MAX_FILE_BYTES,
	SkillPackageError,
	extractAndValidateSkillPackage,
	extractSkillPackage,
	validateSkillPackage,
} from '../../../src/skills/store/skill-package';
import type { SkillIndexEntry } from '../../../src/skills/store/skill-index';
import { buildPaxEntry, buildTarball, type TarEntryInput } from '../../helpers/tar-builder';

const ENTRY: SkillIndexEntry = {
	name: 'daily-ledger',
	channel: 'official',
	status: 'active',
	description: '每日台账',
	package: '@acme/ratel-skill-daily-ledger',
	version: '1.2.0',
	integrity: 'sha512-abc==',
	minAppVersion: '1.6.0',
	hasScripts: false,
};

const SKILL_MD = ['---', 'name: daily-ledger', 'description: 每日台账', '---', '', '# 用法', ''].join('\n');

/** 生成合法 package.json。 */
function packageJson(overrides: Record<string, unknown> = {}): string {
	return JSON.stringify({
		name: '@acme/ratel-skill-daily-ledger',
		version: '1.2.0',
		description: '每日台账',
		license: 'MIT',
		repository: { type: 'git', url: 'https://github.com/acme/skill-daily-ledger' },
		files: ['SKILL.md', 'references/', 'scripts/'],
		ratel: { skill: 'daily-ledger', minAppVersion: '1.6.0' },
		...overrides,
	});
}

/** 基础合法条目集合。 */
function baseEntries(extra: TarEntryInput[] = []): TarEntryInput[] {
	return [
		{ path: 'package/', type: '5' },
		{ path: 'package/SKILL.md', data: SKILL_MD },
		{ path: 'package/package.json', data: packageJson() },
		...extra,
	];
}

/** 断言抛出的错误分类。 */
function expectCode(fn: () => void, code: string): void {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(SkillPackageError);
		expect((err as SkillPackageError).code).toBe(code);
		return;
	}
	throw new Error(`期望抛出 ${code},但没有抛错`);
}

describe('解包安全', () => {
	it('合法 tarball - 解包通过 - 文件路径归一化为技能根相对路径', () => {
		const extracted = extractSkillPackage(buildTarball(baseEntries()));
		expect(Array.from(extracted.files.keys()).sort()).toEqual(['SKILL.md', 'package.json']);
	});

	it('路径含 ../ - 拒包', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package/../evil.md', data: 'x' }]))),
			'path',
		);
	});

	it('绝对路径 - 拒包', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: '/etc/evil.md', data: 'x' }]))),
			'path',
		);
	});

	it('反斜杠路径 - 拒包', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package\\SKILL.md', data: 'x' }]))),
			'path',
		);
	});

	it('符号链接 typeflag 2 - 整包拒绝', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/link', type: '2', linkname: '/etc/passwd' }])),
				),
			'entryType',
		);
	});

	it('硬链接 typeflag 1 - 整包拒绝', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package/link', type: '1' }]))),
			'entryType',
		);
	});

	it('字符设备 typeflag 3 - 整包拒绝', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package/dev', type: '3' }]))),
			'entryType',
		);
	});

	it('FIFO typeflag 6 - 整包拒绝', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package/fifo', type: '6' }]))),
			'entryType',
		);
	});

	it('白名单外 .yaml 配置 - 拒包(禁止 profile 注入)', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/ratel-profile.yaml', data: 'a: 1' }])),
				),
			'whitelist',
		);
	});

	it('scripts/x.py - 非 JS 脚本拒包', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package/scripts/x.py', data: 'x' }]))),
			'whitelist',
		);
	});

	it('点文件与 node_modules - 拒包', () => {
		expectCode(
			() => extractSkillPackage(buildTarball(baseEntries([{ path: 'package/.gitignore', data: 'x' }]))),
			'path',
		);
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/node_modules/a/index.js', data: 'x' }])),
				),
			'path',
		);
	});

	it('references 下再出现 SKILL.md - 拒包(包内唯一)', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/references/SKILL.md', data: SKILL_MD }])),
				),
			'whitelist',
		);
	});

	it('references 下名字含 skill.md 的资料 - 不误伤 - 允许', () => {
		expect(() =>
			extractSkillPackage(
				buildTarball(baseEntries([{ path: 'package/references/my-skill.md', data: '# 参考' }])),
			),
		).not.toThrow();
	});

	it('gzip 解压超过 10 MiB - 中止(压缩炸弹)', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/assets/big.bin', data: Buffer.alloc(11 * 1024 * 1024) }])),
				),
			'size',
		);
	});

	it('同一路径重复 - 拒包', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/SKILL.md', data: SKILL_MD }])),
				),
			'duplicate',
		);
	});

	it('大小写冲突路径 - 拒包', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(
						baseEntries([
							{ path: 'package/README.md', data: 'a' },
							{ path: 'package/readme.md', data: 'b' },
						]),
					),
				),
			'duplicate',
		);
	});

	it('SKILL.md 超过 64 KiB - 拒包', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball([
						{ path: 'package/', type: '5' },
						{ path: 'package/SKILL.md', data: 'x'.repeat(64 * 1024 + 1) },
						{ path: 'package/package.json', data: packageJson() },
					]),
				),
			'size',
		);
	});

	it('单文件超过 2 MiB - 拒包', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/assets/big.png', data: Buffer.alloc(MAX_FILE_BYTES + 1) }])),
				),
			'size',
		);
	});

	it('文件数超过 200 - 拒包', () => {
		const extras: TarEntryInput[] = Array.from({ length: 199 }, (_, i) => ({
			path: `package/references/ref-${i}.md`,
			data: 'x',
		}));
		expectCode(() => extractSkillPackage(buildTarball(baseEntries(extras))), 'count');
	});

	it('tar 头声明大小与实际不符 - 中止', () => {
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball(baseEntries([{ path: 'package/README.md', data: 'short', declaredSize: 4096 }])),
				),
			'tar',
		);
	});

	it('PAX 头把路径改成穿越 - 拒包', () => {
		const pax = buildPaxEntry({ path: 'package/../evil.md' });
		expectCode(
			() =>
				extractSkillPackage(
					buildTarball([...baseEntries(), ...pax, { path: 'placeholder', data: 'x' }]),
				),
			'path',
		);
	});

	it('非 gzip 字节 - 拒包', () => {
		expectCode(() => extractSkillPackage(Buffer.from('not gzip')), 'gzip');
	});
});

describe('包契约内容校验', () => {
	it('合法包 - 校验通过', () => {
		expect(() => extractAndValidateSkillPackage(buildTarball(baseEntries()), ENTRY)).not.toThrow();
	});

	it('缺 SKILL.md - 拒包', () => {
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([{ path: 'package/package.json', data: packageJson() }]),
					),
					ENTRY,
				),
			'missingSkillMd',
		);
	});

	it('SKILL.md name 与索引不一致 - 拒包', () => {
		const wrong = SKILL_MD.replace('name: daily-ledger', 'name: other-skill');
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([
							{ path: 'package/SKILL.md', data: wrong },
							{ path: 'package/package.json', data: packageJson() },
						]),
					),
					ENTRY,
				),
			'frontmatter',
		);
	});

	it('dependencies 非空 - 拒包', () => {
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([
							{ path: 'package/SKILL.md', data: SKILL_MD },
							{ path: 'package/package.json', data: packageJson({ dependencies: { x: '1.0.0' } }) },
						]),
					),
					ENTRY,
				),
			'installScript',
		);
	});

	it('含 postinstall - 拒包', () => {
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([
							{ path: 'package/SKILL.md', data: SKILL_MD },
							{ path: 'package/package.json', data: packageJson({ scripts: { postinstall: 'x' } }) },
						]),
					),
					ENTRY,
				),
			'installScript',
		);
	});

	it('version 与索引不一致 - 拒包', () => {
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([
							{ path: 'package/SKILL.md', data: SKILL_MD },
							{ path: 'package/package.json', data: packageJson({ version: '1.3.0' }) },
						]),
					),
					ENTRY,
				),
			'packageJson',
		);
	});

	it('hasScripts 与内容不一致 - 拒包', () => {
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([
							...baseEntries([{ path: 'package/scripts/report.js', data: 'export {}' }]),
						]),
					),
					ENTRY,
				),
			'hasScripts',
		);
	});

	it('package.json 的 ratel.skill 与索引不一致 - 拒包', () => {
		expectCode(
			() =>
				validateSkillPackage(
					extractSkillPackage(
						buildTarball([
							{ path: 'package/SKILL.md', data: SKILL_MD },
							{
								path: 'package/package.json',
								data: packageJson({ ratel: { skill: 'other', minAppVersion: '1.6.0' } }),
							},
						]),
					),
					ENTRY,
				),
			'packageJson',
		);
	});
});
