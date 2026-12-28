/**
 * @file src/skills/builtin-retirement.ts
 * @description 内置技能退役清理 — 只删除「内容未被用户改写」的旧内置目录(S-SKILL-STORE §8.4)
 * @module skills/builtin-retirement
 * @depends node:fs/promises, node:path, node:crypto, gray-matter
 */

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { parseSkillFrontmatter } from './skill-frontmatter';
import { devLogger } from '../logging/dev-logger';

/** 单个退役技能的期望快照。 */
export interface RetiredBuiltinSkill {
	/** 技能名(目录名) */
	name: string;
	/** 最后随插件发布的版本 */
	lastBuiltinVersion: string;
	/** 去掉 version 后规范化正文的 sha256(hex) */
	expectedBodySha256: string;
	/** 技能根内其它文件的期望 sha256(hex),如 references/ 模板 */
	expectedFiles: Record<string, string>;
}

/**
 * 两个日记技能已独立分发。旧内置副本只在与发布快照一致时清理。
 * 清理例程会跳过仍在 `BUILTIN_SKILLS` 里的名字,保证重叠期不被提前删除。
 *
 * 快照文件:`src/skills/builtin-retired/<name>.SKILL.md` 与
 * `src/skills/builtin-retired/install-diary-plugins.references/**`;
 * 单测会用快照重新计算并断言与下面的常量一致,防止手抄漂移。
 */
export const BUILTIN_SKILL_RETIRED: RetiredBuiltinSkill[] = [
	{
		name: 'install-diary-plugins',
		lastBuiltinVersion: '1.7.0',
		expectedBodySha256: '5ac191aa8802ba5c718a0cd22770a497a6eda6e6bc54c52fa1f21d639a4628d2',
		expectedFiles: {
			'references/daily-note-template.md': '65ee05adcbeb6ff047ebe0b20f2d291b3a14038f9c4052ccb67e4426d89768ad',
			'references/month-note-template.md': '35d48718c0f2c9e27ba69f00f522e2de74ffa1fe59e2085a78e5dac5edb95745',
		},
	},
	{
		name: 'diary-month-ledger',
		lastBuiltinVersion: '1.7.0',
		expectedBodySha256: '02d82a47da36e6c56057a3099426bc022c523c7f9beca7822aab379f5d13b177',
		expectedFiles: {},
	},
];

/** 清理结果 — retained 即界面上的「待清理」。 */
export interface BuiltinRetirementResult {
	removed: string[];
	retained: { name: string; reason: 'modified' | 'deleteFailed'; dir: string }[];
}

/** 清理依赖 — 目录与删除动作可注入,便于单测。 */
export interface CleanupRetiredOptions {
	/** `<pluginDir>/skills` */
	skillsDir: string;
	/** 当前构建仍内置的技能名(重叠期跳过,不删正在发布的版本) */
	currentBuiltinNames: readonly string[];
	/** 退役清单(默认用常量;测试可传夹具) */
	retired?: readonly RetiredBuiltinSkill[];
	/** 删除动作(默认 rm recursive force:false) */
	remove?: (dir: string) => Promise<void>;
}

/**
 * 规范化 SKILL.md 正文用于快照比对:解析 frontmatter,删除 `version` 后重建。
 *
 * 关键路径:不能按落盘全文比对 —— 内置写出会强制写入当前插件版本,
 * 跨版本升级时 `version` 必然不同;去掉 version 后正文与其它字段才是用户是否改写的判据。
 */
export function normalizeSkillBody(raw: string): string {
	const parsed = parseSkillFrontmatter(raw);
	const data: Record<string, unknown> = { ...parsed.data };
	delete data.version;
	return matter.stringify(parsed.content, data);
}

/**
 * 计算规范化正文的 sha256(hex)。
 */
export function hashNormalizedBody(raw: string): string {
	return createHash('sha256').update(normalizeSkillBody(raw), 'utf-8').digest('hex');
}

/** 计算原始字节的 sha256(hex),用于 references 等非 frontmatter 文件。 */
export function hashFileBytes(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

/**
 * 执行退役清理。
 *
 * 关键路径(spec §8.4):
 * - 只处理退役清单里的名字;仍在当前内置清单里的跳过(重叠期保护)
 * - 目录必须只含快照允许的文件,且 SKILL.md(去 version)与各文件 hash 全部一致
 * - 任一不一致 → 保留并标「有本地改动」,绝不自动删除
 * - 删除失败 → 标「删除失败」,下次启动重试
 *
 * @param options - 目录、当前内置清单与可注入的删除动作
 */
export async function cleanupRetiredBuiltinSkills(
	options: CleanupRetiredOptions,
): Promise<BuiltinRetirementResult> {
	const result: BuiltinRetirementResult = { removed: [], retained: [] };
	const retired = options.retired ?? BUILTIN_SKILL_RETIRED;
	const remove = options.remove ?? ((dir: string) => rm(dir, { recursive: true, force: false }));

	for (const item of retired) {
		if (options.currentBuiltinNames.includes(item.name)) continue;
		const dir = path.join(options.skillsDir, item.name);
		const inspection = await inspectRetiredDir(dir, item);
		if (inspection === 'missing') continue;
		if (inspection === 'modified') {
			result.retained.push({ name: item.name, reason: 'modified', dir });
			devLogger.warn('skill', `退役内置技能保留(有本地改动): ${item.name}`);
			continue;
		}
		try {
			await remove(dir);
			result.removed.push(item.name);
			devLogger.info('skill', `已清理退役内置技能: ${item.name}`);
		} catch (err) {
			result.retained.push({ name: item.name, reason: 'deleteFailed', dir });
			devLogger.warn('skill', `退役内置技能删除失败: ${item.name}`, err);
		}
	}
	return result;
}

/**
 * 检查退役目录是否与快照完全一致。
 *
 * @returns missing=目录不存在;match=可删;modified=有本地改动
 */
async function inspectRetiredDir(
	dir: string,
	item: RetiredBuiltinSkill,
): Promise<'missing' | 'match' | 'modified'> {
	try {
		// 旧内置目录可能被用户链接到别处。绝不沿技能根目录的链接清理目标。
		if (!(await lstat(path.dirname(dir))).isDirectory()) return 'modified';
		if (!(await lstat(dir)).isDirectory()) return 'modified';
	} catch (err) {
		return (err as { code?: string }).code === 'ENOENT' ? 'missing' : 'modified';
	}
	const allowed = new Set(['SKILL.md', ...Object.keys(item.expectedFiles)]);
	try {
		if (!(await matchesSnapshotTree(dir, allowed))) return 'modified';
		const body = await readFile(path.join(dir, 'SKILL.md'), 'utf-8');
		if (hashNormalizedBody(body) !== item.expectedBodySha256) return 'modified';
		for (const [rel, expected] of Object.entries(item.expectedFiles)) {
			const bytes = await readFile(path.join(dir, rel));
			if (hashFileBytes(bytes) !== expected) return 'modified';
		}
	} catch {
		return 'modified';
	}
	return 'match';
}

/** 只进入快照列出的目录，保留额外空目录、链接及特殊文件。缺少的文件由后续读取校验。 */
async function matchesSnapshotTree(dir: string, allowed: ReadonlySet<string>, prefix = ''): Promise<boolean> {
	const entries = await readdir(path.join(dir, prefix), { withFileTypes: true });
	for (const entry of entries) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (![...allowed].some(file => file.startsWith(rel + '/'))) return false;
			if (!(await matchesSnapshotTree(dir, allowed, rel))) return false;
		} else if (!entry.isFile() || !allowed.has(rel)) {
			return false;
		}
	}
	return true;
}
