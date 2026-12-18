/**
 * @file src/ui/skills/SkillManageModal.ts
 * @description 技能安装与管理 Modal — 已安装/商店两栏(S-SKILL-UX / S-SKILL-STORE §10)
 * @module ui/skills/SkillManageModal
 * @depends obsidian, node:fs/promises, ../../main, ../../i18n, ../../logging/dev-logger, ../../skills/store/*
 */

import { App, ButtonComponent, Modal, Notice, Setting } from 'obsidian';
import { rm } from 'node:fs/promises';
import { get } from 'svelte/store';
import type RatelVaultPlugin from '../../main';
import { langStore, tNow } from '../../i18n';
import { devLogger } from '../../logging/dev-logger';
import type { Skill } from '../../skills/types';
import {
	isMinAppVersionSatisfied,
	type SkillIndexEntry,
	type SkillIndexLoadResult,
} from '../../skills/store/skill-index';
import { SkillStoreError, type InstalledStoreView } from '../../skills/store/skill-installer';
import {
	showSkillCleanupConfirmModal,
	showSkillInstallConfirmModal,
	showSkillRepairConfirmModal,
	showSkillRollbackConfirmModal,
	showSkillUninstallConfirmModal,
} from './SkillStoreModals';

/**
 * 是否应新建 Modal — 已有实例则 false。
 *
 * @param current - 插件持有的当前单例引用
 */
export function shouldCreateSkillManageModal(current: SkillManageModal | null): boolean {
	return current === null;
}

/**
 * 技能管理 Modal — 左栏已安装(三源 + 商店托管),右栏商店索引(S-SKILL-STORE)。
 *
 * 设计要点:
 * - 左栏沿用原三源列表语义,商店托管项额外显示版本、商店徽标、更新/回滚/卸载
 * - 右栏只渲染索引条目;索引失败区分「有缓存」与「完全离线」,不谎报商店为空
 * - 安装/更新/卸载/回滚全部走 SkillInstaller 的事务接口,界面只在成功后刷新
 * - 用户可见文案全部走 i18n,不拼接英文
 */
export class SkillManageModal extends Modal {
	/** 关闭时回调,供 plugin 清掉单例引用 */
	onClosed: (() => void) | null = null;
	/** 当前处于「再点一次确认删除」状态的技能名(两击确认) */
	private confirmDeleteName: string | null = null;
	/** 当前处于「再点一次确认删除」状态的按钮引用(两击确认,跨行切换时重置旧按钮) */
	private confirmDeleteBtn: ButtonComponent | null = null;
	/** 商店索引加载结果(null=尚未加载) */
	private indexResult: SkillIndexLoadResult | null = null;
	/** 商店托管项视图 */
	private storeViews: InstalledStoreView[] = [];
	/** 托管清单损坏标记 */
	private stateCorrupt = false;
	/** 商店是否已完成一次加载 */
	private storeLoaded = false;
	/** 正在加载索引 */
	private loadingStore = false;
	/** 正在安装/更新的技能名(串行,其余按钮禁用) */
	private busyName: string | null = null;
	/** 当前行的错误(按技能名) */
	private rowError: { name: string; error: unknown } | null = null;
	/** 全局操作错误(修复清单/检查更新等无对应行的动作) */
	private globalError: unknown = null;
	/** 展开脚本授权列表的技能名 */
	private openScripts: string | null = null;

	constructor(
		app: App,
		private plugin: RatelVaultPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(tNow('modal.skillManage.title'));
		// 关键路径:宽度挂在 modalEl(.modal 外框),与 McpManageModal 同款。
		this.modalEl.addClass('ratel-skill-manage-modal');
		this.renderBody();
	}

	onClose(): void {
		this.contentEl.empty();
		this.onClosed?.();
		this.onClosed = null;
	}

	/** 是否禁用全部安装/更新入口(安装任务串行)。 */
	private get busy(): boolean {
		return this.busyName !== null;
	}

	private renderBody(): void {
		this.contentEl.empty();
		// 关键路径:整栏重建后旧按钮已脱离文档,确认态必须一起重置,
		// 否则下一次点击会被当成「第二击」直接执行删除。
		this.confirmDeleteName = null;
		this.confirmDeleteBtn = null;
		const grid = this.contentEl.createDiv({ cls: 'ratel-skill-store-grid' });
		const left = grid.createDiv({ cls: 'ratel-skill-store-col' });
		const right = grid.createDiv({ cls: 'ratel-skill-store-col' });
		this.renderInstalledColumn(left);
		this.renderStoreColumn(right);
		// 关键路径:首次渲染后再拉索引,避免 onOpen 阻塞;loadingStore 防重复触发。
		if (!this.storeLoaded && !this.loadingStore) void this.loadStore();
	}

	/**
	 * 加载索引与托管清单,刷新两栏。
	 *
	 * @param force - 忽略内存缓存(重试/检查更新)
	 */
	private async loadStore(force = false): Promise<void> {
		this.loadingStore = true;
		this.renderBody();
		try {
			const [result, stateRead] = await Promise.all([
				this.plugin.skillIndex.load(force),
				this.plugin.skillInstaller.getState(),
			]);
			this.indexResult = result;
			this.stateCorrupt = stateRead.corrupt;
			this.storeViews = await this.plugin.skillInstaller.describeInstalled(result.index?.skills ?? []);
			this.storeLoaded = true;
		} catch (err) {
			devLogger.error('skill', '读取技能商店失败', err);
			this.indexResult = { index: null, source: 'none', error: 'network' };
			this.storeLoaded = true;
		} finally {
			this.loadingStore = false;
			this.renderBody();
		}
	}

	/** 操作成功后只刷新已安装视图,不重新联网。 */
	private async refreshViews(): Promise<void> {
		const entries = this.indexResult?.index?.skills ?? [];
		this.storeViews = await this.plugin.skillInstaller.describeInstalled(entries);
		this.renderBody();
	}

	// ==================== 左栏:已安装 ====================

	private renderInstalledColumn(container: HTMLElement): void {
		const skills = [...this.plugin.skillRegistry.getAll()].sort((a, b) =>
			a.manifest.name.localeCompare(b.manifest.name),
		);
		const viewsByName = new Map(this.storeViews.map((view) => [view.name, view]));
		const entriesByName = new Map(
			(this.indexResult?.index?.skills ?? []).map((entry) => [entry.name, entry]),
		);
		const orphanViews = this.storeViews.filter(
			(view) => !this.plugin.skillRegistry.get(view.name),
		);
		const pending = this.plugin.builtinRetirement.retained;

		container.createEl('h3', {
			text: tNow('skillStore.installed.heading', {
				count: skills.length + orphanViews.length + pending.length,
			}),
		});
		if (this.globalError) {
			container.createEl('p', {
				cls: 'setting-item-description mod-warning',
				text: this.errorText(this.globalError),
			});
		}
		if (this.stateCorrupt) {
			container.createEl('p', { cls: 'setting-item-description', text: tNow('skillStore.store.corrupt') });
			const repair = container.createEl('button', { text: tNow('skillStore.action.repairState') });
			repair.disabled = this.busy;
			repair.onclick = () => void this.repairState();
		}
		if (skills.length === 0 && orphanViews.length === 0) {
			container.createEl('p', { text: tNow('modal.skillManage.empty') });
			container.createEl('p', {
				cls: 'setting-item-description',
				text: tNow('modal.skillManage.emptyHint'),
			});
		}
		for (const skill of skills) {
			this.renderSkillRow(container, skill, viewsByName.get(skill.manifest.name), entriesByName.get(skill.manifest.name));
		}
		for (const view of orphanViews) {
			this.renderOrphanRow(container, view);
		}
		for (const item of pending) {
			this.renderPendingRow(container, item);
		}

		new Setting(container).addButton((b) =>
			b.setButtonText(tNow('modal.skillManage.reload')).onClick(async () => {
				await this.plugin.reloadSkills();
				new Notice(
					tNow('skill.notice.reloadDone', {
						count: this.plugin.skillRegistry.getAll().length,
					}),
				);
				await this.refreshViews();
			}),
		);
	}

	/**
	 * 渲染单个已生效技能行 — 名称/来源描述 + 开关 + 按来源权限的操作按钮。
	 *
	 * @param container - 左栏容器
	 * @param skill - 合并后生效的 skill
	 * @param view - 商店托管视图(手动技能为 undefined)
	 * @param entry - 索引条目(商店有该技能时)
	 */
	private renderSkillRow(
		container: HTMLElement,
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
	): void {
		const name = skill.manifest.name;
		const source = skill.source;
		const usedCount = this.plugin.usageStats.getAll().skills[name] ?? 0;
		const isStoreManaged = source === 'global' && view !== undefined && view.dirExists;
		const coveredByVault = source === 'vault' && view !== undefined;
		const builtinOld = source === 'builtin' && entry?.channel === 'official';
		const version = isStoreManaged || coveredByVault ? view.record.version : skill.manifest.version;
		const badges: string[] = [];
		if (isStoreManaged) badges.push(tNow('skillStore.badge.store'));
		if (view?.drift && isStoreManaged) badges.push(tNow('skillStore.badge.drift'));
		if (view?.update === 'removed') badges.push(tNow('skillStore.status.removed'));
		if (view?.update === 'deprecated') badges.push(tNow('skillStore.status.deprecated'));
		if (coveredByVault) badges.push(tNow('skillStore.badge.shadowed'));
		if (builtinOld) badges.push(tNow('skillStore.badge.builtinOld'));

		const descParts = [
			tNow(`skill.source.${source}`),
			version ? `v${version}` : '',
			source === 'builtin' ? tNow('modal.skillManage.builtinReadonly') : '',
			tNow('modal.skillManage.usedTimes', { count: usedCount }),
			...badges,
		].filter(Boolean);

		const row = new Setting(container).setName(name).setDesc(descParts.join(' · '));

		// 查看全文:details/summary 只读展开(SKILL.md 正文,frontmatter 之后的 instructions)
		const details = container.createEl('details');
		details.createEl('summary', { text: tNow('modal.skillManage.viewFull') });
		const pre = details.createEl('pre');
		pre.setText(skill.instructions);

		row.addToggle((tog) => {
			tog.setValue(this.plugin.skillRegistry.isEnabled(name)).onChange(async (v) => {
				// 关键路径:开关持久化到 settings.skillEnabled,禁用时 Registry 清 active。
				this.plugin.settings.skillEnabled[name] = v;
				this.plugin.skillRegistry.setEnabled(name, v);
				await this.plugin.saveSettings();
			});
		});

		if (source === 'vault') {
			row.addButton((b) =>
				b.setButtonText(tNow('modal.skillManage.edit')).onClick(() => {
					// 有 open-chat-note.ts 先例:UI 层直接 openLinkText(vault 相对路径)。
					void this.app.workspace.openLinkText(`${skill.dir}/SKILL.md`, '', false);
				}),
			);
			row.addButton((b) =>
				this.wireDeleteButton(b, name, async () => {
					await this.plugin.vault.trashFolder(skill.dir);
				}),
			);
		} else if (source === 'global') {
			if (view && view.dirExists) {
				this.renderStoreManagedButtons(row, view, entry);
			} else {
				row.addButton((b) =>
					b.setButtonText(tNow('modal.skillManage.edit')).onClick(() => {
						this.openInSystem(skill.dir);
					}),
				);
				row.addButton((b) =>
					this.wireDeleteButton(b, name, async () => {
						await rm(skill.dir, { recursive: true, force: true });
					}),
				);
			}
		}
		// builtin:无编辑/删除(升级幂等重写,编辑必被覆盖)— desc 已注明。

		if (builtinOld && entry) {
			row.addButton((b) =>
				b
					.setButtonText(tNow('skillStore.action.install'))
					.setDisabled(this.busy)
					.onClick(() => void this.installEntry(entry)),
			);
			container.createEl('p', {
				cls: 'setting-item-description',
				text: `${tNow('skillStore.builtinOld.hint')} · ${tNow('skillStore.confirm.fieldVersion', { version: entry.version })}`,
			});
		}

		if (view && view.dirExists && Object.keys(view.record.scripts).length > 0) {
			this.renderScriptTrust(container, view);
		}
	}

	/** 商店托管项的更新/回滚/卸载按钮。 */
	private renderStoreManagedButtons(
		row: Setting,
		view: InstalledStoreView,
		entry: SkillIndexEntry | undefined,
	): void {
		const name = view.name;
		row.addButton((b) =>
			b.setButtonText(tNow('skillStore.action.openDir')).onClick(() => this.openInSystem(view.dir)),
		);

		// 关键路径:被 vault 同名覆盖时不显示更新徽标,手动检查更新仍给按钮并附警告。
		const covered = this.plugin.skillRegistry.get(name)?.source === 'vault';
		if (entry && !covered) {
			if (view.drift) {
				row.addButton((b) =>
					b
						.setButtonText(tNow('skillStore.action.reinstall'))
						.setDisabled(this.busy)
						.onClick(() => void this.installEntry(entry)),
				);
			} else if (view.update === 'update') {
				row.addButton((b) =>
					b
						.setButtonText(tNow('skillStore.action.update', { version: entry.version }))
						.setDisabled(this.busy)
						.onClick(() => void this.installEntry(entry)),
				);
			} else if (view.update === 'localNewer') {
				row.addButton((b) =>
					b
						.setButtonText(tNow('skillStore.action.downgrade', { version: entry.version }))
						.setDisabled(this.busy)
						.onClick(() => void this.installEntry(entry)),
				);
			}
		}
		if (view.canRollback && view.record.previous) {
			const previousVersion = view.record.previous.version;
			row.addButton((b) =>
				b
					.setButtonText(tNow('skillStore.action.rollback', { version: previousVersion }))
					.setDisabled(this.busy)
					.onClick(() => void this.rollbackEntry(view)),
			);
		}
		row.addButton((b) =>
			b
				.setButtonText(tNow('skillStore.action.uninstall'))
				.setDestructive()
				.setDisabled(this.busy)
				.onClick(() => void this.uninstallEntry(view)),
		);
	}

	/** 展开脚本授权列表并支持撤销单个脚本。 */
	private renderScriptTrust(container: HTMLElement, view: InstalledStoreView): void {
		const count = Object.keys(view.record.scripts).length;
		const isOpen = this.openScripts === view.name;
		const toggleBtn = container.createEl('button', {
			text: tNow('skillStore.action.scripts', { count }),
			cls: 'ratel-skill-store-scripts-toggle',
		});
		toggleBtn.onclick = () => {
			this.openScripts = isOpen ? null : view.name;
			this.renderBody();
		};
		if (!isOpen) return;
		const list = container.createDiv({ cls: 'ratel-skill-store-script-list' });
		for (const rel of Object.keys(view.record.scripts).sort()) {
			const scriptId = `${view.name}/${rel}`;
			const trusted = this.plugin.settings.trustedScripts.includes(scriptId);
			const line = list.createDiv({ cls: 'ratel-skill-store-script-row' });
			line.createSpan({ text: rel });
			line.createSpan({
				text: trusted ? tNow('skillStore.script.trusted') : tNow('skillStore.script.untrusted'),
				cls: 'setting-item-description',
			});
			if (trusted) {
				const revoke = line.createEl('button', { text: tNow('skillStore.action.revoke') });
				revoke.onclick = async () => {
					this.plugin.settings.trustedScripts = this.plugin.settings.trustedScripts.filter(
						(id) => id !== scriptId,
					);
					await this.plugin.saveSettings();
					new Notice(tNow('skillStore.msg.revoked', { id: scriptId }));
					this.renderBody();
				};
			}
		}
	}

	/** 渲染「清单有条目但不在 registry」的行。 */
	private renderOrphanRow(container: HTMLElement, view: InstalledStoreView): void {
		const desc = view.dirExists
			? tNow('skillStore.notInList')
			: tNow('skillStore.notOnDisk');
		const row = new Setting(container)
			.setName(view.name)
			.setDesc(`${desc} · v${view.record.version}`);
		if (view.dirExists) {
			row.addButton((b) =>
				b.setButtonText(tNow('skillStore.action.openDir')).onClick(() => this.openInSystem(view.dir)),
			);
		}
		row.addButton((b) =>
			b
				.setButtonText(tNow('skillStore.action.cleanupEntry'))
				.setDisabled(this.busy)
				.onClick(() => void this.cleanupEntry(view.name)),
		);
	}

	/** 渲染「退役目录因本地改动/删除失败而待清理」的行。 */
	private renderPendingRow(
		container: HTMLElement,
		item: { name: string; reason: 'modified' | 'deleteFailed'; dir: string },
	): void {
		const reason = item.reason === 'modified'
			? tNow('skillStore.pending.reason.modified')
			: tNow('skillStore.pending.reason.deleteFailed');
		const row = new Setting(container)
			.setName(item.name)
			.setDesc(`${tNow('skillStore.badge.pendingCleanup')} · ${reason}`);
		row.addButton((b) =>
			b.setButtonText(tNow('skillStore.action.openDir')).onClick(() => this.openInSystem(item.dir)),
		);
	}

	// ==================== 右栏:商店 ====================

	private renderStoreColumn(container: HTMLElement): void {
		const heading = new Setting(container)
			.setName(tNow('skillStore.store.heading'))
			.setHeading();
		if (this.storeLoaded && this.indexResult?.index) {
			heading.addButton((b) =>
				b
					.setButtonText(tNow('skillStore.store.checkUpdates'))
					.setDisabled(this.busy)
					.onClick(() => void this.checkUpdates()),
			);
		}

		// 损坏提示已由左栏给出;右栏继续展示索引,不把失败说成空商店。
		if (this.loadingStore) {
			container.createEl('p', { text: tNow('skillStore.store.loading') });
			return;
		}
		const result = this.indexResult;
		if (!result || !result.index) {
			// 关键路径:超时与普通离线分开提示,两者都保留「重试」入口。
			const message =
				result?.error === 'timeout'
					? tNow('skillStore.store.timeout')
					: tNow('skillStore.store.offline');
			container.createEl('p', { text: message });
			const retry = container.createEl('button', { text: tNow('skillStore.store.retry') });
			retry.onclick = () => void this.loadStore(true);
			return;
		}
		if (result.source === 'cache' && result.fetchedAt) {
			container.createEl('p', {
				cls: 'setting-item-description',
				text: tNow('skillStore.store.cachedAt', { date: formatDate(result.fetchedAt) }),
			});
		}
		const entries = result.index.skills;
		if (entries.length === 0) {
			container.createEl('p', { text: tNow('skillStore.store.empty') });
			container.createEl('p', {
				cls: 'setting-item-description',
				text: tNow('skillStore.store.emptyHint'),
			});
			return;
		}
		for (const entry of entries) {
			this.renderStoreRow(container, entry);
		}
	}

	/** 渲染单个索引条目与安装按钮。 */
	private renderStoreRow(container: HTMLElement, entry: SkillIndexEntry): void {
		const view = this.storeViews.find((item) => item.name === entry.name);
		const channel = entry.channel === 'official'
			? tNow('skillStore.channel.official')
			: tNow('skillStore.channel.recommended');
		const description = this.localizedDescription(entry);
		const status = entry.status === 'deprecated'
			? tNow('skillStore.status.deprecated')
			: entry.status === 'removed'
				? tNow('skillStore.status.removed')
				: '';
		const descParts = [channel, `v${entry.version}`, status, description].filter(Boolean);
		const row = new Setting(container).setName(entry.name).setDesc(descParts.join(' · '));

		row.addButton((b) => {
			b.setDisabled(this.busy);
			if (this.busyName === entry.name) {
				b.setButtonText(tNow('skillStore.action.busy')).setDisabled(true);
				return;
			}
			if (entry.status === 'removed') {
				b.setButtonText(tNow('skillStore.status.removed')).setDisabled(true);
				return;
			}
			if (!isMinAppVersionSatisfied(entry, this.plugin.manifest.version)) {
				b
					.setButtonText(tNow('skillStore.error.appVersionTooLow', { version: entry.minAppVersion }))
					.setDisabled(true);
				return;
			}
			if (view && view.dirExists) {
				if (view.drift) {
					b.setButtonText(tNow('skillStore.action.reinstall'));
				} else if (view.update === 'update') {
					b.setButtonText(tNow('skillStore.action.update', { version: entry.version }));
				} else if (view.update === 'localNewer') {
					b.setButtonText(tNow('skillStore.action.downgrade', { version: entry.version }));
				} else {
					b.setButtonText(tNow('skillStore.action.installed')).setDisabled(true);
					return;
				}
			} else {
				b.setButtonText(tNow('skillStore.action.install'));
			}
			b.onClick(() => void this.installEntry(entry));
		});

		if (this.rowError?.name === entry.name) {
			container.createEl('p', {
				cls: 'ratel-skill-store-error',
				text: this.errorText(this.rowError.error),
			});
		}
	}

	// ==================== 操作 ====================

	/** 清掉上一次全局动作的红字;有内容时立即重绘,避免旧横幅跨操作残留。 */
	private clearGlobalError(): void {
		if (!this.globalError) return;
		this.globalError = null;
		this.renderBody();
	}

	/** 安装/更新/覆盖重装统一入口(串行)。 */
	private async installEntry(entry: SkillIndexEntry): Promise<void> {
		if (this.busy) return;
		this.clearGlobalError();
		const view = this.storeViews.find((item) => item.name === entry.name);
		const coveredByVault = this.plugin.skillRegistry.get(entry.name)?.source === 'vault';
		const peersMissing = (entry.peers ?? []).filter((peer) => {
			const installed = this.plugin.skillRegistry.get(peer);
			const storeView = this.storeViews.find((item) => item.name === peer);
			return !installed && !storeView?.dirExists;
		});
		const confirmed = await showSkillInstallConfirmModal(this.app, {
			entry,
			currentVersion: view?.dirExists ? view.record.version : undefined,
			drift: view?.drift,
			coveredByVault,
			peersMissing,
		});
		if (!confirmed) return;

		this.busyName = entry.name;
		this.rowError = null;
		this.renderBody();
		try {
			const result = await this.plugin.skillInstaller.install(entry, [
				...this.plugin.settings.trustedScripts,
			]);
			this.plugin.settings.trustedScripts = result.trustedScripts;
			await this.plugin.saveSettings();
			// 关键路径(spec §5.2):安装已成功,reloadSkills 失败不回滚文件,只提示重新扫描。
			try {
				await this.plugin.reloadSkills();
			} catch (err) {
				devLogger.warn('skill', '安装后重新扫描技能失败', err);
				new Notice(tNow('skillStore.msg.reloadHint'));
			}
			new Notice(
				result.kind === 'updated'
					? tNow('skillStore.msg.updateOk', { name: entry.name, version: result.version })
					: tNow('skillStore.msg.installOk', { name: entry.name, version: result.version }),
			);
		} catch (err) {
			devLogger.error('skill', `安装技能 ${entry.name} 失败`, err);
			this.rowError = { name: entry.name, error: err };
		} finally {
			this.busyName = null;
			await this.refreshViews();
		}
	}

	/** 回滚到上一版。 */
	private async rollbackEntry(view: InstalledStoreView): Promise<void> {
		if (this.busy) return;
		this.clearGlobalError();
		const previous = view.record.previous;
		if (!previous) return;
		const confirmed = await showSkillRollbackConfirmModal(this.app, {
			name: view.name,
			from: view.record.version,
			to: previous.version,
		});
		if (!confirmed) return;
		this.busyName = view.name;
		this.rowError = null;
		this.renderBody();
		try {
			const result = await this.plugin.skillInstaller.rollback(view.name, [
				...this.plugin.settings.trustedScripts,
			]);
			// 关键路径:回滚到脚本内容不同的旧版时,变化脚本的授权必须一起撤销。
			this.plugin.settings.trustedScripts = result.trustedScripts;
			await this.plugin.saveSettings();
			await this.plugin.reloadSkills();
			new Notice(tNow('skillStore.msg.rollbackOk', { name: view.name, version: result.version }));
		} catch (err) {
			devLogger.error('skill', `回滚技能 ${view.name} 失败`, err);
			this.rowError = { name: view.name, error: err };
		} finally {
			this.busyName = null;
			await this.refreshViews();
		}
	}

	/** 卸载:目录 → 清单 → skillEnabled → trustedScripts → reload。 */
	private async uninstallEntry(view: InstalledStoreView): Promise<void> {
		if (this.busy) return;
		this.clearGlobalError();
		const confirmed = await showSkillUninstallConfirmModal(this.app, {
			name: view.name,
			drift: view.drift,
		});
		if (!confirmed) return;
		this.busyName = view.name;
		this.rowError = null;
		this.renderBody();
		try {
			await this.plugin.skillInstaller.uninstall(view.name);
			delete this.plugin.settings.skillEnabled[view.name];
			const prefix = `${view.name}/`;
			this.plugin.settings.trustedScripts = this.plugin.settings.trustedScripts.filter(
				(id) => !id.startsWith(prefix),
			);
			await this.plugin.saveSettings();
			await this.plugin.reloadSkills();
			new Notice(tNow('skillStore.msg.uninstallOk', { name: view.name }));
		} catch (err) {
			devLogger.error('skill', `卸载技能 ${view.name} 失败`, err);
			this.rowError = { name: view.name, error: err };
		} finally {
			this.busyName = null;
			await this.refreshViews();
		}
	}

	/** 统一忙态执行:所有会改目录/清单的入口共用,拒绝并发并保证收尾刷新。 */
	private async runBusy(
		name: string,
		task: () => Promise<void>,
		options: { globalError?: boolean } = {},
	): Promise<void> {
		if (this.busy) return;
		this.busyName = name;
		this.rowError = null;
		this.globalError = null;
		this.renderBody();
		try {
			await task();
		} catch (err) {
			devLogger.error('skill', `技能商店操作 ${name} 失败`, err);
			// 关键路径:无对应行或孤儿行的动作走横幅,否则错误永远不会渲染。
			if (name === '*' || options.globalError) this.globalError = err;
			else this.rowError = { name, error: err };
		} finally {
			this.busyName = null;
			await this.refreshViews();
		}
	}

	/** 清理目录已丢失的清单条目。 */
	private async cleanupEntry(name: string): Promise<void> {
		if (this.busy) return;
		const confirmed = await showSkillCleanupConfirmModal(this.app, { name });
		if (!confirmed) return;
		await this.runBusy(
			name,
			async () => {
				await this.plugin.skillInstaller.forget(name);
				new Notice(tNow('skillStore.msg.cleanupOk', { name }));
			},
			{ globalError: true },
		);
	}

	/** 修复损坏清单:备份原文件后写空清单,不删除技能目录。 */
	private async repairState(): Promise<void> {
		const confirmed = await showSkillRepairConfirmModal(this.app);
		if (!confirmed) return;
		await this.runBusy('*', async () => {
			const result = await this.plugin.skillInstaller.repairState();
			if (!result.repaired) {
				new Notice(tNow('skillStore.msg.repairNotNeeded'));
				return;
			}
			this.stateCorrupt = false;
			await this.plugin.reloadSkills();
			new Notice(tNow('skillStore.msg.repaired', { path: result.backupPath ?? '-' }));
		});
	}

	/** 手动检查更新:强制联网 + 记录 lastCheckedAt,不自动安装。 */
	private async checkUpdates(): Promise<void> {
		await this.runBusy('*', async () => {
			await this.loadStore(true);
			if (!this.indexResult?.index) return;
			const names = this.storeViews.map((view) => view.name);
			await this.plugin.skillInstaller.markChecked(names);
			new Notice(tNow('skillStore.msg.checked', { count: names.length }));
		});
	}

	// ==================== 文案与工具 ====================

	/** 按当前语言取索引条目的描述(缺失回落 description)。 */
	private localizedDescription(entry: SkillIndexEntry): string {
		const locale = get(langStore);
		return entry.descriptionI18n?.[locale] ?? entry.description;
	}

	/** 把安装/卸载错误折算成用户可见文案。 */
	private errorText(err: unknown): string {
		if (!(err instanceof SkillStoreError)) {
			const message = err instanceof Error ? err.message : String(err);
			return tNow('skillStore.error.unknown', { code: message });
		}
		switch (err.code) {
			case 'notActive':
				return tNow('skillStore.error.notActive', { status: err.detail ?? '' });
			case 'appVersionTooLow':
				return tNow('skillStore.error.appVersionTooLow', { version: err.detail ?? '' });
			case 'manualOccupied':
				return tNow('skillStore.error.manualOccupied');
			case 'manifestCorrupt':
				return tNow('skillStore.error.manifestCorrupt');
			case 'registryQuery':
				return tNow('skillStore.error.registryQuery');
			case 'registryVersionMissing':
				return tNow('skillStore.error.registryVersionMissing');
			case 'integrityMismatch':
				return tNow('skillStore.error.integrityMismatch');
			case 'tarballHost':
				return tNow('skillStore.error.tarballHost');
			case 'network':
				return tNow('skillStore.error.network');
			case 'downloadTooLarge':
				return tNow('skillStore.error.downloadTooLarge');
			case 'hashMismatch':
				return tNow('skillStore.error.hashMismatch');
			case 'packageInvalid':
				return tNow('skillStore.error.packageInvalid', { detail: err.detail ?? '' });
			case 'installFailed':
				return tNow('skillStore.error.installFailed');
			case 'stateWriteFailed':
				return tNow('skillStore.error.stateWriteFailed');
			case 'notInstalled':
				return tNow('skillStore.error.notInstalled');
			case 'noPrevious':
				return tNow('skillStore.error.noPrevious');
			default:
				return tNow('skillStore.error.unknown', { code: err.code });
		}
	}

	/**
	 * 两击确认删除 — 第一击切「再点一次确认删除」,第二击执行后重扫描。
	 *
	 * @param b - 按钮组件
	 * @param name - 技能名
	 * @param remove - 来源对应的实际删除动作(vault 回收站 / global rm)
	 */
	private wireDeleteButton(
		b: ButtonComponent,
		name: string,
		remove: () => Promise<void>,
	): void {
		b.setDisabled(this.busy);
		b.setButtonText(tNow('modal.skillManage.delete'))
			.setDestructive()
			.onClick(async () => {
				if (this.busy) return;
				if (this.confirmDeleteName !== name) {
					// 修复: 跨行切换确认态时,旧武装按钮文案残留「再点一次确认删除」,重置回删除。
					if (this.confirmDeleteBtn && this.confirmDeleteBtn !== b) {
						this.confirmDeleteBtn.setButtonText(tNow('modal.skillManage.delete'));
					}
					// 第一击:进入确认态
					this.confirmDeleteName = name;
					this.confirmDeleteBtn = b;
					b.setButtonText(tNow('modal.skillManage.confirmDelete'));
					return;
				}
				this.confirmDeleteName = null;
				this.confirmDeleteBtn = null;
				this.clearGlobalError();
				this.busyName = name;
				this.renderBody();
				try {
					await remove();
					// 关键路径:先清 skillEnabled 再 reloadSkills,避免同名 shadow 技能继承旧 override。
					delete this.plugin.settings.skillEnabled[name];
					await this.plugin.reloadSkills();
					await this.plugin.saveSettings();
					new Notice(tNow('modal.skillManage.deleted', { name }));
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					devLogger.error('skill', `删除技能 ${name} 失败`, err);
					new Notice(tNow('modal.skillManage.deleteFailed', { message }));
				} finally {
					this.busyName = null;
					await this.refreshViews();
				}
			});
	}

	/**
	 * 系统文件管理器打开全局技能目录(Electron shell;仅桌面端可用)。
	 * 失败降级为 Notice 显示路径,用户自行前往。
	 */
	private openInSystem(dir: string): void {
		try {
			const electron = (
				window as unknown as {
					require?: (m: string) => { shell: { openPath: (p: string) => Promise<string> } };
				}
			).require?.('electron');
			if (electron) {
				// 关键路径: openPath 失败时 resolve 错误字符串而非 reject,需显式检查。
				void electron.shell.openPath(dir).then((errMsg) => {
					if (errMsg) {
						new Notice(tNow('modal.skillManage.editHint', { path: dir }));
					}
				});
				return;
			}
		} catch (err) {
			devLogger.warn('skill', 'electron shell 不可用,降级显示路径', err);
		}
		new Notice(tNow('modal.skillManage.editHint', { path: dir }));
	}
}

/** ISO 时间转本地短日期(缓存日期标注用)。 */
function formatDate(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
