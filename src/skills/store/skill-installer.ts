/**
 * @file src/skills/store/skill-installer.ts
 * @description 商店安装流水线 — 版本固定、sha512 校验、原子安装/更新/回滚/卸载(S-SKILL-STORE §5/§8)
 * @module skills/store/skill-installer
 * @depends node:fs/promises, node:path, node:crypto, skills/store/*
 */

import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
	SKILL_NAME_PATTERN,
	compareSemver,
	isMinAppVersionSatisfied,
	type RequestUrlLike,
	type RequestUrlLikeResponse,
	type SkillIndexEntry,
} from './skill-index';
import {
	MAX_TARBALL_BYTES,
	SkillPackageError,
	extractAndValidateSkillPackage,
	type ExtractedSkillPackage,
} from './skill-package';
import {
	collectFingerprints,
	computeTreeHash,
	detectDrift,
	pathExists,
	readStoreState,
	repairCorruptStoreState,
	resolveStorePaths,
	revokeChangedScriptTrust,
	scriptFingerprints,
	writeStoreStateAtomic,
	type SkillFingerprints,
	type StorePreviousRecord,
	type StoreSkillRecord,
	type StoreState,
	type StoreStateReadResult,
} from './store-state';
import { withTimeout } from './with-timeout';

/** npm registry 元数据主机 — 下载域名只信这一个(spec §4)。 */
const REGISTRY_HOST = 'registry.npmjs.org';
/** tarball 下载超时 30 秒(spec §5.1 第 4 步)。 */
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** 安装流水线失败分类(界面按分类给文案)。 */
export type StoreErrorCode =
	| 'notActive'
	| 'appVersionTooLow'
	| 'manualOccupied'
	| 'manifestCorrupt'
	| 'registryQuery'
	| 'registryVersionMissing'
	| 'integrityMismatch'
	| 'tarballHost'
	| 'network'
	| 'downloadTooLarge'
	| 'hashMismatch'
	| 'packageInvalid'
	| 'installFailed'
	| 'stateWriteFailed'
	| 'notInstalled'
	| 'noPrevious';

/** 安装/更新失败错误。 */
export class SkillStoreError extends Error {
	constructor(
		readonly code: StoreErrorCode,
		readonly detail?: string,
	) {
		super(`${code}${detail ? `: ${detail}` : ''}`);
		this.name = 'SkillStoreError';
	}
}

/** 安装结果。 */
export interface InstallResult {
	kind: 'installed' | 'updated';
	version: string;
	/** 更新后需要重新授权的脚本(`name/scriptPath`)。 */
	revokedScripts: string[];
	/** 撤销后的完整 trustedScripts,由调用方写回 settings。 */
	trustedScripts: string[];
}

/** 已安装视图 — 供 Modal 渲染。 */
export interface InstalledStoreView {
	name: string;
	record: StoreSkillRecord;
	/** 目录是否仍在磁盘上。 */
	dirExists: boolean;
	/** 与托管清单不一致(用户手改)。 */
	drift: boolean;
	changed: string[];
	dir: string;
	/** `previous` 元数据与 `.store/prev/<name>` 同时存在时才允许回滚。 */
	canRollback: boolean;
	/** 与索引比较的更新状态;索引不可用或无条目时为 undefined。 */
	update: 'update' | 'latest' | 'removed' | 'deprecated' | 'appVersionTooLow' | 'localNewer' | undefined;
	entry?: SkillIndexEntry;
}

/** 索引条目相对当前安装的更新状态。 */
export function computeUpdateStatus(
	record: Pick<StoreSkillRecord, 'version'> | undefined,
	entry: SkillIndexEntry,
	appVersion: string,
): InstalledStoreView['update'] {
	if (entry.status === 'removed') return 'removed';
	if (!isMinAppVersionSatisfied(entry, appVersion)) return 'appVersionTooLow';
	if (entry.status === 'deprecated') return 'deprecated';
	if (!record) return 'update';
	const diff = compareSemver(entry.version, record.version);
	if (diff > 0) return 'update';
	if (diff < 0) return 'localNewer';
	return 'latest';
}

/** 安装器依赖 — 路径与 HTTP 均注入,便于单测。 */
export interface SkillInstallerOptions {
	/** `~/.ratel/skills` */
	globalSkillsDir: string;
	/** 当前插件版本(manifest.version) */
	appVersion: string;
	/** Obsidian requestUrl 注入 */
	requestUrl: RequestUrlLike;
	/** 测试注入:rename 实现(默认 node:fs/promises)。失败矩阵用它按操作顺序注入异常。 */
	rename?: (from: string, to: string) => Promise<void>;
	/** 测试注入:清单写入(默认 writeStoreStateAtomic)。 */
	writeState?: (statePath: string, state: StoreState) => Promise<void>;
	now?: () => Date;
	id?: () => string;
}

/** 回滚结果 — 与安装共用脚本信任撤销口径。 */
export interface RollbackResult {
	version: string;
	revokedScripts: string[];
	trustedScripts: string[];
}

/** 离线读取结果，失败时不暴露未经验证的文件。 */
type ManagedFile =
	| { ok: true; record: StoreSkillRecord; bytes: Uint8Array }
	| { ok: false; reason: 'missing' | 'invalid' | 'shadowed' | 'modified' };

/** 更新和回滚共用同一个备份格式，保留该版安装时的来源和摘要。 */
function backupRecord(record: StoreSkillRecord, savedAt: string): StorePreviousRecord {
	const { package: packageName, channel, minAppVersion, version, integrity, treeHash, files } = record;
	return { package: packageName, channel, minAppVersion, version, integrity, treeHash, files, savedAt };
}

/**
 * 商店安装器 — 只负责文件与清单事务,不碰 settings、不调 reloadSkills。
 *
 * 关键路径(spec §5):
 * - 索引是版本与 integrity 的唯一权威,registry 只用于取下载地址并交叉校验
 * - 下载 → sha512 → 解包 → 内容校验 → 临时目录 → 原子 rename → 清单
 * - 任一失败按失败矩阵回收,绝不留下半成品
 */
export class SkillInstaller {
	private readonly paths;

	/**
	 * 事务队列 — 所有会读写 state.json 的操作串行执行。
	 *
	 * 关键路径:界面忙碌态只覆盖单个 Modal 实例,关闭后重开或两个入口并发时仍可能
	 * 同时读旧清单再各自覆盖写(后写者丢掉先写者的记录)。这里用 promise 链兜底,
	 * 保证「读清单 → 改目录 → 写清单」整体串行。
	 */
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly options: SkillInstallerOptions) {
		this.paths = resolveStorePaths(options.globalSkillsDir);
	}

	/** 串行执行事务。 */
	private runExclusive<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task, task);
		this.queue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	/** rename(测试可注入失败点)。 */
	private renameFile(from: string, to: string): Promise<void> {
		return (this.options.rename ?? rename)(from, to);
	}

	/** 写托管清单(测试可注入失败点)。 */
	private writeStateFile(state: StoreState): Promise<void> {
		return (this.options.writeState ?? writeStoreStateAtomic)(this.paths.statePath, state);
	}

	/**
	 * 修复损坏清单 — 备份原文件后写空清单,不删除任何技能目录。
	 */
	async repairState(): Promise<{ repaired: boolean; backupPath: string | null }> {
		return this.runExclusive(async () => {
			const { corrupt } = await readStoreState(this.paths.statePath);
			if (!corrupt) return { repaired: false, backupPath: null };
			const { backupPath } = await repairCorruptStoreState(this.paths.statePath, this.now());
			return { repaired: true, backupPath };
		});
	}

	/** 读取托管清单(损坏时 corrupt=true,不删任何目录)。 */
	async getState(): Promise<StoreStateReadResult> {
		return readStoreState(this.paths.statePath);
	}

	/**
	 * 在安装事务队列中核对生效目录和整包摘要，仅交出本次已核对的普通文件。
	 * @param name - 目标技能名
	 * @param dir - 注册表选中的目录，缺失时区分尚未安装与损坏的安装
	 * @param relativePath - 仅与扫描所得路径匹配，不拼接为磁盘路径
	 */
	async readVerifiedFile(name: string, dir: string | undefined, relativePath: string): Promise<ManagedFile> {
		return this.runExclusive<ManagedFile>(async () => {
			if (!SKILL_NAME_PATTERN.test(name)) return { ok: false, reason: 'invalid' };
			const { state, corrupt } = await this.getState();
			if (corrupt) return { ok: false, reason: 'invalid' };
			const expected = path.resolve(this.options.globalSkillsDir, name);
			if (dir && path.resolve(dir) !== expected) return { ok: false, reason: 'shadowed' };
			const record = state.skills[name];
			if (!record) return { ok: false, reason: await pathExists(expected) ? 'invalid' : 'missing' };
			if (!dir) return { ok: false, reason: 'modified' };
			if (!record.files[relativePath] || record.treeHash !== computeTreeHash(record.files)) {
				return { ok: false, reason: 'invalid' };
			}
			if (!(await lstat(expected)).isDirectory()) return { ok: false, reason: 'modified' };
			let bytes: Uint8Array | undefined;
			const actual = await collectFingerprints(expected, (rel, content) => {
				if (rel === relativePath) bytes = content;
			});
			if (!bytes || detectDrift(record, actual).drift) return { ok: false, reason: 'modified' };
			return { ok: true, record, bytes };
		});
	}

	/**
	 * 安装或更新索引条目。
	 *
	 * @param entry - 索引条目(版本、integrity 的权威)
	 * @param trustedScripts - 当前 settings.trustedScripts 快照
	 */
	async install(entry: SkillIndexEntry, trustedScripts: string[]): Promise<InstallResult> {
		return this.runExclusive(() => this.installUnlocked(entry, trustedScripts));
	}

	/** 安装事务主体(已持有串行锁)。 */
	private async installUnlocked(entry: SkillIndexEntry, trustedScripts: string[]): Promise<InstallResult> {
		this.assertEntryUsable(entry);
		const targetDir = path.join(this.options.globalSkillsDir, entry.name);
		const { state, corrupt } = await readStoreState(this.paths.statePath);
		if (corrupt) throw new SkillStoreError('manifestCorrupt');
		// 关键路径:先用安装前记录作为脚本信任基线,再决定是否按全新安装清条目。
		const priorRecord = state.skills[entry.name];
		let record = priorRecord;
		const dirExists = await pathExists(targetDir);

		// 关键路径:目录存在但清单无条目 = 用户手动安装的同名全局技能,拒绝覆盖。
		if (dirExists && !record) {
			throw new SkillStoreError('manualOccupied', entry.name);
		}
		// 关键路径:清单有条目但目录不存在 = 外部删除,按全新安装处理。
		if (!dirExists && record) {
			delete state.skills[entry.name];
			record = undefined;
		}

		const tarballBytes = await this.downloadVerifiedTarball(entry);
		let extracted: ExtractedSkillPackage;
		try {
			extracted = extractAndValidateSkillPackage(tarballBytes, entry);
		} catch (err) {
			if (err instanceof SkillPackageError) {
				throw new SkillStoreError('packageInvalid', err.code);
			}
			throw err;
		}

		const now = this.now();
		const tmpRoot = path.join(this.paths.tmpDir, this.newId());
		const tmpSkillDir = path.join(tmpRoot, entry.name);
		try {
			await this.writeExtracted(tmpSkillDir, extracted);
			const fingerprints = await collectFingerprints(tmpSkillDir);
			const nextRecord = this.buildRecord(entry, record, fingerprints, now);
			await this.commitInstall(entry.name, targetDir, tmpSkillDir, state, nextRecord);
			const trust = this.resolveScriptTrust(
				trustedScripts,
				entry.name,
				priorRecord?.scripts,
				nextRecord.scripts,
			);
			return {
				kind: record ? 'updated' : 'installed',
				version: entry.version,
				revokedScripts: trust.revokedScripts,
				trustedScripts: trust.trustedScripts,
			};
		} finally {
			await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/**
	 * 回滚到上一版(交换目录与元数据,只保留一版)。
	 */
	async rollback(name: string, trustedScripts: string[]): Promise<RollbackResult> {
		return this.runExclusive(() => this.rollbackUnlocked(name, trustedScripts));
	}

	/** 回滚事务主体(已持有串行锁)。 */
	private async rollbackUnlocked(name: string, trustedScripts: string[]): Promise<RollbackResult> {
		const { state } = await readStoreState(this.paths.statePath);
		const record = state.skills[name];
		if (!record) throw new SkillStoreError('notInstalled', name);
		if (!record.previous) throw new SkillStoreError('noPrevious', name);
		const targetDir = path.join(this.options.globalSkillsDir, name);
		const prevDir = path.join(this.paths.prevDir, name);
		if (!(await pathExists(targetDir)) || !(await pathExists(prevDir))) {
			throw new SkillStoreError('noPrevious', name);
		}

		const swapDir = path.join(this.paths.tmpDir, `${this.newId()}-rollback`);
		await mkdir(this.paths.tmpDir, { recursive: true });
		await this.renameFile(targetDir, swapDir);
		try {
			await this.renameFile(prevDir, targetDir);
		} catch (err) {
			await this.renameFile(swapDir, targetDir).catch(() => undefined);
			throw new SkillStoreError('installFailed', String(err));
		}
		try {
			await this.renameFile(swapDir, prevDir);
		} catch (err) {
			// 修复:第三次改名失败时，目标目录是用户可能改过的备份，必须先移回原位。
			await this.renameFile(targetDir, prevDir).catch(() => undefined);
			await this.renameFile(swapDir, targetDir).catch(() => undefined);
			throw new SkillStoreError('installFailed', String(err));
		}

		const now = this.now().toISOString();
		let restoredPrints: SkillFingerprints;
		try {
			// 关键路径:磁盘脚本只用于撤销授权，绝不把本地修改当成原始安装摘要。
			restoredPrints = await collectFingerprints(targetDir);
		} catch (err) {
			const undo = path.join(this.paths.tmpDir, `${this.newId()}-undo`);
			await this.renameFile(targetDir, undo).catch(() => undefined);
			await this.renameFile(prevDir, targetDir).catch(() => undefined);
			await this.renameFile(undo, prevDir).catch(() => undefined);
			throw new SkillStoreError('installFailed', String(err));
		}
		const previous = record.previous;
		const restored: StoreSkillRecord = {
			...record,
			// 旧版清单沿用此前的展示信息，但缺少版本自己的来源就不能获得分析权限。
			package: previous.package ?? record.package,
			channel: previous.channel ?? record.channel,
			minAppVersion: previous.package && previous.channel ? previous.minAppVersion : undefined,
			version: previous.version,
			integrity: previous.integrity,
			treeHash: previous.treeHash,
			files: previous.files,
			scripts: scriptFingerprints(previous.files),
			updatedAt: now,
			previous: backupRecord(record, now),
		};
		const nextState: StoreState = {
			...state,
			updatedAt: now,
			skills: { ...state.skills, [name]: restored },
		};
		try {
			await this.writeStateFile(nextState);
		} catch (err) {
			// 关键路径:清单写失败 → 目录换回去,保持操作前状态。
			const undo = path.join(this.paths.tmpDir, `${this.newId()}-undo`);
			await this.renameFile(targetDir, undo).catch(() => undefined);
			await this.renameFile(prevDir, targetDir).catch(() => undefined);
			await this.renameFile(undo, prevDir).catch(() => undefined);
			throw new SkillStoreError('stateWriteFailed', String(err));
		}
		// 关键路径:只有两次安装的脚本与回滚后的磁盘三者相同才保留旧授权。
		const trust = this.resolveScriptTrust(
			trustedScripts,
			name,
			record.scripts,
			Object.fromEntries(Object.entries(restored.scripts).filter(
				([rel, hash]) => restoredPrints.scripts[rel] === hash,
			)),
		);
		return { version: restored.version, ...trust };
	}

	/**
	 * 卸载 — 只删目录与清单条目,settings 清理由调用方按返回的脚本列表完成。
	 */
	async uninstall(name: string): Promise<{ scripts: string[] }> {
		return this.runExclusive(() => this.uninstallUnlocked(name));
	}

	/** 卸载事务主体(已持有串行锁)。 */
	private async uninstallUnlocked(name: string): Promise<{ scripts: string[] }> {
		const { state } = await readStoreState(this.paths.statePath);
		const record = state.skills[name];
		if (!record) throw new SkillStoreError('notInstalled', name);
		const targetDir = path.join(this.options.globalSkillsDir, name);
		const prevDir = path.join(this.paths.prevDir, name);
		try {
			// 关键路径:先删上一版备份再删当前目录,卸载后不得留下任何旧版文件。
			await rm(prevDir, { recursive: true, force: true });
			await rm(targetDir, { recursive: true, force: true });
		} catch (err) {
			throw new SkillStoreError('installFailed', String(err));
		}
		const nextState: StoreState = {
			...state,
			updatedAt: this.now().toISOString(),
			skills: { ...state.skills },
		};
		delete nextState.skills[name];
		// 关键路径:清单写失败时目录已删,保留原条目供界面提供「清理清单条目」。
		try {
			await this.writeStateFile(nextState);
		} catch (err) {
			throw new SkillStoreError('stateWriteFailed', String(err));
		}
		return { scripts: Object.keys(record.scripts) };
	}

	/**
	 * 清理清单条目(目录已被外部删除时使用),不动磁盘。
	 */
	async forget(name: string): Promise<void> {
		return this.runExclusive(() => this.forgetUnlocked(name));
	}

	/** 清理条目事务主体(已持有串行锁)。 */
	private async forgetUnlocked(name: string): Promise<void> {
		const { state } = await readStoreState(this.paths.statePath);
		if (!state.skills[name]) return;
		const nextState: StoreState = {
			...state,
			updatedAt: this.now().toISOString(),
			skills: { ...state.skills },
		};
		delete nextState.skills[name];
		await this.writeStateFile(nextState);
		// 关键路径:条目清理后顺手回收上一版备份,失败不影响条目已清理的结果。
		await rm(path.join(this.paths.prevDir, name), { recursive: true, force: true }).catch(
			() => undefined,
		);
	}

	/**
	 * 记录检查更新时间(只写时间戳,不改版本与清单指纹)。
	 */
	async markChecked(names: string[]): Promise<void> {
		return this.runExclusive(() => this.markCheckedUnlocked(names));
	}

	/** 检查更新时间事务主体(已持有串行锁)。 */
	private async markCheckedUnlocked(names: string[]): Promise<void> {
		const { state } = await readStoreState(this.paths.statePath);
		const stamp = this.now().toISOString();
		let changed = false;
		const skills = { ...state.skills };
		for (const name of names) {
			const record = skills[name];
			if (!record) continue;
			skills[name] = { ...record, lastCheckedAt: stamp };
			changed = true;
		}
		if (!changed) return;
		await this.writeStateFile({
			...state,
			updatedAt: stamp,
			skills,
		});
	}

	/**
	 * 列出清单中的全部商店技能并核对 drift 与更新状态。
	 */
	async describeInstalled(entries: SkillIndexEntry[]): Promise<InstalledStoreView[]> {
		const { state } = await readStoreState(this.paths.statePath);
		const views: InstalledStoreView[] = [];
		for (const [name, record] of Object.entries(state.skills)) {
			const dir = path.join(this.options.globalSkillsDir, name);
			const dirExists = await pathExists(dir);
			let drift = false;
			let changed: string[] = [];
			if (dirExists) {
				try {
					const fingerprints = await collectFingerprints(dir);
					const result = detectDrift(record, fingerprints);
					drift = result.drift;
					changed = result.changed;
				} catch {
					// 关键路径:无法读目录时按 drift 处理,避免把异常当「未修改」。
					drift = true;
				}
			}
			const entry = entries.find((item) => item.name === name);
			const canRollback =
				!!record.previous && (await pathExists(path.join(this.paths.prevDir, name)));
			views.push({
				name,
				record,
				dirExists,
				drift,
				changed,
				dir,
				canRollback,
				update: entry ? computeUpdateStatus(record, entry, this.options.appVersion) : undefined,
				entry,
			});
		}
		return views.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** 校验索引条目当前是否允许安装。 */
	private assertEntryUsable(entry: SkillIndexEntry): void {
		if (entry.status !== 'active' && entry.status !== 'deprecated') {
			throw new SkillStoreError('notActive', entry.status);
		}
		if (!isMinAppVersionSatisfied(entry, this.options.appVersion)) {
			throw new SkillStoreError('appVersionTooLow', entry.minAppVersion);
		}
	}

	/**
	 * 查询 registry 元数据并下载 tarball,完成 host/体积/sha512 校验。
	 *
	 * 关键路径:索引 integrity 必须与 `dist.integrity` 逐字符相同,
	 * 下载域名必须落在 registry.npmjs.org,否则拒用。
	 */
	private async downloadVerifiedTarball(entry: SkillIndexEntry): Promise<Uint8Array> {
		const metaUrl = `https://${REGISTRY_HOST}/${encodeURIComponent(entry.package)}`;
		const meta = await this.requestJson(metaUrl);
		const versions = meta.versions;
		if (!versions || typeof versions !== 'object') {
			throw new SkillStoreError('registryQuery', 'versions');
		}
		const versionMeta = (versions as Record<string, unknown>)[entry.version];
		if (!versionMeta || typeof versionMeta !== 'object') {
			throw new SkillStoreError('registryVersionMissing', entry.version);
		}
		const dist = (versionMeta as Record<string, unknown>).dist;
		if (!dist || typeof dist !== 'object') {
			throw new SkillStoreError('registryQuery', 'dist');
		}
		const distData = dist as Record<string, unknown>;
		if (distData.integrity !== entry.integrity) {
			throw new SkillStoreError('integrityMismatch', entry.name);
		}
		const tarballUrl = distData.tarball;
		if (typeof tarballUrl !== 'string') {
			throw new SkillStoreError('registryQuery', 'tarball');
		}
		let parsedUrl: URL;
		try {
			parsedUrl = new URL(tarballUrl);
		} catch {
			throw new SkillStoreError('tarballHost', tarballUrl);
		}
		if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== REGISTRY_HOST || parsedUrl.port !== '') {
			throw new SkillStoreError('tarballHost', parsedUrl.hostname);
		}

		const response = await this.requestBinary(parsedUrl.toString());
		if (response.status !== 200 || !response.arrayBuffer) {
			throw new SkillStoreError('network', `status ${response.status}`);
		}
		const bytes = new Uint8Array(response.arrayBuffer);
		if (bytes.byteLength > MAX_TARBALL_BYTES) {
			throw new SkillStoreError('downloadTooLarge');
		}
		const actual = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
		if (actual !== entry.integrity) {
			throw new SkillStoreError('hashMismatch');
		}
		return bytes;
	}

	/** 取 registry 元数据 JSON。 */
	private async requestJson(url: string): Promise<Record<string, unknown>> {
		let response: RequestUrlLikeResponse;
		try {
			response = await withTimeout(
				this.options.requestUrl({ url, method: 'GET', throw: false }),
				DOWNLOAD_TIMEOUT_MS,
			);
		} catch (err) {
			throw new SkillStoreError('network', String(err));
		}
		if (response.status !== 200) {
			throw new SkillStoreError('registryQuery', `status ${response.status}`);
		}
		if (response.json && typeof response.json === 'object') {
			return response.json as Record<string, unknown>;
		}
		if (typeof response.text !== 'string') {
			throw new SkillStoreError('registryQuery', 'empty');
		}
		try {
			return JSON.parse(response.text) as Record<string, unknown>;
		} catch {
			throw new SkillStoreError('registryQuery', 'json');
		}
	}

	/** 取 tarball 二进制,带 30 秒超时。 */
	private async requestBinary(url: string): Promise<RequestUrlLikeResponse> {
		try {
			return await withTimeout(
				this.options.requestUrl({ url, method: 'GET', throw: false }),
				DOWNLOAD_TIMEOUT_MS,
			);
		} catch (err) {
			throw new SkillStoreError('network', String(err));
		}
	}

	/** 把解包内容写入临时目录(不落 package.json,不保留 tar 权限位)。 */
	private async writeExtracted(tmpSkillDir: string, extracted: ExtractedSkillPackage): Promise<void> {
		await mkdir(tmpSkillDir, { recursive: true });
		const root = path.resolve(tmpSkillDir);
		for (const [rel, bytes] of extracted.files) {
			// 关键路径:package.json 只用于校验,不落盘(spec §3.3)。
			if (rel === 'package.json') continue;
			const abs = path.resolve(root, rel);
			if (abs !== root && !abs.startsWith(root + path.sep)) {
				throw new SkillStoreError('packageInvalid', `path ${rel}`);
			}
			await mkdir(path.dirname(abs), { recursive: true });
			await writeFile(abs, bytes);
		}
	}

	/**
	 * 脚本信任裁决。
	 *
	 * 关键路径:有托管基线时只撤销内容变化/被删除的脚本;没有基线(全新安装,
	 * 含目录被外部删除后重装、同名手动技能已移除)时撤销该技能名下全部授权 ——
	 * 新装脚本必须重新走信任门,不能继承同名旧记录。
	 */
	private resolveScriptTrust(
		trusted: string[],
		name: string,
		priorScripts: Record<string, string> | undefined,
		nextScripts: Record<string, string>,
	): { trustedScripts: string[]; revokedScripts: string[] } {
		const prefix = `${name}/`;
		// 关键路径:基线缺失或为空都没有可比较的旧脚本,该技能名下授权一律重新确认。
		const hasBaseline = !!priorScripts && Object.keys(priorScripts).length > 0;
		const kept = hasBaseline
			? revokeChangedScriptTrust(trusted, name, priorScripts, nextScripts)
			: trusted.filter((id) => !id.startsWith(prefix));
		return {
			trustedScripts: kept,
			revokedScripts: trusted.filter((id) => !kept.includes(id)),
		};
	}

	/** 组装新的托管记录。 */
	private buildRecord(
		entry: SkillIndexEntry,
		previous: StoreSkillRecord | undefined,
		fingerprints: SkillFingerprints,
		now: Date,
	): StoreSkillRecord {
		const stamp = now.toISOString();
		const record: StoreSkillRecord = {
			package: entry.package,
			channel: entry.channel,
			minAppVersion: entry.minAppVersion,
			version: entry.version,
			integrity: entry.integrity,
			installedAt: previous?.installedAt ?? stamp,
			updatedAt: stamp,
			treeHash: fingerprints.treeHash,
			files: fingerprints.files,
			scripts: fingerprints.scripts,
			lastCheckedAt: previous?.lastCheckedAt,
		};
		if (previous) record.previous = backupRecord(previous, stamp);
		return record;
	}

	/**
	 * 原子落盘:备份旧目录 → 新目录 rename → 写清单;任一步失败按矩阵回收。
	 */
	private async commitInstall(
		name: string,
		targetDir: string,
		tmpSkillDir: string,
		state: StoreState,
		record: StoreSkillRecord,
	): Promise<void> {
		const prevDir = path.join(this.paths.prevDir, name);
		const hadOld = await pathExists(targetDir);
		let movedOld = false;
		if (hadOld) {
			await mkdir(this.paths.prevDir, { recursive: true });
			await rm(prevDir, { recursive: true, force: true });
			try {
				await this.renameFile(targetDir, prevDir);
				movedOld = true;
			} catch (err) {
				throw new SkillStoreError('installFailed', String(err));
			}
		} else {
			// 关键路径:目录已不在时按全新安装处理,顺手清掉上一轮遗留的 prev 备份,
			// 避免「清单无 previous、磁盘却留着旧版」的残留。
			await rm(prevDir, { recursive: true, force: true }).catch(() => undefined);
		}
		try {
			await this.renameFile(tmpSkillDir, targetDir);
		} catch (err) {
			if (movedOld) await this.renameFile(prevDir, targetDir).catch(() => undefined);
			throw new SkillStoreError('installFailed', String(err));
		}

		const nextState: StoreState = {
			...state,
			updatedAt: this.now().toISOString(),
			skills: { ...state.skills, [name]: record },
		};
		try {
			await this.writeStateFile(nextState);
		} catch (err) {
			// 关键路径:清单写失败 → 删除新目录,旧目录还原,回到安装前状态。
			await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
			if (movedOld) await this.renameFile(prevDir, targetDir).catch(() => undefined);
			throw new SkillStoreError('stateWriteFailed', String(err));
		}
	}

	/** 当前时间(可注入)。 */
	private now(): Date {
		return this.options.now?.() ?? new Date();
	}

	/** 随机 ID(可注入)。 */
	private newId(): string {
		return this.options.id?.() ?? randomUUID();
	}
}
