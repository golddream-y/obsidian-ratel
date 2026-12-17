/**
 * @file src/skills/store/skill-index.ts
 * @description 技能商店索引 — 类型、解析校验、requestUrl 拉取与磁盘缓存(S-SKILL-STORE §4/§5.1)
 * @module skills/store/skill-index
 * @depends node:fs/promises, node:path
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** 索引地址固定常量 — 不做用户可配(spec §14 开放问题 1)。 */
export const SKILL_INDEX_URL =
	'https://raw.githubusercontent.com/golddream-y/obsidian-ratel/main/docs/skill-index.json';

/** 索引文件体积上限 512 KiB(spec §4)。 */
export const SKILL_INDEX_MAX_BYTES = 512 * 1024;

/** 索引条目数上限 200(spec §4)。 */
export const SKILL_INDEX_MAX_ENTRIES = 200;

/** 内存缓存 TTL:10 分钟(spec §5.1/§14)。 */
export const SKILL_INDEX_MEMORY_TTL_MS = 10 * 60 * 1000;

/** 索引联网超时:30 秒 — 超时按可重试的失败处理,不让右栏永久 loading。 */
export const SKILL_INDEX_TIMEOUT_MS = 30_000;

/** 技能名正则,与 loader 保持一致。 */
export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** 索引条目渠道:官方审核发布 / 第三方推荐(未审核、未签名)。 */
export type SkillChannel = 'official' | 'recommended';

/** 索引条目状态。 */
export type SkillStatus = 'active' | 'deprecated' | 'removed';

/** 索引条目的作者信息(仅展示与溯源)。 */
export interface SkillIndexAuthor {
	name: string;
	url?: string;
}

/** 索引条目 — 一个技能对应一个 npm 包的一版。 */
export interface SkillIndexEntry {
	name: string;
	channel: SkillChannel;
	status: SkillStatus;
	description: string;
	descriptionI18n?: Record<string, string>;
	package: string;
	version: string;
	integrity: string;
	minAppVersion: string;
	author?: SkillIndexAuthor;
	repo?: string;
	license?: string;
	hasScripts: boolean;
	peers?: string[];
	publishedAt?: string;
}

/** 索引根对象。 */
export interface SkillIndex {
	schemaVersion: 1;
	updatedAt: string;
	skills: SkillIndexEntry[];
}

/** 索引不可用的原因分类(界面按分类给文案)。 */
export type SkillIndexRejectCode =
	| 'json'
	| 'schema'
	| 'size'
	| 'entryCount'
	| 'fields'
	| 'name'
	| 'duplicate'
	| 'version'
	| 'integrity'
	| 'channel'
	| 'status'
	| 'package'
	| 'minAppVersion'
	| 'peers';

/** 索引解析结果。 */
export type SkillIndexParseResult =
	| { ok: true; index: SkillIndex }
	| { ok: false; code: SkillIndexRejectCode; detail?: string };

/** 索引加载结果 — source 区分网络、磁盘缓存与完全离线。 */
export interface SkillIndexLoadResult {
	index: SkillIndex | null;
	source: 'network' | 'cache' | 'none';
	/** 索引数据抓取时间(磁盘缓存回落时用于「缓存于 <日期>」)。 */
	fetchedAt?: string;
	/** source 为 none 时的失败原因。 */
	error?: SkillIndexRejectCode | 'network' | 'timeout' | 'cacheCorrupt';
}

/** 最小 HTTP 响应契约 — 与 Obsidian `requestUrl` 的可用字段对齐,便于测试注入。 */
export interface RequestUrlLikeResponse {
	status: number;
	text?: string;
	json?: unknown;
	arrayBuffer?: ArrayBuffer;
}

/** 最小 HTTP 请求契约(ADR-018:所有出站只经 requestUrl)。 */
export type RequestUrlLike = (options: {
	url: string;
	method?: string;
	throw?: boolean;
}) => Promise<RequestUrlLikeResponse>;

const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

/**
 * 是否为精确 semver(拒绝 `^`/`~`/`latest`/`*`)。
 */
export function isExactSemver(value: string): boolean {
	return SEMVER_PATTERN.test(value);
}

/**
 * 比较两个 semver,返回 -1/0/1。
 *
 * 关键路径:只做索引 minAppVersion 与插件版本比较,不参与依赖求解;
 * 预发布版本按 semver 规则低于同核心版本,标识符按数字优先比较。
 */
export function compareSemver(a: string, b: string): number {
	const left = parseSemver(a);
	const right = parseSemver(b);
	if (!left || !right) return Number.NaN;
	for (let i = 0; i < 3; i++) {
		const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
		if (diff !== 0) return diff > 0 ? 1 : -1;
	}
	if (left.pre === right.pre) return 0;
	if (left.pre === '') return 1;
	if (right.pre === '') return -1;
	const leftParts = left.pre.split('.');
	const rightParts = right.pre.split('.');
	const length = Math.max(leftParts.length, rightParts.length);
	for (let i = 0; i < length; i++) {
		const l = leftParts[i];
		const r = rightParts[i];
		if (l === undefined) return -1;
		if (r === undefined) return 1;
		const ln = /^\d+$/.test(l);
		const rn = /^\d+$/.test(r);
		if (ln && rn) {
			const diff = Number(l) - Number(r);
			if (diff !== 0) return diff > 0 ? 1 : -1;
			continue;
		}
		if (ln !== rn) return ln ? -1 : 1;
		if (l !== r) return l > r ? 1 : -1;
	}
	return 0;
}

/** 拆分 semver 为可比较结构;非法返回 null。 */
function parseSemver(value: string): { core: [number, number, number]; pre: string } | null {
	const match = SEMVER_PATTERN.exec(value);
	if (!match) return null;
	return {
		core: [Number(match[1]), Number(match[2]), Number(match[3])],
		pre: match[4] ?? '',
	};
}

/**
 * 解析并校验索引 JSON。
 *
 * 关键路径(spec §4):
 * - 体积与条目数超限整份不可用
 * - schemaVersion 只认 1,未知值不降级猜测
 * - name 唯一且匹配正则;version 精确;integrity 只接受 sha512-
 * - peers 必须同时存在且 channel 相同,否则整份索引判不一致
 *
 * @param raw - 索引文件原文
 * @returns 成功时返回强类型索引,失败时返回原因分类
 */
export function parseSkillIndex(raw: string): SkillIndexParseResult {
	if (Buffer.byteLength(raw, 'utf-8') > SKILL_INDEX_MAX_BYTES) {
		return { ok: false, code: 'size' };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { ok: false, code: 'json' };
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { ok: false, code: 'schema' };
	}
	const root = parsed as Record<string, unknown>;
	if (root.schemaVersion !== 1) return { ok: false, code: 'schema' };
	if (typeof root.updatedAt !== 'string') return { ok: false, code: 'fields', detail: 'updatedAt' };
	if (!Array.isArray(root.skills)) return { ok: false, code: 'fields', detail: 'skills' };
	if (root.skills.length > SKILL_INDEX_MAX_ENTRIES) return { ok: false, code: 'entryCount' };

	const skills: SkillIndexEntry[] = [];
	const names = new Set<string>();
	for (const item of root.skills) {
		const entry = parseEntry(item);
		if (!entry.ok) return entry;
		if (names.has(entry.entry.name)) {
			return { ok: false, code: 'duplicate', detail: entry.entry.name };
		}
		names.add(entry.entry.name);
		skills.push(entry.entry);
	}

	// 关键路径:peers 一致性是整份索引的约束,不是单条目问题 —— 缺失或 channel 不同即整份不可用。
	for (const entry of skills) {
		for (const peer of entry.peers ?? []) {
			const target = skills.find((s) => s.name === peer);
			if (!target || target.channel !== entry.channel) {
				return { ok: false, code: 'peers', detail: `${entry.name} -> ${peer}` };
			}
		}
	}

	return { ok: true, index: { schemaVersion: 1, updatedAt: root.updatedAt, skills } };
}

/** 逐字段校验单个索引条目。 */
function parseEntry(
	item: unknown,
): { ok: true; entry: SkillIndexEntry } | { ok: false; code: SkillIndexRejectCode; detail?: string } {
	if (!item || typeof item !== 'object' || Array.isArray(item)) {
		return { ok: false, code: 'fields', detail: 'entry' };
	}
	const value = item as Record<string, unknown>;
	const name = value.name;
	if (typeof name !== 'string' || !SKILL_NAME_PATTERN.test(name)) {
		return { ok: false, code: 'name' };
	}
	if (value.channel !== 'official' && value.channel !== 'recommended') {
		return { ok: false, code: 'channel', detail: name };
	}
	if (value.status !== 'active' && value.status !== 'deprecated' && value.status !== 'removed') {
		return { ok: false, code: 'status', detail: name };
	}
	if (typeof value.package !== 'string' || !isValidPackageName(value.package)) {
		return { ok: false, code: 'package', detail: name };
	}
	if (typeof value.version !== 'string' || !isExactSemver(value.version)) {
		return { ok: false, code: 'version', detail: name };
	}
	if (typeof value.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/=]+$/.test(value.integrity)) {
		return { ok: false, code: 'integrity', detail: name };
	}
	if (typeof value.minAppVersion !== 'string' || !isExactSemver(value.minAppVersion)) {
		return { ok: false, code: 'minAppVersion', detail: name };
	}
	if (typeof value.description !== 'string' || value.description.trim().length === 0) {
		return { ok: false, code: 'fields', detail: `${name}.description` };
	}
	if (typeof value.hasScripts !== 'boolean') {
		return { ok: false, code: 'fields', detail: `${name}.hasScripts` };
	}
	const peers = value.peers;
	if (peers !== undefined) {
		if (!Array.isArray(peers) || peers.some((p) => typeof p !== 'string' || !SKILL_NAME_PATTERN.test(p))) {
			return { ok: false, code: 'peers', detail: name };
		}
	}
	let author: SkillIndexAuthor | undefined;
	if (value.author !== undefined) {
		if (!value.author || typeof value.author !== 'object') {
			return { ok: false, code: 'fields', detail: `${name}.author` };
		}
		const rawAuthor = value.author as Record<string, unknown>;
		if (typeof rawAuthor.name !== 'string' || rawAuthor.name.length === 0) {
			return { ok: false, code: 'fields', detail: `${name}.author.name` };
		}
		author = { name: rawAuthor.name, url: typeof rawAuthor.url === 'string' ? rawAuthor.url : undefined };
	}
	const i18nResult = parseDescriptionI18n(value.descriptionI18n, name);
	if (!i18nResult.ok) return i18nResult;
	const entry: SkillIndexEntry = {
		name,
		channel: value.channel,
		status: value.status,
		description: value.description,
		descriptionI18n: i18nResult.value,
		package: value.package,
		version: value.version,
		integrity: value.integrity,
		minAppVersion: value.minAppVersion,
		author,
		repo: typeof value.repo === 'string' ? value.repo : undefined,
		license: typeof value.license === 'string' ? value.license : undefined,
		hasScripts: value.hasScripts,
		peers: Array.isArray(peers) ? (peers as string[]) : undefined,
		publishedAt: typeof value.publishedAt === 'string' ? value.publishedAt : undefined,
	};
	return { ok: true, entry };
}

/** descriptionI18n 只接受字符串值;非法返回错误对象。 */
function parseDescriptionI18n(
	value: unknown,
	name: string,
): { ok: true; value?: Record<string, string> } | { ok: false; code: SkillIndexRejectCode; detail?: string } {
	if (value === undefined) return { ok: true };
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return { ok: false, code: 'fields', detail: `${name}.descriptionI18n` };
	}
	const result: Record<string, string> = {};
	for (const [locale, text] of Object.entries(value as Record<string, unknown>)) {
		if (typeof text !== 'string' || text.length === 0) {
			return { ok: false, code: 'fields', detail: `${name}.descriptionI18n.${locale}` };
		}
		result[locale] = text;
	}
	return { ok: true, value: Object.keys(result).length > 0 ? result : undefined };
}

/**
 * 校验 npm 包名(Q6 §3.2):允许 scope,不允许空格与路径字符。
 */
export function isValidPackageName(value: string): boolean {
	return /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(value);
}

/**
 * 判断索引条目的 minAppVersion 是否满足当前插件版本。
 */
export function isMinAppVersionSatisfied(entry: SkillIndexEntry, appVersion: string): boolean {
	if (!isExactSemver(appVersion)) return false;
	return compareSemver(appVersion, entry.minAppVersion) >= 0;
}

/** 磁盘缓存结构 — 只存抓取时间与原文,不存响应头/URL 查询串(spec §6)。 */
interface SkillIndexDiskCache {
	fetchedAt: string;
	raw: string;
}

/**
 * 索引客户端 — 单调加载 + 内存 TTL + 磁盘缓存回落。
 *
 * 设计要点:
 * - 只经注入的 `requestUrl` 出站(ADR-018),无后台轮询
 * - 网络成功且解析通过才写磁盘缓存(原子写),缓存损坏/过期只影响回落
 * - 无缓存时返回 `source: 'none'`,由 UI 呈现离线态,不谎报「商店为空」
 */
export class SkillIndexClient {
	private memory: {
		index: SkillIndex;
		fetchedAt: string;
		loadedAt: number;
		/** 数据来自网络还是磁盘缓存 — 内存命中时如实回传,避免把离线缓存标成联网。 */
		source: 'network' | 'cache';
	} | null = null;
	/** 最近一次联网失败分类 — 无磁盘缓存时回传给界面区分超时。 */
	private networkError: 'network' | 'timeout' = 'network';

	constructor(
		private readonly options: {
			requestUrl: RequestUrlLike;
			cachePath: string;
			now?: () => Date;
			ttlMs?: number;
			timeoutMs?: number;
			url?: string;
		},
	) {}

	/**
	 * 加载索引(默认命内存缓存;force 时强制联网)。
	 *
	 * @param force - 忽略内存缓存(「重试」/手动刷新)
	 */
	async load(force = false): Promise<SkillIndexLoadResult> {
		const now = this.options.now?.() ?? new Date();
		const ttl = this.options.ttlMs ?? SKILL_INDEX_MEMORY_TTL_MS;
		if (!force && this.memory && now.getTime() - this.memory.loadedAt < ttl) {
			return {
				index: this.memory.index,
				source: this.memory.source,
				fetchedAt: this.memory.fetchedAt,
			};
		}

		const network = await this.loadFromNetwork(now);
		if (network) return network;

		const cache = await this.loadFromDisk();
		if (cache) return cache;

		return { index: null, source: 'none', error: this.networkError };
	}

	/** 清空内存缓存(测试与语言切换之外无副作用)。 */
	resetMemory(): void {
		this.memory = null;
	}

	private async loadFromNetwork(now: Date): Promise<SkillIndexLoadResult | null> {
		this.networkError = 'network';
		try {
			const response = await withTimeout(
				this.options.requestUrl({
					url: this.options.url ?? SKILL_INDEX_URL,
					method: 'GET',
					throw: false,
				}),
				this.options.timeoutMs ?? SKILL_INDEX_TIMEOUT_MS,
			);
			if (response.status !== 200 || typeof response.text !== 'string') return null;
			const parsed = parseSkillIndex(response.text);
			if (!parsed.ok) return null;
			const fetchedAt = now.toISOString();
			this.memory = { index: parsed.index, fetchedAt, loadedAt: now.getTime(), source: 'network' };
			await this.writeDiskCache({ fetchedAt, raw: response.text });
			return { index: parsed.index, source: 'network', fetchedAt };
		} catch (err) {
			if (err instanceof SkillIndexTimeoutError) this.networkError = 'timeout';
			return null;
		}
	}

	private async loadFromDisk(): Promise<SkillIndexLoadResult | null> {
		try {
			const raw = await readFile(this.options.cachePath, 'utf-8');
			const cache = JSON.parse(raw) as Partial<SkillIndexDiskCache>;
			if (typeof cache.raw !== 'string' || typeof cache.fetchedAt !== 'string') return null;
			const parsed = parseSkillIndex(cache.raw);
			if (!parsed.ok) return null;
			// 关键路径:缓存回落同样写内存,避免每次渲染都读盘。
			this.memory = {
				index: parsed.index,
				fetchedAt: cache.fetchedAt,
				loadedAt: this.options.now?.().getTime() ?? Date.now(),
				source: 'cache',
			};
			return { index: parsed.index, source: 'cache', fetchedAt: cache.fetchedAt };
		} catch {
			return null;
		}
	}

	/** 原子写磁盘缓存:临时文件 + rename。 */
	private async writeDiskCache(cache: SkillIndexDiskCache): Promise<void> {
		try {
			await mkdir(path.dirname(this.options.cachePath), { recursive: true });
			const tmp = `${this.options.cachePath}.tmp`;
			await writeFile(tmp, JSON.stringify(cache), 'utf-8');
			await rename(tmp, this.options.cachePath);
		} catch {
			// 关键路径:缓存写失败不影响本次索引使用,下次联网重试即可。
		}
	}
}

/** 索引请求超时 — 与网络失败区分,界面可给「重试」而不是永久等待。 */
class SkillIndexTimeoutError extends Error {
	constructor() {
		super('skill index request timeout');
		this.name = 'SkillIndexTimeoutError';
	}
}

/**
 * 超时包装 — 超时后丢弃在途响应,调用方按 timeout 分类回落缓存/离线态。
 *
 * 关键路径:`requestUrl` 在 Obsidian 内没有 AbortSignal,只能竞速后忽略原 Promise。
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new SkillIndexTimeoutError()), timeoutMs);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(err: unknown) => {
				window.clearTimeout(timer);
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}
