/**
 * @file src/ui/skills/SkillManageModal.ts
 * @description 技能管理 Modal — 单列 + Tab(已安装/商店),行卡片与底栏(S-SKILL-STORE §10)
 * @module ui/skills/SkillManageModal
 * @depends obsidian, node:fs/promises, ../../main, ../../i18n, ../../logging/dev-logger, ../../skills/store/*
 */

import { App, ButtonComponent, Modal, Notice, ToggleComponent } from 'obsidian';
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

type SkillTab = 'installed' | 'store';

/**
 * 技能管理 Modal — 单列 + Tab。
 *
 * 设计要点:
 * - Tab 默认已安装;计数只含生效技能,孤儿/待清理单独分区
 * - 行卡片用 DOM 拼装,不再使用 Setting 行;开关保留原生 ToggleComponent
 * - 商店错误区分索引 404/未发布、网络不可达与超时
 * - 安装/更新/卸载/回滚全部走 SkillInstaller 的事务接口,界面只在成功后刷新
 */
export class SkillManageModal extends Modal {
	/** 关闭时回调,供 plugin 清掉单例引用 */
	onClosed: (() => void) | null = null;
	/** 当前 Tab(默认已安装) */
	private activeTab: SkillTab = 'installed';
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
	/** 展开全文的技能名集合(切 Tab / 重绘后保留) */
	private openFullText = new Set<string>();
	/** 标题副标题 */
	private subEl: HTMLElement | null = null;
	/** 固定底栏 */
	private footEl: HTMLElement | null = null;
	private footCheckBtn: HTMLButtonElement | null = null;
	private footRescanBtn: HTMLButtonElement | null = null;
	/** Tab 按钮(键盘切换用) */
	private tabButtons: HTMLButtonElement[] = [];

	constructor(
		app: App,
		private plugin: RatelVaultPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(tNow('modal.skillManage.title'));
		this.subEl = this.titleEl.createEl('p', { cls: 'ratel-skill-sub' });
		// 关键路径:宽度与纵向布局挂在 modalEl(.modal 外框)。
		this.modalEl.addClass('ratel-skill-manage-modal');
		this.renderFoot();
		this.renderBody();
	}

	onClose(): void {
		this.contentEl.empty();
		this.footEl = null;
		this.footCheckBtn = null;
		this.footRescanBtn = null;
		this.tabButtons = [];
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

		const installedCount = this.plugin.skillRegistry.getAll().length;
		this.subEl?.setText(tNow('skillStore.modal.subtitle', { count: installedCount }));
		this.renderTabs(installedCount);

		const panel = this.contentEl.createDiv({ cls: 'ratel-skill-panel' });
		panel.id = `ratel-skill-panel-${this.activeTab}`;
		panel.setAttribute('role', 'tabpanel');
		panel.setAttribute('aria-labelledby', `ratel-skill-tab-${this.activeTab}`);

		this.renderGlobalBanners(panel);
		if (this.activeTab === 'installed') this.renderInstalledPanel(panel);
		else this.renderStorePanel(panel);
		this.renderFoot();

		// 关键路径:首次渲染后再拉索引,避免 onOpen 阻塞;loadingStore 防重复触发。
		if (!this.storeLoaded && !this.loadingStore) void this.loadStore();
	}

	/** 渲染吸顶 Tab 栏。 */
	private renderTabs(installedCount: number): void {
		const tabs = this.contentEl.createDiv({ cls: 'ratel-skill-tabs' });
		tabs.setAttribute('role', 'tablist');
		tabs.setAttribute('aria-label', tNow('skillStore.tabs.label'));
		this.tabButtons = [];
		const defs: Array<{ key: SkillTab; label: string; count?: number }> = [
			{ key: 'installed', label: tNow('skillStore.tabs.installed'), count: installedCount },
			{ key: 'store', label: tNow('skillStore.tabs.store') },
		];
		for (const def of defs) {
			const active = this.activeTab === def.key;
			const button = tabs.createEl('button', {
				cls: `ratel-skill-tab${active ? ' is-active' : ''}`,
			}) as HTMLButtonElement;
			button.id = `ratel-skill-tab-${def.key}`;
			button.setAttribute('role', 'tab');
			button.setAttribute('aria-selected', active ? 'true' : 'false');
			button.setAttribute('aria-controls', `ratel-skill-panel-${def.key}`);
			button.tabIndex = active ? 0 : -1;
			button.createSpan({ text: def.label });
			if (def.count !== undefined) {
				button.createSpan({ cls: 'ratel-skill-tab-count', text: String(def.count) });
			}
			button.onclick = () => {
				if (this.activeTab === def.key) return;
				this.activeTab = def.key;
				this.renderBody();
			};
			button.onkeydown = (event: KeyboardEvent) => {
				const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
				if (!keys.includes(event.key)) return;
				event.preventDefault();
				const index = this.activeTab === 'installed' ? 0 : 1;
				const next =
					event.key === 'Home'
						? 0
						: event.key === 'End'
							? 1
							: event.key === 'ArrowLeft'
								? (index + 1) % 2
								: (index + 1) % 2;
				this.activeTab = next === 0 ? 'installed' : 'store';
				this.renderBody();
				this.tabButtons[next]?.focus();
			};
			this.tabButtons.push(button);
		}
	}

	/** 固定底栏 — 只创建一次,后续更新禁用态。 */
	private renderFoot(): void {
		if (!this.footEl) {
			this.footEl = this.modalEl.createDiv({ cls: 'ratel-skill-foot' });
			this.footEl.createSpan({ text: tNow('skillStore.foot.dirs') });
			const actions = this.footEl.createDiv({ cls: 'ratel-skill-foot-actions' });
			this.footCheckBtn = actions.createEl('button', {
				cls: 'ratel-skill-btn',
				text: tNow('skillStore.store.checkUpdates'),
			}) as HTMLButtonElement;
			this.footCheckBtn.onclick = () => void this.checkUpdates();
			this.footRescanBtn = actions.createEl('button', {
				cls: 'ratel-skill-btn',
				text: tNow('modal.skillManage.reload'),
			}) as HTMLButtonElement;
			this.footRescanBtn.onclick = () => void this.rescanSkills();
		}
		if (this.footCheckBtn) {
			this.footCheckBtn.disabled = this.busy || !this.indexResult?.index;
		}
		if (this.footRescanBtn) this.footRescanBtn.disabled = this.busy;
	}

	/** 重新扫描技能目录(只读,不改商店清单)。 */
	private async rescanSkills(): Promise<void> {
		if (this.busy) return;
		await this.plugin.reloadSkills();
		new Notice(
			tNow('skill.notice.reloadDone', {
				count: this.plugin.skillRegistry.getAll().length,
			}),
		);
		await this.refreshViews();
	}

	/** 全局横幅:操作失败、清单损坏、可更新提醒。 */
	private renderGlobalBanners(container: HTMLElement): void {
		if (this.globalError) {
			this.createBanner(
				container,
				'is-warn',
				tNow('skillStore.banner.actionFailed'),
				this.errorText(this.globalError),
			);
		}
		if (this.stateCorrupt) {
			const banner = this.createBanner(
				container,
				'is-warn',
				tNow('skillStore.banner.corruptTitle'),
				tNow('skillStore.store.corrupt'),
			);
			const repair = banner.createEl('button', {
				cls: 'ratel-skill-btn',
				text: tNow('skillStore.action.repairState'),
			}) as HTMLButtonElement;
			repair.disabled = this.busy;
			repair.onclick = () => void this.repairState();
		}
		if (this.activeTab === 'installed' && this.indexResult?.index) {
			const updates = this.storeViews.filter((view) => view.update === 'update' && view.entry);
			if (updates.length > 0) {
				const detail = updates
					.map((view) => `${view.name} ${view.record.version} → ${view.entry?.version ?? ''}`)
					.join('、');
				this.createBanner(
					container,
					'is-accent',
					tNow('skillStore.banner.updatesTitle', { count: updates.length }),
					tNow('skillStore.banner.updatesDesc', { detail }),
				);
			}
		}
	}

	/** 渲染一条横幅,返回容器供追加动作按钮。 */
	private createBanner(
		container: HTMLElement,
		kind: 'is-warn' | 'is-muted' | 'is-accent',
		title: string,
		desc: string,
	): HTMLElement {
		const banner = container.createDiv({ cls: `ratel-skill-banner ${kind}` });
		const body = banner.createDiv();
		body.createDiv({ cls: 'ratel-skill-banner-title', text: title });
		body.createDiv({ cls: 'ratel-skill-banner-desc', text: desc });
		return banner;
	}

	// ==================== 已安装 Tab ====================

	private renderInstalledPanel(container: HTMLElement): void {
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

		if (skills.length === 0 && orphanViews.length === 0) {
			this.renderEmpty(container, tNow('modal.skillManage.empty'), tNow('modal.skillManage.emptyHint'));
			const goStore = container
				.createDiv({ cls: 'ratel-skill-panel-actions' })
				.createEl('button', { cls: 'ratel-skill-btn is-primary', text: tNow('skillStore.tabs.store') });
			goStore.onclick = () => {
				this.activeTab = 'store';
				this.renderBody();
			};
			return;
		}

		for (const skill of skills) {
			this.renderSkillRow(
				container,
				skill,
				viewsByName.get(skill.manifest.name),
				entriesByName.get(skill.manifest.name),
			);
		}

		if (orphanViews.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.section.orphans'),
				tNow('skillStore.section.orphansNote'),
			);
			for (const view of orphanViews) this.renderOrphanRow(container, view);
		}
		if (pending.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.section.pending'),
				tNow('skillStore.section.pendingNote'),
			);
			for (const item of pending) this.renderPendingRow(container, item);
		}
	}

	/** 渲染单个已生效技能行卡片。 */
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
		const beta = version ? isPrerelease(version) : false;

		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: name });

		// 来源/生命周期徽章
		if (builtinOld) {
			this.createTag(head, tNow('skillStore.badge.builtinOld'), 'is-legacy');
		} else if (source === 'builtin') {
			this.createTag(head, tNow('skillStore.tag.builtin'), 'is-builtin');
		} else if (source === 'vault') {
			this.createTag(head, tNow('skillStore.tag.personal'), 'is-personal');
		} else if (entry?.channel === 'official') {
			this.createTag(head, tNow('skillStore.tag.official'), 'is-official');
		} else if (entry?.channel === 'recommended') {
			this.createTag(head, tNow('skillStore.tag.recommended'), 'is-recommend');
			this.createTag(head, tNow('skillStore.tag.unsigned'), 'is-unsigned');
		} else {
			this.createTag(head, tNow('skillStore.tag.personal'), 'is-personal');
		}
		if (beta) this.createTag(head, tNow('skillStore.tag.beta'), 'is-beta');
		if (view?.update === 'update' && !view.drift && entry) {
			this.createTag(head, tNow('skillStore.tag.update', { version: entry.version }), 'is-update');
		}
		if (view?.drift && isStoreManaged) this.createTag(head, tNow('skillStore.badge.drift'), 'is-warn');
		if (view?.update === 'removed') {
			this.createTag(head, tNow('skillStore.status.removed'), 'is-muted');
		}
		if (view?.update === 'deprecated') {
			this.createTag(head, tNow('skillStore.status.deprecated'), 'is-muted');
		}
		if (coveredByVault) this.createTag(head, tNow('skillStore.badge.shadowed'), 'is-warn');

		main.createDiv({ cls: 'ratel-skill-desc', text: this.localizedSkillDescription(skill) });

		const meta = main.createDiv({ cls: 'ratel-skill-meta' });
		this.addMeta(meta, version ? `v${version}` : '');
		this.addMeta(
			meta,
			tNow('skillStore.meta.activation', {
				value:
					skill.manifest.activation === 'manual'
						? tNow('skillStore.activation.manual')
						: tNow('skillStore.activation.auto'),
			}),
		);
		this.addMeta(meta, tNow('modal.skillManage.usedTimes', { count: usedCount }));
		const scriptCount = Object.keys(view?.record.scripts ?? {}).length;
		if (scriptCount > 0) this.addMeta(meta, tNow('skillStore.meta.scripts', { count: scriptCount }));
		this.addMeta(
			meta,
			source === 'global'
				? tNow('skillStore.meta.sourceGlobal', { name })
				: source === 'vault'
					? tNow('skillStore.meta.sourceVault', { name })
					: tNow('skillStore.meta.sourceBuiltin'),
		);

		const details = main.createEl('details', { cls: 'ratel-skill-detail' }) as HTMLDetailsElement;
		details.open = this.openFullText.has(name);
		details.createEl('summary', { text: tNow('modal.skillManage.viewFull'), cls: 'ratel-skill-detail-summary' });
		const pre = details.createEl('pre');
		pre.setText(skill.instructions);
		details.ontoggle = () => {
			if (details.open) this.openFullText.add(name);
			else this.openFullText.delete(name);
		};
		const fullTextLink = meta.createEl('button', {
			cls: 'ratel-skill-link',
			text: tNow('modal.skillManage.viewFull'),
		}) as HTMLButtonElement;
		fullTextLink.onclick = () => {
			details.open = !details.open;
		};

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		const toggle = new ToggleComponent(actions);
		toggle.setValue(this.plugin.skillRegistry.isEnabled(name)).onChange(async (value) => {
			// 关键路径:开关持久化到 settings.skillEnabled,禁用时 Registry 清 active。
			this.plugin.settings.skillEnabled[name] = value;
			this.plugin.skillRegistry.setEnabled(name, value);
			await this.plugin.saveSettings();
		});

		if (source === 'vault') {
			this.addButton(actions, tNow('modal.skillManage.edit'), () => {
				void this.app.workspace.openLinkText(`${skill.dir}/SKILL.md`, '', false);
			});
			this.wireDeleteButton(
				this.addButton(actions, tNow('modal.skillManage.delete'), () => {}, 'is-danger'),
				name,
				async () => {
					await this.plugin.vault.trashFolder(skill.dir);
				},
			);
		} else if (source === 'global') {
			if (view && view.dirExists) {
				this.renderStoreManagedButtons(actions, view, entry);
			} else {
				this.addButton(actions, tNow('modal.skillManage.edit'), () => this.openInSystem(skill.dir));
				this.wireDeleteButton(
					this.addButton(actions, tNow('modal.skillManage.delete'), () => {}, 'is-danger'),
					name,
					async () => {
						await rm(skill.dir, { recursive: true, force: true });
					},
				);
			}
		}
		if (builtinOld && entry) {
			this.addButton(actions, tNow('skillStore.action.install'), () => void this.installEntry(entry));
			main.createDiv({
				cls: 'ratel-skill-desc',
				text: `${tNow('skillStore.builtinOld.hint')} · ${tNow('skillStore.confirm.fieldVersion', { version: entry.version })}`,
			});
		}

		if (view && view.dirExists && Object.keys(view.record.scripts).length > 0) {
			this.renderScriptTrust(main, view);
		}
	}

	/** 商店托管项的更新/回滚/卸载按钮。 */
	private renderStoreManagedButtons(
		actions: HTMLElement,
		view: InstalledStoreView,
		entry: SkillIndexEntry | undefined,
	): void {
		this.addButton(actions, tNow('skillStore.action.openDir'), () => this.openInSystem(view.dir));

		const covered = this.plugin.skillRegistry.get(view.name)?.source === 'vault';
		if (entry && !covered) {
			if (view.drift) {
				this.addButton(actions, tNow('skillStore.action.reinstall'), () => void this.installEntry(entry));
			} else if (view.update === 'update') {
				this.addButton(actions, tNow('skillStore.action.update', { version: entry.version }), () =>
					void this.installEntry(entry),
				);
			} else if (view.update === 'localNewer') {
				this.addButton(actions, tNow('skillStore.action.downgrade', { version: entry.version }), () =>
					void this.installEntry(entry),
				);
			}
		}
		if (view.canRollback && view.record.previous) {
			this.addButton(actions, tNow('skillStore.action.rollback', { version: view.record.previous.version }), () =>
				void this.rollbackEntry(view),
			);
		}
		this.addButton(actions, tNow('skillStore.action.uninstall'), () => void this.uninstallEntry(view), 'is-danger');
	}

	/** 展开脚本授权列表并支持撤销单个脚本。 */
	private renderScriptTrust(container: HTMLElement, view: InstalledStoreView): void {
		const count = Object.keys(view.record.scripts).length;
		const isOpen = this.openScripts === view.name;
		const toggleBtn = container.createEl('button', {
			text: tNow('skillStore.action.scripts', { count }),
			cls: 'ratel-skill-link',
		});
		toggleBtn.onclick = () => {
			this.openScripts = isOpen ? null : view.name;
			this.renderBody();
		};
		if (!isOpen) return;
		const list = container.createDiv({ cls: 'ratel-skill-script-list' });
		for (const rel of Object.keys(view.record.scripts).sort()) {
			const scriptId = `${view.name}/${rel}`;
			const trusted = this.plugin.settings.trustedScripts.includes(scriptId);
			const line = list.createDiv({ cls: 'ratel-skill-script-row' });
			line.createSpan({ text: rel });
			line.createSpan({
				text: trusted ? tNow('skillStore.script.trusted') : tNow('skillStore.script.untrusted'),
				cls: 'ratel-skill-meta-text',
			});
			if (trusted) {
				const revoke = line.createEl('button', { text: tNow('skillStore.action.revoke'), cls: 'ratel-skill-link' });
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
		const desc = view.dirExists ? tNow('skillStore.notInList') : tNow('skillStore.notOnDisk');
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: view.name });
		this.createTag(head, tNow('skillStore.badge.orphan'), 'is-muted');
		if (isPrerelease(view.record.version)) this.createTag(head, tNow('skillStore.tag.beta'), 'is-beta');
		main.createDiv({ cls: 'ratel-skill-desc', text: desc });
		main.createDiv({ cls: 'ratel-skill-meta', text: `v${view.record.version}` });
		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		if (view.dirExists) {
			this.addButton(actions, tNow('skillStore.action.openDir'), () => this.openInSystem(view.dir));
		}
		this.addButton(
			actions,
			tNow('skillStore.action.cleanupEntry'),
			() => void this.cleanupEntry(view.name),
			undefined,
			this.busy,
		);
	}

	/** 渲染「退役目录因本地改动/删除失败而待清理」的行。 */
	private renderPendingRow(
		container: HTMLElement,
		item: { name: string; reason: 'modified' | 'deleteFailed'; dir: string },
	): void {
		const reason =
			item.reason === 'modified'
				? tNow('skillStore.pending.reason.modified')
				: tNow('skillStore.pending.reason.deleteFailed');
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: item.name });
		this.createTag(head, tNow('skillStore.badge.pendingCleanup'), 'is-muted');
		main.createDiv({ cls: 'ratel-skill-desc', text: reason });
		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		this.addButton(actions, tNow('skillStore.action.openDir'), () => this.openInSystem(item.dir));
	}

	// ==================== 商店 Tab ====================

	private renderStorePanel(container: HTMLElement): void {
		if (this.loadingStore) {
			container.createEl('p', { cls: 'ratel-skill-panel-loading', text: tNow('skillStore.store.loading') });
			return;
		}
		const result = this.indexResult;
		if (!result || !result.index) {
			this.renderStoreUnavailable(container, result?.error, result?.httpStatus);
			return;
		}
		if (result.source === 'cache' && result.fetchedAt) {
			this.createBanner(
				container,
				'is-muted',
				tNow('skillStore.store.cachedTitle'),
				tNow('skillStore.store.cachedAt', { date: formatDate(result.fetchedAt) }),
			);
		}
		const entries = result.index.skills;
		if (entries.length === 0) {
			this.renderEmpty(container, tNow('skillStore.store.empty'), tNow('skillStore.store.emptyHint'));
			return;
		}
		const official = entries.filter((entry) => entry.channel === 'official');
		const recommended = entries.filter((entry) => entry.channel === 'recommended');
		if (official.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.section.official'),
				tNow('skillStore.section.officialNote'),
			);
			for (const entry of official) this.renderStoreRow(container, entry);
		}
		if (recommended.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.section.recommended'),
				tNow('skillStore.section.recommendedNote'),
			);
			for (const entry of recommended) this.renderStoreRow(container, entry);
		}
	}

	/** 商店不可用:区分 404/未发布、网络不可达、超时,并给内置兜底与动作。 */
	private renderStoreUnavailable(
		container: HTMLElement,
		error: SkillIndexLoadResult['error'],
		httpStatus: number | undefined,
	): void {
		const notFound = httpStatus === 404 || httpStatus === 410 || error === 'notFound';
		const title = notFound
			? tNow('skillStore.store.notFoundTitle')
			: error === 'timeout'
				? tNow('skillStore.store.timeoutTitle')
				: tNow('skillStore.store.offlineTitle');
		const desc = notFound
			? tNow('skillStore.store.notFoundDesc')
			: error === 'timeout'
				? tNow('skillStore.store.timeoutDesc')
				: tNow('skillStore.store.offlineDesc');
		this.createBanner(container, 'is-warn', title, desc);

		const fallback = this.plugin.skillRegistry.getAll().find((skill) => skill.manifest.name === 'ratel-config');
		if (fallback) {
			this.renderSectionHead(
				container,
				tNow('skillStore.section.fallback'),
				tNow('skillStore.section.fallbackNote'),
			);
			const row = container.createDiv({ cls: 'ratel-skill-row' });
			const main = row.createDiv({ cls: 'ratel-skill-main' });
			const head = main.createDiv({ cls: 'ratel-skill-row-head' });
			head.createSpan({ cls: 'ratel-skill-name', text: fallback.manifest.name });
			this.createTag(head, tNow('skillStore.tag.builtin'), 'is-builtin');
			main.createDiv({ cls: 'ratel-skill-desc', text: this.localizedSkillDescription(fallback) });
			main.createDiv({ cls: 'ratel-skill-meta', text: tNow('skillStore.meta.sourceBuiltin') });
			const actions = row.createDiv({ cls: 'ratel-skill-actions' });
			this.addButton(
				actions,
				tNow('skillStore.action.bundled'),
				() => {},
				undefined,
				true,
			);
		}

		const panelActions = container.createDiv({ cls: 'ratel-skill-panel-actions' });
		const goInstalled = panelActions.createEl('button', {
			cls: 'ratel-skill-btn',
			text: tNow('skillStore.tabs.installed'),
		});
		goInstalled.onclick = () => {
			this.activeTab = 'installed';
			this.renderBody();
		};
		const retry = panelActions.createEl('button', {
			cls: 'ratel-skill-btn is-primary',
			text: tNow('skillStore.store.retry'),
		});
		retry.disabled = this.busy;
		retry.onclick = () => void this.loadStore(true);
	}

	/** 渲染单个索引条目与安装按钮。 */
	private renderStoreRow(container: HTMLElement, entry: SkillIndexEntry): void {
		const view = this.storeViews.find((item) => item.name === entry.name);
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: entry.name });
		this.createTag(
			head,
			entry.channel === 'official' ? tNow('skillStore.tag.official') : tNow('skillStore.tag.recommended'),
			entry.channel === 'official' ? 'is-official' : 'is-recommend',
		);
		if (entry.channel === 'recommended') {
			this.createTag(head, tNow('skillStore.tag.unsigned'), 'is-unsigned');
		}
		if (isPrerelease(entry.version)) this.createTag(head, tNow('skillStore.tag.beta'), 'is-beta');
		if (entry.status === 'deprecated') {
			this.createTag(head, tNow('skillStore.status.deprecated'), 'is-muted');
		}
		if (entry.status === 'removed') this.createTag(head, tNow('skillStore.status.removed'), 'is-muted');

		main.createDiv({ cls: 'ratel-skill-desc', text: this.localizedDescription(entry) });
		const meta = main.createDiv({ cls: 'ratel-skill-meta' });
		this.addMeta(meta, `v${entry.version}`);
		if (entry.author?.name) this.addMeta(meta, entry.author.name);
		if (entry.license) this.addMeta(meta, entry.license);
		if (entry.hasScripts) this.addMeta(meta, tNow('skillStore.meta.hasScripts'));
		this.addMeta(meta, entry.package);

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		const button = new ButtonComponent(actions).setClass('ratel-skill-btn');
		button.setDisabled(this.busy);
		if (this.busyName === entry.name) {
			button.setButtonText(tNow('skillStore.action.busy')).setDisabled(true);
		} else if (entry.status === 'removed') {
			button.setButtonText(tNow('skillStore.status.removed')).setDisabled(true);
		} else if (!isMinAppVersionSatisfied(entry, this.plugin.manifest.version)) {
			button
				.setButtonText(tNow('skillStore.error.appVersionTooLow', { version: entry.minAppVersion }))
				.setDisabled(true);
		} else if (view && view.dirExists) {
			if (view.drift) button.setButtonText(tNow('skillStore.action.reinstall'));
			else if (view.update === 'update') {
				button.setButtonText(tNow('skillStore.action.update', { version: entry.version }));
			} else if (view.update === 'localNewer') {
				button.setButtonText(tNow('skillStore.action.downgrade', { version: entry.version }));
			} else {
				button.setButtonText(tNow('skillStore.action.installed')).setDisabled(true);
			}
			if (!button.disabled) button.onClick(() => void this.installEntry(entry));
		} else {
			button.setButtonText(tNow('skillStore.action.install')).onClick(() => void this.installEntry(entry));
		}

		if (this.rowError?.name === entry.name) {
			container.createEl('p', {
				cls: 'ratel-skill-store-error',
				text: this.errorText(this.rowError.error),
			});
		}
	}

	/** 分区标题:大写小标题 + 说明 + 延伸线。 */
	private renderSectionHead(container: HTMLElement, title: string, note: string): void {
		const head = container.createDiv({ cls: 'ratel-skill-section-head' });
		head.createSpan({ cls: 'ratel-skill-section-title', text: title });
		if (note) head.createSpan({ cls: 'ratel-skill-section-note', text: note });
		head.createSpan({ cls: 'ratel-skill-section-line' });
	}

	/** 空态卡。 */
	private renderEmpty(container: HTMLElement, title: string, desc: string): void {
		const empty = container.createDiv({ cls: 'ratel-skill-empty' });
		empty.createDiv({ cls: 'ratel-skill-empty-title', text: title });
		empty.createDiv({ cls: 'ratel-skill-empty-desc', text: desc });
	}

	// ==================== 操作 ====================

	/** 清掉上一次全局动作的红字;有内容时立即重绘,避免旧横幅跨操作残留。 */
	private clearGlobalError(): void {
		if (!this.globalError) return;
		this.globalError = null;
		this.renderBody();
	}

	/** 创建带底栏样式的动作按钮。 */
	private addButton(
		container: HTMLElement,
		text: string,
		onClick: () => void,
		extraClass?: string,
		disabled = this.busy,
	): ButtonComponent {
		const button = new ButtonComponent(container).setButtonText(text).setClass('ratel-skill-btn');
		if (extraClass) button.setClass(extraClass);
		button.setDisabled(disabled).onClick(onClick);
		return button;
	}

	/** 徽章。 */
	private createTag(container: HTMLElement, text: string, cls: string): void {
		container.createSpan({ cls: `ratel-skill-tag ${cls}`, text });
	}

	/** 元信息项;空值跳过。 */
	private addMeta(container: HTMLElement, text: string): void {
		if (!text) return;
		if (container.children.length > 0) container.createSpan({ cls: 'sep', text: '·' });
		container.createSpan({ text });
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

	// ==================== 数据加载 ====================

	/**
	 * 加载索引与托管清单,刷新当前 Tab。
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

	// ==================== 文案与工具 ====================

	/** 按当前语言取索引条目的描述(缺失回落 description)。 */
	private localizedDescription(entry: SkillIndexEntry): string {
		const locale = get(langStore);
		return entry.descriptionI18n?.[locale] ?? entry.description;
	}

	/** 按当前语言取已生效技能描述。 */
	private localizedSkillDescription(skill: Skill): string {
		const locale = get(langStore);
		return skill.manifest.i18nDescription?.[locale] ?? skill.manifest.description;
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

/** 是否预发布版本(带 `-` 后缀)。 */
function isPrerelease(version: string): boolean {
	return version.includes('-');
}

/** ISO 时间转本地短日期(缓存日期标注用)。 */
function formatDate(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, '0'),
		String(date.getDate()).padStart(2, '0'),
	].join('-');
}
