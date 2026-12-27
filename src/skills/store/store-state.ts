/**
 * @file src/skills/store/store-state.ts
 * @description 商店托管清单 state.json、treeHash 与 drift 判定(S-SKILL-STORE §6)
 * @module skills/store/store-state
 * @depends node:fs/promises, node:path, node:crypto
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, readlink, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SKILL_NAME_PATTERN } from './skill-index';

/** 清单文件名与目录布局(spec §6)。 */
export const STORE_DIR_NAME = '.store';
export const STORE_STATE_FILE = 'state.json';

/** 商店目录布局 — 全部位于全局技能根下,保证 rename 同盘原子。 */
export interface StorePaths {
	/** `<globalSkillsDir>/.store` */
	storeDir: string;
	/** `<globalSkillsDir>/.store/state.json` */
	statePath: string;
	/** `<globalSkillsDir>/.store/tmp` */
	tmpDir: string;
	/** `<globalSkillsDir>/.store/prev` */
	prevDir: string;
}

/**
 * 由全局技能根推导商店路径。
 */
export function resolveStorePaths(globalSkillsDir: string): StorePaths {
	const storeDir = path.join(globalSkillsDir, STORE_DIR_NAME);
	return {
		storeDir,
		statePath: path.join(storeDir, STORE_STATE_FILE),
		tmpDir: path.join(storeDir, 'tmp'),
		prevDir: path.join(storeDir, 'prev'),
	};
}

/** 上一版元数据(只保留一版)。 */
export interface StorePreviousRecord {
	/** 旧清单可能没有来源和最低宿主版本，不补猜分析权限。 */
	package?: string;
	channel?: string;
	minAppVersion?: string;
	version: string;
	integrity: string;
	treeHash: string;
	files: Record<string, string>;
	savedAt: string;
}

/** 单个商店技能的托管记录。 */
export interface StoreSkillRecord {
	package: string;
	channel: string;
	/** 安装时已验证的索引要求，兼容旧版无此字段的普通技能。 */
	minAppVersion?: string;
	version: string;
	integrity: string;
	installedAt: string;
	updatedAt: string;
	treeHash: string;
	/** 逐文件 sha256,用于定位 drift 到具体文件。 */
	files: Record<string, string>;
	/** files 中 scripts/ 子集,用于脚本信任裁决。 */
	scripts: Record<string, string>;
	previous?: StorePreviousRecord;
	lastCheckedAt?: string;
}

/** 托管清单根对象。 */
export interface StoreState {
	schemaVersion: 1;
	updatedAt: string;
	skills: Record<string, StoreSkillRecord>;
}

/** 读取结果 — corrupt 表示清单损坏,界面需降级为手动技能且不删目录。 */
export interface StoreStateReadResult {
	state: StoreState;
	corrupt: boolean;
}

/** 文件指纹集合。 */
export interface SkillFingerprints {
	files: Record<string, string>;
	scripts: Record<string, string>;
	treeHash: string;
}

/** 生成空的托管清单。 */
export function createEmptyStoreState(now: Date = new Date()): StoreState {
	return { schemaVersion: 1, updatedAt: now.toISOString(), skills: {} };
}

/**
 * 读取托管清单。
 *
 * 关键路径(spec §6):文件不存在视为空清单;JSON 损坏或 schema 不认时
 * 返回 corrupt=true 且空清单,不自动删除任何目录。
 */
export async function readStoreState(statePath: string): Promise<StoreStateReadResult> {
	try {
		const raw = await readFile(statePath, 'utf-8');
		const parsed: unknown = JSON.parse(raw);
		if (!isValidStoreState(parsed)) {
			return { state: createEmptyStoreState(), corrupt: true };
		}
		return { state: parsed, corrupt: false };
	} catch (err) {
		const code = (err as { code?: string }).code;
		if (code === 'ENOENT') return { state: createEmptyStoreState(), corrupt: false };
		return { state: createEmptyStoreState(), corrupt: true };
	}
}

/**
 * 修复损坏清单:原文件改名为 `state.json.corrupt-<时间戳>` 备份,再写空清单。
 *
 * 关键路径:只动 state.json,绝不删除任何技能目录;备份成功后新清单才落盘。
 */
export async function repairCorruptStoreState(
	statePath: string,
	now: Date = new Date(),
	io: { rename?: (from: string, to: string) => Promise<void> } = {},
): Promise<{ backupPath: string | null }> {
	const stamp = now.toISOString().replace(/[:.]/g, '-');
	const backupPath = `${statePath}.corrupt-${stamp}`;
	const renameFile = io.rename ?? rename;
	let backedUp = false;
	try {
		await renameFile(statePath, backupPath);
		backedUp = true;
	} catch (err) {
		if ((err as { code?: string }).code !== 'ENOENT') throw err;
	}
	await writeStoreStateAtomic(statePath, createEmptyStoreState(now));
	return { backupPath: backedUp ? backupPath : null };
}

/** 普通对象(排除 null 与数组)。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 非空字符串。 */
function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

/** 字符串字典(逐文件指纹/脚本指纹)。 */
function isStringRecord(value: unknown): value is Record<string, string> {
	if (!isPlainObject(value)) return false;
	return Object.values(value).every((item) => typeof item === 'string');
}

/** 上一版元数据结构。 */
function isPreviousRecord(value: unknown): value is StorePreviousRecord {
	if (!isPlainObject(value)) return false;
	return (
		(value.package === undefined || isNonEmptyString(value.package)) &&
		(value.channel === undefined || typeof value.channel === 'string') &&
		(value.minAppVersion === undefined || isNonEmptyString(value.minAppVersion)) &&
		isNonEmptyString(value.version) &&
		isNonEmptyString(value.integrity) &&
		isNonEmptyString(value.treeHash) &&
		isNonEmptyString(value.savedAt) &&
		isStringRecord(value.files)
	);
}

/** 单个托管记录结构。 */
function isStoreRecord(value: unknown): value is StoreSkillRecord {
	if (!isPlainObject(value)) return false;
	if (
		!isNonEmptyString(value.package) ||
		typeof value.channel !== 'string' ||
		(value.minAppVersion !== undefined && !isNonEmptyString(value.minAppVersion)) ||
		!isNonEmptyString(value.version) ||
		!isNonEmptyString(value.integrity) ||
		!isNonEmptyString(value.installedAt) ||
		!isNonEmptyString(value.updatedAt) ||
		!isNonEmptyString(value.treeHash) ||
		!isStringRecord(value.files) ||
		!isStringRecord(value.scripts)
	) {
		return false;
	}
	if (value.lastCheckedAt !== undefined && typeof value.lastCheckedAt !== 'string') return false;
	if (value.previous !== undefined && !isPreviousRecord(value.previous)) return false;
	return true;
}

/**
 * 校验清单根结构与每条记录。
 *
 * 关键路径:键必须是合法技能名(安装目录名),否则 `path.join` 会把 `../` 带出技能根;
 * 任一记录字段缺失/类型不符都按清单损坏处理 —— 不猜测修复、不删除任何目录。
 */
function isValidStoreState(value: unknown): value is StoreState {
	if (!isPlainObject(value)) return false;
	if (value.schemaVersion !== 1 || typeof value.updatedAt !== 'string') return false;
	if (!isPlainObject(value.skills)) return false;
	for (const [name, record] of Object.entries(value.skills)) {
		if (!SKILL_NAME_PATTERN.test(name)) return false;
		if (!isStoreRecord(record)) return false;
	}
	return true;
}

/**
 * 原子写托管清单:临时文件 + rename(spec §6)。
 */
export async function writeStoreStateAtomic(statePath: string, state: StoreState): Promise<void> {
	await mkdir(path.dirname(statePath), { recursive: true });
	const tmp = `${statePath}.tmp`;
	await writeFile(tmp, JSON.stringify(state, null, 2), 'utf-8');
	await rename(tmp, statePath);
}

/**
 * 计算单个文件的 sha256 指纹(`sha256:<hex>`)。
 */
export function hashBytes(bytes: Uint8Array): string {
	return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * 计算 treeHash:对「相对路径 + `\0` + 文件指纹」按路径字典序拼接后再取 sha256(spec §6)。
 */
export function computeTreeHash(files: Record<string, string>): string {
	const text = Object.keys(files)
		.sort()
		.map((rel) => `${rel}\0${files[rel] ?? ''}`)
		.join('');
	return `sha256:${createHash('sha256').update(text, 'utf-8').digest('hex')}`;
}

/**
 * 递归采集技能目录的实际文件指纹。
 *
 * 关键路径:目录不计入;符号链接按「链接目标」计入,任何非普通文件都会造成 drift,
 * 不会被静默忽略。文件读取失败向上抛出,由调用方归类为「无法核对」。
 */
export async function collectFingerprints(
	skillDir: string,
	onFile?: (rel: string, bytes: Uint8Array) => void,
): Promise<SkillFingerprints> {
	const files: Record<string, string> = {};
	await walk(skillDir, '', files, onFile);
	return { files, scripts: scriptFingerprints(files), treeHash: computeTreeHash(files) };
}

/** 从同一版的文件摘要派生脚本基线，回滚时不得从磁盘重建信任。 */
export function scriptFingerprints(files: Record<string, string>): Record<string, string> {
	const scripts: Record<string, string> = {};
	for (const [rel, hash] of Object.entries(files)) {
		if (rel.startsWith('scripts/')) scripts[rel] = hash;
	}
	return scripts;
}

/** 深度优先遍历目录,填充相对路径 → 指纹。 */
async function walk(
	root: string, prefix: string, out: Record<string, string>,
	onFile?: (rel: string, bytes: Uint8Array) => void,
): Promise<void> {
	const entries = await readdir(path.join(root, prefix), { withFileTypes: true });
	for (const entry of entries) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			await walk(root, rel, out, onFile);
			continue;
		}
		const abs = path.join(root, rel);
		if (entry.isSymbolicLink()) {
			out[rel] = hashBytes(Buffer.from(`link:${await readlink(abs)}`, 'utf-8'));
			continue;
		}
		if (!entry.isFile()) continue;
		const bytes = await readFile(abs);
		out[rel] = hashBytes(bytes);
		// 关键路径:入口消费的是已计算摘要的同一批字节，避免核对后再次打开不同内容。
		onFile?.(rel, bytes);
	}
}

/**
 * 判断托管记录与磁盘实际内容是否 drift(spec §6)。
 *
 * @returns drift=true 时 changed 列出新增/修改/删除的具体文件
 */
export function detectDrift(
	record: Pick<StoreSkillRecord, 'files' | 'treeHash'>,
	actual: SkillFingerprints,
): { drift: boolean; changed: string[] } {
	if (record.treeHash === actual.treeHash) return { drift: false, changed: [] };
	const changed = new Set<string>();
	for (const [rel, hash] of Object.entries(actual.files)) {
		if (record.files[rel] !== hash) changed.add(rel);
	}
	for (const rel of Object.keys(record.files)) {
		if (!(rel in actual.files)) changed.add(rel);
	}
	return { drift: true, changed: Array.from(changed).sort() };
}

/**
 * 安装/更新后撤销发生变化的脚本信任(spec §9「脚本信任」)。
 *
 * 关键路径:仅两版都有相同原始指纹时保留授权。其他技能的条目不受影响。
 */
export function revokeChangedScriptTrust(
	trusted: string[],
	skillName: string,
	previousScripts: Record<string, string>,
	nextScripts: Record<string, string>,
): string[] {
	const prefix = `${skillName}/`;
	return trusted.filter((scriptId) => {
		if (!scriptId.startsWith(prefix)) return true;
		// 修复:运行工具的授权路径相对 scripts/，商店指纹相对技能根目录。
		const rel = scriptId.slice(prefix.length).split(path.sep).join('/');
		const key = `scripts/${rel}`;
		// 两版均无对应运行路径时才识别旧的包内路径，避免把嵌套 scripts/ 认成顶层。
		const file = rel.startsWith('scripts/') && !(key in previousScripts) && !(key in nextScripts)
			? rel : key;
		return previousScripts[file] !== undefined && nextScripts[file] === previousScripts[file];
	});
}

/**
 * 判断目录是否存在(不抛错)。
 */
export async function pathExists(target: string): Promise<boolean> {
	try {
		await stat(target);
		return true;
	} catch {
		return false;
	}
}
