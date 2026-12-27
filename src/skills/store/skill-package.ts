/**
 * @file src/skills/store/skill-package.ts
 * @description 技能包解包与白名单校验 — tar/gzip 纯逻辑,运行时与 CI 共用(S-SKILL-STORE §3/§9)
 * @module skills/store/skill-package
 * @depends node:zlib, gray-matter, skills/store/skill-index
 */

import { gunzipSync } from 'node:zlib';
import { parseSkillFrontmatter } from '../skill-frontmatter';
import {
	KNOWLEDGE_MANIFEST_BYTES, KNOWLEDGE_QUESTIONS_PATH, KNOWLEDGE_SKILL_NAME,
	isKnowledgePackage, knowledgeQuestions, parseSkillAnalysis,
} from '../analysis-manifest';
import {
	SKILL_NAME_PATTERN,
	isExactSemver,
	compareSemver,
	type SkillIndexEntry,
} from './skill-index';

/** tarball 下载体积上限 5 MiB(spec §3.4)。 */
export const MAX_TARBALL_BYTES = 5 * 1024 * 1024;
/** 解包后总字节上限 10 MiB。 */
export const MAX_UNPACKED_BYTES = 10 * 1024 * 1024;
/** 单文件上限 2 MiB。 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** SKILL.md 上限 64 KiB(正文会进 system prompt)。 */
export const MAX_SKILL_MD_BYTES = 64 * 1024;
/** references/ 单文件上限 512 KiB。 */
export const MAX_REFERENCE_BYTES = 512 * 1024;
/** 文件数上限(不含目录)。 */
export const MAX_FILE_COUNT = 200;

/** 包内容不合规时的失败分类。 */
export type SkillPackageErrorCode =
	| 'gzip'
	| 'tar'
	| 'entryType'
	| 'path'
	| 'whitelist'
	| 'size'
	| 'count'
	| 'duplicate'
	| 'missingSkillMd'
	| 'frontmatter'
	| 'hasScripts'
	| 'packageJson'
	| 'installScript';

/**
 * 包校验错误 — code 供 UI 归类文案,detail 只用于开发者日志与测试断言。
 */
export class SkillPackageError extends Error {
	constructor(
		readonly code: SkillPackageErrorCode,
		readonly detail?: string,
	) {
		super(`${code}${detail ? `: ${detail}` : ''}`);
		this.name = 'SkillPackageError';
	}
}

/** 解包结果 — 键为技能根内 POSIX 相对路径。 */
export interface ExtractedSkillPackage {
	/** 文件内容(不含目录项);package.json 保留在内存中供校验,落盘时由调用方剔除。 */
	files: Map<string, Uint8Array>;
}

const TAR_BLOCK = 512;
const PACKAGE_PREFIX = 'package/';

/** tar 头里禁止的条目类型:链接、设备、FIFO(spec §5.1 第 6 步)。 */
const FORBIDDEN_TYPES = new Set(['1', '2', '3', '4', '6']);

/**
 * 解包 npm tarball 到内存,逐条执行路径、类型与体积校验。
 *
 * 关键路径:
 * - gunzip 解压上限 10 MiB,超限中止
 * - 只接受普通文件与目录;链接/设备/FIFO 整包拒绝
 * - 每条路径必须在 `package/` 下、无穿越、命中 §3.3 白名单
 * - 声明大小与实际解压字节不一致(tar 头撒谎)中止
 *
 * @param tarball - npm registry 返回的 `.tgz` 字节
 * @throws SkillPackageError 任一校验失败
 */
export function extractSkillPackage(tarball: Uint8Array): ExtractedSkillPackage {
	if (tarball.byteLength > MAX_TARBALL_BYTES) {
		throw new SkillPackageError('size', 'tarball');
	}
	let unpacked: Buffer;
	try {
		unpacked = gunzipSync(Buffer.from(tarball), { maxOutputLength: MAX_UNPACKED_BYTES });
	} catch (err) {
		const code = (err as { code?: string }).code;
		throw new SkillPackageError(code === 'ERR_BUFFER_TOO_LARGE' ? 'size' : 'gzip');
	}
	if (unpacked.byteLength > MAX_UNPACKED_BYTES) {
		throw new SkillPackageError('size', 'unpacked');
	}
	return readTar(unpacked);
}

/** 逐块读取 tar,收集普通文件。 */
function readTar(buffer: Buffer): ExtractedSkillPackage {
	const files = new Map<string, Uint8Array>();
	const seen = new Set<string>();
	let offset = 0;
	let pax: Record<string, string> | null = null;
	let longName: string | null = null;
	let totalBytes = 0;

	while (offset + TAR_BLOCK <= buffer.byteLength) {
		const header = buffer.subarray(offset, offset + TAR_BLOCK);
		if (isZeroBlock(header)) break;
		verifyChecksum(header);

		const type = String.fromCharCode(header[156] ?? 0x30);
		const headerSize = readSize(header);
		const dataStart = offset + TAR_BLOCK;
		// 关键路径:PAX 的 size 覆盖头字段,但两者都必须在解压上限内。
		const effectiveSize = pax?.size !== undefined ? Number(pax.size) : headerSize;
		if (!Number.isSafeInteger(effectiveSize) || effectiveSize < 0) {
			throw new SkillPackageError('tar', 'size');
		}
		const dataEnd = dataStart + effectiveSize;
		if (dataEnd > buffer.byteLength) {
			throw new SkillPackageError('tar', 'truncated');
		}
		if (effectiveSize > MAX_UNPACKED_BYTES) {
			throw new SkillPackageError('size', 'entry');
		}
		const data = buffer.subarray(dataStart, dataEnd);

		if (type === 'x' || type === 'g') {
			const attributes = parsePax(data);
			if (type === 'x') pax = attributes;
			offset = dataStart + align(effectiveSize);
			continue;
		}
		if (type === 'L') {
			longName = readCString(data, 0, data.byteLength).replace(/\0+$/, '');
			offset = dataStart + align(effectiveSize);
			continue;
		}

		const rawPath = pax?.path ?? longName ?? joinHeaderPath(header);
		pax = null;
		longName = null;

		if (FORBIDDEN_TYPES.has(type)) {
			throw new SkillPackageError('entryType', type);
		}
		const rel = normalizeEntryPath(rawPath, type === '5');
		if (type === '5') {
			// 目录项只用于容纳文件,不落盘;重复目录不算冲突。
			offset = dataStart + align(effectiveSize);
			continue;
		}
		if (type !== '0' && type !== '') {
			throw new SkillPackageError('entryType', type);
		}
		if (rel.length === 0) {
			throw new SkillPackageError('path', rawPath);
		}
		const key = rel.toLowerCase();
		if (seen.has(key)) {
			throw new SkillPackageError('duplicate', rel);
		}
		seen.add(key);
		if (!isAllowedSkillPath(rel)) {
			throw new SkillPackageError('whitelist', rel);
		}
		if (files.size >= MAX_FILE_COUNT) {
			throw new SkillPackageError('count');
		}
		checkFileSize(rel, effectiveSize);
		totalBytes += effectiveSize;
		if (totalBytes > MAX_UNPACKED_BYTES) {
			throw new SkillPackageError('size', 'total');
		}
		files.set(rel, data);
		offset = dataStart + align(effectiveSize);
	}

	return { files };
}

/** 512 字节对齐。 */
function align(size: number): number {
	return Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
}

/** 判断是否为 tar 结束的空块。 */
function isZeroBlock(block: Uint8Array): boolean {
	for (const byte of block) {
		if (byte !== 0) return false;
	}
	return true;
}

/** 校验 tar 头 checksum,防止损坏/伪造头被当成有效条目。 */
function verifyChecksum(header: Uint8Array): void {
	const stored = Number.parseInt(readCString(header, 148, 156).trim(), 8);
	if (!Number.isFinite(stored)) throw new SkillPackageError('tar', 'checksum');
	let sum = 0;
	for (let i = 0; i < TAR_BLOCK; i++) {
		sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
	}
	if (sum !== stored) throw new SkillPackageError('tar', 'checksum');
}

/** 读取八进制 size 字段(base-256 不支持,直接判 tar 非法)。 */
function readSize(header: Uint8Array): number {
	const first = header[124] ?? 0;
	if ((first & 0x80) !== 0) throw new SkillPackageError('tar', 'base256');
	const raw = readCString(header, 124, 136).trim();
	if (raw.length === 0) return 0;
	if (!/^[0-7]+$/.test(raw)) throw new SkillPackageError('tar', 'size');
	return Number.parseInt(raw, 8);
}

/** 拼接 tar 的 prefix + name(ustar)。 */
function joinHeaderPath(header: Uint8Array): string {
	const name = readCString(header, 0, 100);
	const prefix = readCString(header, 345, 500);
	return prefix.length > 0 ? `${prefix}/${name}` : name;
}

/** 读取以 NUL 结尾的定长字符串。 */
function readCString(buffer: Uint8Array, start: number, end: number): string {
	const slice = buffer.subarray(start, Math.min(end, buffer.byteLength));
	const nul = slice.indexOf(0);
	return Buffer.from(nul === -1 ? slice : slice.subarray(0, nul)).toString('utf-8');
}

/** 解析 PAX 扩展头(`<len> <key>=<value>\n`)。 */
function parsePax(data: Uint8Array): Record<string, string> {
	const result: Record<string, string> = {};
	const text = Buffer.from(data).toString('utf-8');
	let offset = 0;
	while (offset < text.length) {
		const space = text.indexOf(' ', offset);
		if (space === -1) break;
		const length = Number.parseInt(text.slice(offset, space), 10);
		if (!Number.isFinite(length) || length <= 0) break;
		const record = text.slice(space + 1, offset + length - 1);
		const eq = record.indexOf('=');
		if (eq !== -1) result[record.slice(0, eq)] = record.slice(eq + 1);
		offset += length;
	}
	return result;
}

/**
 * 归一化并校验条目路径,返回技能根内相对路径(目录根返回 `''`)。
 *
 * 关键路径(spec §9):拒绝绝对路径、`..`、反斜杠、NUL、点文件/点目录、
 * `node_modules`、Windows 保留名;必须位于 `package/` 前缀下。
 */
export function normalizeEntryPath(rawPath: string, isDirectory: boolean): string {
	if (rawPath.length === 0) throw new SkillPackageError('path', 'empty');
	if (rawPath.includes('\0') || rawPath.includes('\\')) {
		throw new SkillPackageError('path', rawPath);
	}
	if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
		throw new SkillPackageError('path', rawPath);
	}
	if (!isDirectory && rawPath.endsWith('/')) {
		throw new SkillPackageError('path', rawPath);
	}
	const trimmed = rawPath.replace(/\/+$/, '');
	if (trimmed.length === 0) throw new SkillPackageError('path', rawPath);
	const segments = trimmed.split('/');
	if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
		throw new SkillPackageError('path', rawPath);
	}
	if (trimmed !== 'package' && !trimmed.startsWith(PACKAGE_PREFIX)) {
		throw new SkillPackageError('path', rawPath);
	}
	const rel = trimmed === 'package' ? '' : trimmed.slice(PACKAGE_PREFIX.length);
	for (const segment of rel.split('/')) {
		if (segment.length === 0) continue;
		// 关键路径:点文件/点目录(含 .ratel、.git)一律拒绝。
		if (segment.startsWith('.')) throw new SkillPackageError('path', rawPath);
		if (segment.toLowerCase() === 'node_modules') throw new SkillPackageError('path', rawPath);
		if (isWindowsReservedName(segment)) throw new SkillPackageError('path', rawPath);
	}
	if (isDirectory) return rel;
	if (rel.length === 0) throw new SkillPackageError('path', rawPath);
	return rel;
}

/** Windows 保留名(含带扩展名形式)。 */
function isWindowsReservedName(segment: string): boolean {
	return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(segment);
}

const ALLOWED_ROOT_FILES = new Set(['SKILL.md', 'README.md', 'LICENSE', 'LICENSE.md', 'package.json']);
const REFERENCE_EXTENSIONS = new Set(['.md', '.txt']);
const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.svg', '.webp']);

/**
 * 判断技能根内相对路径是否命中 §3.3 白名单。
 *
 * 关键路径:根目录之外不允许再出现 SKILL.md(包内唯一,避免加载歧义)。
 */
export function isAllowedSkillPath(rel: string): boolean {
	if (ALLOWED_ROOT_FILES.has(rel)) return true;
	// 关键路径:只拒绝同名 SKILL.md(任意目录),不误伤 `my-skill.md` 这类正常参考资料。
	const baseName = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
	if (baseName === 'skill.md') return false;
	if (rel.startsWith('references/')) return hasExtension(rel.slice('references/'.length), REFERENCE_EXTENSIONS);
	if (rel.startsWith('scripts/')) return hasExtension(rel.slice('scripts/'.length), SCRIPT_EXTENSIONS);
	if (rel.startsWith('assets/')) return hasExtension(rel.slice('assets/'.length), ASSET_EXTENSIONS);
	return false;
}

/** 子路径必须非空且扩展名在集合内。 */
function hasExtension(rel: string, extensions: Set<string>): boolean {
	if (rel.length === 0) return false;
	const dot = rel.lastIndexOf('.');
	if (dot === -1) return false;
	return extensions.has(rel.slice(dot).toLowerCase());
}

/** 单文件体积上限(spec §3.4)。 */
function checkFileSize(rel: string, size: number): void {
	if (rel === 'SKILL.md') {
		if (size > MAX_SKILL_MD_BYTES) throw new SkillPackageError('size', rel);
		return;
	}
	if (rel.startsWith('references/')) {
		if (size > MAX_REFERENCE_BYTES) throw new SkillPackageError('size', rel);
		return;
	}
	if (size > MAX_FILE_BYTES) throw new SkillPackageError('size', rel);
}

/**
 * 校验解包内容与索引条目一致(spec §5.1 第 7 步)。
 *
 * @param extracted - extractSkillPackage 的结果
 * @param entry - 索引条目(版本、技能名、hasScripts 的唯一权威)
 * @throws SkillPackageError 任一项不一致
 */
export function validateSkillPackage(extracted: ExtractedSkillPackage, entry: SkillIndexEntry): void {
	const skillRaw = extracted.files.get('SKILL.md');
	if (!skillRaw) throw new SkillPackageError('missingSkillMd');

	// 关键路径:frontmatter 可解析、name 与索引一致、description 非空。
	let data: Record<string, unknown>;
	try {
		const parsed = parseSkillFrontmatter(Buffer.from(skillRaw).toString('utf-8'));
		data = parsed.data;
	} catch {
		throw new SkillPackageError('frontmatter', 'parse');
	}
	const skillName = typeof data.name === 'string' ? data.name : '';
	if (!SKILL_NAME_PATTERN.test(skillName) || skillName !== entry.name) {
		throw new SkillPackageError('frontmatter', 'name');
	}
	if (typeof data.description !== 'string' || data.description.trim().length === 0) {
		throw new SkillPackageError('frontmatter', 'description');
	}

	const hasScripts = Array.from(extracted.files.keys()).some((rel) => rel.startsWith('scripts/'));
	if (hasScripts !== entry.hasScripts) {
		throw new SkillPackageError('hasScripts', `${hasScripts}`);
	}

	const pkgRaw = extracted.files.get('package.json');
	if (!pkgRaw) throw new SkillPackageError('packageJson', 'missing');
	validatePackageJson(pkgRaw, entry);
	if (isKnowledgePackage(entry)) {
		if (skillRaw.byteLength > KNOWLEDGE_MANIFEST_BYTES) throw new SkillPackageError('size', 'SKILL.md');
		if (skillName !== KNOWLEDGE_SKILL_NAME || !parseSkillAnalysis(data.analysis)) {
			throw new SkillPackageError('frontmatter', 'analysis');
		}
		if (hasScripts) throw new SkillPackageError('hasScripts', 'analysis');
		if (entry.peers?.length) throw new SkillPackageError('packageJson', 'peers');
		if (!knowledgeQuestions(extracted.files.get(KNOWLEDGE_QUESTIONS_PATH))) {
			throw new SkillPackageError('frontmatter', KNOWLEDGE_QUESTIONS_PATH);
		}
	}
}

/** 校验 package.json 分发字段与禁止项(spec §3.2)。 */
function validatePackageJson(raw: Uint8Array, entry: SkillIndexEntry): void {
	let pkg: Record<string, unknown>;
	try {
		pkg = JSON.parse(Buffer.from(raw).toString('utf-8')) as Record<string, unknown>;
	} catch {
		throw new SkillPackageError('packageJson', 'json');
	}
	if (typeof pkg.name !== 'string' || pkg.name.length === 0) {
		throw new SkillPackageError('packageJson', 'name');
	}
	if (isKnowledgePackage(entry) && pkg.name !== entry.package) {
		throw new SkillPackageError('packageJson', 'name');
	}
	if (pkg.version !== entry.version) throw new SkillPackageError('packageJson', 'version');
	if (typeof pkg.description !== 'string' || pkg.description.trim().length === 0) {
		throw new SkillPackageError('packageJson', 'description');
	}
	if (typeof pkg.license !== 'string' || pkg.license.trim().length === 0) {
		throw new SkillPackageError('packageJson', 'license');
	}
	if (!isRepositoryField(pkg.repository)) {
		throw new SkillPackageError('packageJson', 'repository');
	}
	if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
		throw new SkillPackageError('packageJson', 'files');
	}
	const ratel = pkg.ratel;
	if (!ratel || typeof ratel !== 'object' || Array.isArray(ratel)) {
		throw new SkillPackageError('packageJson', 'ratel');
	}
	const ratelData = ratel as Record<string, unknown>;
	if (ratelData.skill !== entry.name) throw new SkillPackageError('packageJson', 'ratel.skill');
	if (typeof ratelData.minAppVersion !== 'string' || !isExactSemver(ratelData.minAppVersion)) {
		throw new SkillPackageError('packageJson', 'ratel.minAppVersion');
	}
	// 关键路径:索引值更严格者优先,包不能要求比索引更低的插件版本。
	if (compareSemver(ratelData.minAppVersion, entry.minAppVersion) > 0) {
		throw new SkillPackageError('packageJson', 'ratel.minAppVersion.tooHigh');
	}

	for (const field of ['optionalDependencies', 'peerDependencies', 'bundleDependencies'] as const) {
		if (pkg[field] !== undefined) throw new SkillPackageError('installScript', field);
	}
	for (const field of ['dependencies', 'devDependencies'] as const) {
		const value = pkg[field];
		if (value !== undefined) {
			if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 0) {
				throw new SkillPackageError('installScript', field);
			}
		}
	}
	if (pkg.bin !== undefined || pkg.os !== undefined || pkg.cpu !== undefined) {
		throw new SkillPackageError('installScript', 'bin/os/cpu');
	}
	const engines = pkg.engines;
	if (engines && typeof engines === 'object' && !Array.isArray(engines) && 'npm' in engines) {
		throw new SkillPackageError('installScript', 'engines.npm');
	}
	const scripts = pkg.scripts;
	if (scripts !== undefined) {
		if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
			throw new SkillPackageError('packageJson', 'scripts');
		}
		if (isKnowledgePackage(entry) && Object.keys(scripts).length) {
			throw new SkillPackageError('installScript', 'scripts');
		}
		const lifecycle = ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack'];
		for (const key of lifecycle) {
			if (key in (scripts as Record<string, unknown>)) {
				throw new SkillPackageError('installScript', key);
			}
		}
	}
}

/** repository 允许字符串或 `{ url }` 对象。 */
function isRepositoryField(value: unknown): boolean {
	if (typeof value === 'string') return value.trim().length > 0;
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const url = (value as Record<string, unknown>).url;
	return typeof url === 'string' && url.trim().length > 0;
}

/**
 * 解包 + 内容校验的组合入口 — 运行时与 CI 共用,避免两套实现。
 */
export function extractAndValidateSkillPackage(
	tarball: Uint8Array,
	entry: SkillIndexEntry,
): ExtractedSkillPackage {
	const extracted = extractSkillPackage(tarball);
	validateSkillPackage(extracted, entry);
	return extracted;
}
