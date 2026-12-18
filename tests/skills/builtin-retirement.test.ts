/**
 * @file tests/skills/builtin-retirement.test.ts
 * @description 内置退役清理行为与快照一致性测试(S-SKILL-STORE §12.17-§12.18)
 * @module tests/skills/builtin-retirement
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import { afterEach, describe, expect, it } from 'vitest';
import {
	BUILTIN_SKILL_RETIRED,
	cleanupRetiredBuiltinSkills,
	hashFileBytes,
	hashNormalizedBody,
	normalizeSkillBody,
} from '../../src/skills/builtin-retirement';

const REPO_ROOT = process.cwd();
const SNAPSHOT_DIR = path.join(REPO_ROOT, 'src/skills/builtin-retired');
const BUILTIN_DIR = path.join(REPO_ROOT, 'src/skills/builtin');

let dir: string;

afterEach(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
});

/** 建临时 skills 目录。 */
async function makeSkillsDir(): Promise<string> {
	dir = await mkdtemp(path.join(tmpdir(), 'ratel-retire-'));
	return path.join(dir, 'skills');
}

/** 把快照写到 `<skillsDir>/<name>`。 */
async function writeSnapshotSkill(
	skillsDir: string,
	name: string,
	content?: string,
	extra: Record<string, string> = {},
): Promise<string> {
	const target = path.join(skillsDir, name);
	await mkdir(target, { recursive: true });
	const raw = content ?? (await readFile(path.join(SNAPSHOT_DIR, `${name}.SKILL.md`), 'utf-8'));
	await writeFile(path.join(target, 'SKILL.md'), raw, 'utf-8');
	for (const [rel, text] of Object.entries(extra)) {
		const abs = path.join(target, rel);
		await mkdir(path.dirname(abs), { recursive: true });
		await writeFile(abs, text, 'utf-8');
	}
	return target;
}

describe('退役清单快照一致性', () => {
	it('常量 hash - 用快照文件重新计算 - 完全一致', async () => {
		for (const item of BUILTIN_SKILL_RETIRED) {
			const raw = await readFile(path.join(SNAPSHOT_DIR, `${item.name}.SKILL.md`), 'utf-8');
			expect(hashNormalizedBody(raw), item.name).toBe(item.expectedBodySha256);
			for (const [rel, expected] of Object.entries(item.expectedFiles)) {
				const bytes = await readFile(
					path.join(SNAPSHOT_DIR, `${item.name}.references`, path.basename(rel)),
				);
				expect(hashFileBytes(bytes), `${item.name}/${rel}`).toBe(expected);
			}
		}
	});

	it('当前内置源 - 与快照正文一致 - 防止快照漂移', async () => {
		for (const item of BUILTIN_SKILL_RETIRED) {
			const current = await readFile(path.join(BUILTIN_DIR, item.name, 'SKILL.md'), 'utf-8');
			const snapshot = await readFile(path.join(SNAPSHOT_DIR, `${item.name}.SKILL.md`), 'utf-8');
			expect(hashNormalizedBody(current), item.name).toBe(hashNormalizedBody(snapshot));
		}
	});

	it('规范化正文 - 只去掉 version - 其它 frontmatter 变化仍会改变 hash', () => {
		const raw = ['---', 'name: demo', 'description: d', '---', '', 'body', ''].join('\n');
		const withVersion = matter.stringify(matter(raw).content, { ...matter(raw).data, version: '1.2.3' });
		expect(normalizeSkillBody(withVersion)).toBe(normalizeSkillBody(raw));
		const changed = raw.replace('description: d', 'description: changed');
		expect(hashNormalizedBody(changed)).not.toBe(hashNormalizedBody(raw));
	});

	it('迁移后正文 - instructions 不超过 8 KiB - 模板落在 references', async () => {
		for (const name of ['install-diary-plugins', 'diary-month-ledger']) {
			const raw = await readFile(path.join(BUILTIN_DIR, name, 'SKILL.md'), 'utf-8');
			expect(Buffer.byteLength(matter(raw).content, 'utf-8'), name).toBeLessThanOrEqual(8192);
		}
		for (const rel of ['references/daily-note-template.md', 'references/month-note-template.md']) {
			const bytes = await readFile(path.join(BUILTIN_DIR, 'install-diary-plugins', rel));
			expect(bytes.byteLength).toBeGreaterThan(0);
		}
	});
});

describe('退役清理', () => {
	const item = BUILTIN_SKILL_RETIRED.find((entry) => entry.name === 'diary-month-ledger')!;

	it('未改动的退役目录 - 删除', async () => {
		const skillsDir = await makeSkillsDir();
		const target = await writeSnapshotSkill(skillsDir, item.name);
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [],
			retired: [item],
		});
		expect(result.removed).toEqual([item.name]);
		await expect(readFile(path.join(target, 'SKILL.md'), 'utf-8')).rejects.toThrow();
	});

	it('目录里多出文件 - 保留并标「有本地改动」', async () => {
		const skillsDir = await makeSkillsDir();
		await writeSnapshotSkill(skillsDir, item.name, undefined, { 'notes.md': 'mine' });
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [],
			retired: [item],
		});
		expect(result.removed).toEqual([]);
		expect(result.retained[0]).toMatchObject({ name: item.name, reason: 'modified' });
	});

	it('用户改写 SKILL.md - 保留', async () => {
		const skillsDir = await makeSkillsDir();
		const raw = await readFile(path.join(SNAPSHOT_DIR, `${item.name}.SKILL.md`), 'utf-8');
		await writeSnapshotSkill(skillsDir, item.name, `${raw}\n用户补充`);
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [],
			retired: [item],
		});
		expect(result.retained[0]).toMatchObject({ reason: 'modified' });
	});

	it('仅 version 不同（跨版本升级）- 仍能匹配并删除', async () => {
		const skillsDir = await makeSkillsDir();
		const parsed = matter(await readFile(path.join(SNAPSHOT_DIR, `${item.name}.SKILL.md`), 'utf-8'));
		const older = matter.stringify(parsed.content, { ...parsed.data, version: '1.4.2' });
		await writeSnapshotSkill(skillsDir, item.name, older);
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [],
			retired: [item],
		});
		expect(result.removed).toEqual([item.name]);
	});

	it('仍在内置清单里（重叠期）- 跳过，不删不标待清理', async () => {
		const skillsDir = await makeSkillsDir();
		await writeSnapshotSkill(skillsDir, item.name);
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [item.name],
			retired: [item],
		});
		expect(result).toEqual({ removed: [], retained: [] });
	});

	it('目录不存在 - 直接跳过', async () => {
		const skillsDir = await makeSkillsDir();
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [],
			retired: [item],
		});
		expect(result).toEqual({ removed: [], retained: [] });
	});

	it('删除失败 - 标「删除失败」，下次启动可重试', async () => {
		const skillsDir = await makeSkillsDir();
		await writeSnapshotSkill(skillsDir, item.name);
		const result = await cleanupRetiredBuiltinSkills({
			skillsDir,
			currentBuiltinNames: [],
			retired: [item],
			remove: async () => {
				throw new Error('EBUSY');
			},
		});
		expect(result.retained[0]).toMatchObject({ reason: 'deleteFailed' });
	});
});
