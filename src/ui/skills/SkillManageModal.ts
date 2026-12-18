/**
 * @file src/ui/skills/SkillManageModal.ts
 * @description 技能安装与管理 Modal — 单列 + Tab(已安装/商店)(S-SKILL-UX / S-SKILL-STORE §10)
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
	isPrereleaseVersion,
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

/** 当前激活的 Tab。 */
type SkillTab = 'installed' | 'store';

/**
 * 是否应新建 Modal — 已有实例则 false。
 *
 * @param current - 插件持有的当前单例引用
 */
export function shouldCreateSkillManageModal(current: SkillManageModal | null): boolean {
	return current === null;
}

/**
 * 技能管理 Modal — 单列 + Tab:已安装与商店各占一屏(S-SKILL-STORE)。
 *
 * 设计要点:
 * - 默认「已安装」;Tab 数字只算生效技能,孤儿与待清理单独分区
 * - 行卡片:名称/徽章、描述、元信息、右侧操作;不伪造体积/脚本清单/加载警告
 * - 商店错误区分 404/未发布、网络不可达与超时,都保留底栏与已安装入口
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
	/** 确认弹窗打开期间占用的忙态名(防双击并发) */
	private pendingName: string | null = null;
	/** 检查更新失败标记(失败时出横幅且底栏保持可重试) */
	private checkFailed = false;
	/** 整栏重建后要归还焦点的元素 id */
	private focusAfterRender: string | null = null;
	/** 当前行的错误(按技能名) */
	private rowError: { name: string; error: unknown } | null = null;
	/** 全局操作错误(修复清单/检查更新等无对应行的动作) */
	private globalError: unknown = null;
	/** 展开脚本授权列表的技能名 */
	private openScripts: string | null = null;
	/** 展开全文的技能名 */
	private openDetails: string | null = null;
	/** 当前 Tab,默认已安装 */
	private activeTab: SkillTab = 'installed';
	/** 固定底栏(挂在 modalEl,contentEl 重建不影响) */
	private footerEl: HTMLElement | null = null;
	private footerHintEl: HTMLElement | null = null;
	private checkButton: ButtonComponent | null = null;
	private rescanButton: ButtonComponent | null = null;

	constructor(
		app: App,
		private plugin: RatelVaultPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		// 关键路径:宽度与底栏挂在 modalEl(.modal 外框),与 McpManageModal 同款。
		this.modalEl.addClass('ratel-skill-manage-modal');
		this.renderBody();
	}

	onClose(): void {
		this.contentEl.empty();
		this.onClosed?.();
		this.onClosed = null;
	}

	/** 是否禁用全部安装/更新入口(安装任务串行,确认弹窗打开期间同样占用)。 */
	private get busy(): boolean {
		return this.busyName !== null || this.pendingName !== null;
	}

	private renderBody(): void {
		this.contentEl.empty();
		// 关键路径:整栏重建后旧按钮已脱离文档,确认态必须一起重置,
		// 否则下一次点击会被当成「第二击」直接执行删除。
		this.confirmDeleteName = null;
		this.confirmDeleteBtn = null;
		this.updateTitle();
		this.ensureFooter();
		const tabs = this.contentEl.createDiv({
			cls: 'ratel-skill-tabs',
			attr: { role: 'tablist', 'aria-label': tNow('skillStore.tab.listLabel') },
		});
		this.createTab(tabs, 'installed', tNow('skillStore.tab.installed'), this.plugin.skillRegistry.getAll().length);
		this.createTab(tabs, 'store', tNow('skillStore.tab.store'), null);
		const panel = this.contentEl.createDiv({
			cls: 'ratel-skill-panel',
			attr: {
				id: `ratel-skill-panel-${this.activeTab}`,
				role: 'tabpanel',
				'aria-labelledby': `ratel-skill-tab-${this.activeTab}`,
			},
		});
		if (this.activeTab === 'installed') this.renderInstalledPanel(panel);
		else this.renderStorePanel(panel);
		this.updateFooter();
		this.restoreFocus();
		// 关键路径:首次渲染后再拉索引,避免 onOpen 阻塞;loadingStore 防重复触发。
		if (!this.storeLoaded && !this.loadingStore) void this.loadStore();
	}

	/** 标题与副标题随 Tab 切换(计数只来自生效技能)。 */
	private updateTitle(): void {
		this.titleEl.setText(tNow('modal.skillManage.title'));
		let subtitle: string;
		if (this.activeTab === 'installed') {
			subtitle = tNow('skillStore.subtitle', { count: this.plugin.skillRegistry.getAll().length });
		} else if (this.loadingStore) {
			subtitle = tNow('skillStore.store.subtitleLoading');
		} else if (!this.indexResult?.index) {
			subtitle = tNow('skillStore.store.subtitleOffline');
		} else {
			subtitle = tNow('skillStore.store.subtitle', { count: this.indexResult.index.skills.length });
		}
		this.titleEl.createEl('p', { cls: 'ratel-skill-sub', text: subtitle });
	}

	/** 固定底栏只创建一次,后面只更新按钮状态。 */
	private ensureFooter(): void {
		if (this.footerEl) return;
		this.footerEl = this.modalEl.createDiv({ cls: 'ratel-skill-foot' });
		this.footerHintEl = this.footerEl.createSpan({
			cls: 'ratel-skill-foot-hint',
			text: tNow('skillStore.foot.hint'),
		});
		const actions = this.footerEl.createDiv({ cls: 'ratel-skill-foot-actions' });
		this.checkButton = new ButtonComponent(actions)
			.setButtonText(tNow('skillStore.store.checkUpdates'))
			.setClass('ratel-skill-btn')
			.onClick(() => void this.checkUpdates());
		this.rescanButton = new ButtonComponent(actions)
			.setButtonText(tNow('modal.skillManage.reload'))
			.setClass('ratel-skill-btn')
			.onClick(() => void this.rescanSkills());
	}

	private updateFooter(): void {
		// 底栏文案随语言设置刷新,不只初始化一次。
		this.footerHintEl?.setText(tNow('skillStore.foot.hint'));
		this.checkButton?.setButtonText(tNow('skillStore.store.checkUpdates'));
		this.rescanButton?.setButtonText(tNow('modal.skillManage.reload'));
		// 关键路径:检查更新失败时仍保持可点,避免离线状态无法重试。
		this.checkButton?.setDisabled(this.busy || this.loadingStore);
		this.rescanButton?.setDisabled(this.busy);
	}

	/** 创建单个 Tab;未选中项 tabindex=-1,支持左右方向键与 Home/End。 */
	private createTab(container: HTMLElement, tab: SkillTab, label: string, count: number | null): void {
		const active = this.activeTab === tab;
		const tabEl = container.createEl('button', {
			cls: `ratel-skill-tab${active ? ' is-active' : ''}`,
			text: label,
			attr: {
				id: `ratel-skill-tab-${tab}`,
				role: 'tab',
				'aria-selected': active ? 'true' : 'false',
				'aria-controls': `ratel-skill-panel-${tab}`,
				tabindex: active ? '0' : '-1',
			},
		});
		if (count !== null) tabEl.createSpan({ cls: 'ratel-skill-tab-count', text: String(count) });
		tabEl.onclick = () => this.switchTab(tab);
		tabEl.onkeydown = (event: KeyboardEvent) => this.onTabKeydown(event, tab);
	}

	private switchTab(tab: SkillTab): void {
		if (this.activeTab === tab) return;
		this.activeTab = tab;
		this.renderBody();
		this.focusTab(tab);
	}

	private onTabKeydown(event: KeyboardEvent, tab: SkillTab): void {
		const order: SkillTab[] = ['installed', 'store'];
		const index = order.indexOf(tab);
		let next: SkillTab | null = null;
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
			next = order[(index + 1) % order.length] ?? null;
		} else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
			next = order[(index - 1 + order.length) % order.length] ?? null;
		} else if (event.key === 'Home') {
			next = order[0] ?? null;
		} else if (event.key === 'End') {
			next = order[order.length - 1] ?? null;
		}
		if (!next || next === this.activeTab) return;
		event.preventDefault();
		this.switchTab(next);
	}

	/** 焦点跟随 Active Tab;测试假 DOM 没有 ownerDocument 时静默跳过。 */
	private focusTab(tab: SkillTab): void {
		const doc = this.contentEl.ownerDocument;
		if (!doc) return;
		doc.getElementById(`ratel-skill-tab-${tab}`)?.focus();
	}

	/** 整栏重建后把焦点还给触发展开/撤销的元素。 */
	private restoreFocus(): void {
		const id = this.focusAfterRender;
		if (!id) return;
		this.focusAfterRender = null;
		const doc = this.contentEl.ownerDocument;
		if (!doc) return;
		doc.getElementById(id)?.focus();
	}

	/**
	 * 加载索引与托管清单,刷新当前 Tab。
	 *
	 * @param force - 忽略内存缓存(重试/检查更新)
	 */
	private async loadStore(force = false): Promise<void> {
		this.loadingStore = true;
		this.checkFailed = false;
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
		const allPending = this.plugin.builtinRetirement.retained;
		const pendingByName = new Map(allPending.map((item) => [item.name, item]));
		// 关键路径:内置技能仍生效时,待清理标记合并到该行,不再重复出第二个同名区。
		const pendingOnly = allPending.filter((item) => !this.plugin.skillRegistry.get(item.name));
		const visibleNames = new Set<string>([
			...skills.map((skill) => skill.manifest.name),
			...orphanViews.map((view) => view.name),
			...pendingOnly.map((item) => item.name),
		]);

		this.renderGlobalBanners(container, visibleNames);
		this.renderUpdateBanner(container);

		// 空态只在「生效技能 + 孤儿 + 待清理」全为空时出现,避免与分区并存。
		if (skills.length === 0 && orphanViews.length === 0 && pendingOnly.length === 0) {
			this.renderInstalledEmpty(container);
		}
		for (const skill of skills) {
			this.renderSkillRow(
				container,
				skill,
				viewsByName.get(skill.manifest.name),
				entriesByName.get(skill.manifest.name),
				pendingByName.get(skill.manifest.name),
			);
		}

		// 关键路径:孤儿与待清理不计入 Tab 数字,单独分区。
		if (orphanViews.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.installed.orphanSection'),
				tNow('skillStore.installed.orphanNote'),
			);
			for (const view of orphanViews) this.renderOrphanRow(container, view);
		}
		if (pendingOnly.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.installed.pendingSection'),
				tNow('skillStore.installed.pendingNote'),
			);
			for (const item of pendingOnly) this.renderPendingRow(container, item);
		}
	}

	/** 全局错误、检查更新失败与清单损坏横幅(两个 Tab 都显示)。 */
	private renderGlobalBanners(container: HTMLElement, visibleNames?: Set<string>): void {
		if (this.globalError) {
			this.renderBanner(
				container,
				'warn',
				tNow('skillStore.banner.errorTitle'),
				this.errorText(this.globalError),
			);
		}
		// 行内错误优先贴在对应行;行已消失或不在当前 Tab 时用顶部横幅兜底。
		if (this.rowError && (!visibleNames || !visibleNames.has(this.rowError.name))) {
			this.renderBanner(
				container,
				'warn',
				tNow('skillStore.banner.errorTitle'),
				this.errorText(this.rowError.error),
			);
		}
		if (this.checkFailed && (this.activeTab === 'installed' || this.indexResult?.index)) {
			const copy = this.storeErrorCopy(this.indexResult?.error);
			this.renderBanner(
				container,
				'warn',
				tNow('skillStore.store.checkFailedTitle'),
				copy.desc,
			);
		}
		if (this.stateCorrupt) {
			const banner = this.renderBanner(
				container,
				'warn',
				tNow('skillStore.banner.corruptTitle'),
				tNow('skillStore.store.corrupt'),
			);
			const actions = banner.createDiv({ cls: 'ratel-skill-banner-actions' });
			const repair = actions.createEl('button', {
				cls: 'ratel-skill-btn',
				text: tNow('skillStore.banner.repair'),
			});
			repair.disabled = this.busy;
			repair.onclick = () => void this.repairState();
		}
	}

	/** 可更新提示:只提示,不自动安装。 */
	private renderUpdateBanner(container: HTMLElement): void {
		const updates = this.storeViews.filter(
			(view) =>
				view.update === 'update' &&
				view.entry &&
				this.plugin.skillRegistry.get(view.name)?.source !== 'vault',
		);
		if (updates.length === 0) return;
		const list = updates
			.map((view) => `${view.name} ${view.record.version} → ${view.entry?.version ?? ''}`)
			.join(' · ');
		this.renderBanner(
			container,
			'accent',
			tNow('skillStore.store.updateBannerTitle', { count: updates.length }),
			tNow('skillStore.store.updateBannerDesc', { list }),
		);
	}

	private renderInstalledEmpty(container: HTMLElement): void {
		const empty = container.createDiv({ cls: 'ratel-skill-empty' });
		empty.createDiv({ cls: 'ratel-skill-empty-title', text: tNow('skillStore.installed.emptyTitle') });
		empty.createDiv({ cls: 'ratel-skill-empty-desc', text: tNow('skillStore.installed.emptyDesc') });
		const goStore = new ButtonComponent(empty)
			.setButtonText(tNow('skillStore.installed.goStore'))
			.setCta()
			.setClass('ratel-skill-btn');
		goStore.buttonEl.addClass('is-primary');
		goStore.onClick(() => this.switchTab('store'));
	}

	/**
	 * 渲染单个已生效技能行 — 名称/徽章、描述、元信息与右侧操作。
	 *
	 * @param container - 已安装 Tab 容器
	 * @param skill - 合并后生效的 skill
	 * @param view - 商店托管视图(手动技能为 undefined)
	 * @param entry - 索引条目(商店有该技能时)
	 */
	private renderSkillRow(
		container: HTMLElement,
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
		pending?: { name: string; reason: 'modified' | 'deleteFailed'; dir: string },
	): void {
		const name = skill.manifest.name;
		const source = skill.source;
		const usedCount = this.plugin.usageStats.getAll().skills[name] ?? 0;
		const isStoreManaged = source === 'global' && view !== undefined && view.dirExists;
		const coveredByVault = source === 'vault' && view !== undefined;
		const builtinOld = source === 'builtin' && entry?.channel === 'official';
		const version =
			(isStoreManaged || coveredByVault) && view ? view.record.version : skill.manifest.version;
		const scriptCount = view && view.dirExists ? Object.keys(view.record.scripts).length : 0;

		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		const nameEl = head.createEl('button', {
			cls: 'ratel-skill-name is-clickable',
			text: name,
			attr: { id: `ratel-skill-name-${name}` },
		});
		nameEl.setAttribute('aria-expanded', this.openDetails === name ? 'true' : 'false');
		if (this.openDetails === name) {
			nameEl.setAttribute('aria-controls', `ratel-skill-detail-${name}`);
		}
		nameEl.onclick = () => this.toggleDetails(name);

		this.renderSourceTags(head, skill, view, entry);
		if (view?.update === 'removed') this.addTag(head, tNow('skillStore.status.removed'), 'is-muted');
		if (view?.update === 'deprecated') this.addTag(head, tNow('skillStore.status.deprecated'), 'is-muted');
		if (view?.update === 'update' && entry && !coveredByVault) {
			this.addTag(head, tNow('skillStore.badge.update', { version: entry.version }), 'is-update');
		}
		if (view?.drift && isStoreManaged) this.addTag(head, tNow('skillStore.badge.drift'), 'is-warn');
		if (coveredByVault) this.addTag(head, tNow('skillStore.badge.shadowed'), 'is-warn');
		if (pending) this.addTag(head, tNow('skillStore.badge.pendingCleanup'), 'is-muted');

		main.createDiv({ cls: 'ratel-skill-desc', text: skill.manifest.description });

		const meta = main.createDiv({ cls: 'ratel-skill-meta' });
		let metaCount = 0;
		const addMetaText = (text: string): void => {
			if (!text) return;
			if (metaCount > 0) meta.createSpan({ cls: 'sep', text: '·' });
			meta.createSpan({ text });
			metaCount += 1;
		};
		const addMetaButton = (
			text: string,
			cls: string,
			onclick: () => void,
			attrs?: Record<string, string>,
		): void => {
			if (metaCount > 0) meta.createSpan({ cls: 'sep', text: '·' });
			const button = meta.createEl('button', { cls, text, attr: attrs });
			button.onclick = onclick;
			metaCount += 1;
		};

		addMetaText(version ? `v${version}` : '');
		addMetaText(
			skill.manifest.activation === 'manual'
				? tNow('skillStore.activation.manual')
				: tNow('skillStore.activation.auto'),
		);
		addMetaText(tNow('modal.skillManage.usedTimes', { count: usedCount }));
		if (scriptCount > 0) {
			const scriptsId = `ratel-skill-scripts-${name}`;
			addMetaButton(
				tNow('skillStore.installed.scriptCount', { count: scriptCount }),
				'ratel-skill-link',
				() => this.toggleScripts(name),
				{
					id: scriptsId,
					'aria-expanded': this.openScripts === name ? 'true' : 'false',
					...(this.openScripts === name
						? { 'aria-controls': `ratel-skill-scripts-list-${name}` }
						: {}),
				},
			);
		}
		addMetaText(this.sourceLocation(skill));
		addMetaButton(tNow('modal.skillManage.viewFull'), 'ratel-skill-link', () => this.toggleDetails(name));

		if (builtinOld && entry) {
			main.createDiv({
				cls: 'ratel-skill-hint',
				text: `${tNow('skillStore.builtinOld.hint')} · ${tNow('skillStore.confirm.fieldVersion', { version: entry.version })}`,
			});
		}
		if (pending) {
			main.createDiv({
				cls: 'ratel-skill-hint',
				text:
					pending.reason === 'modified'
						? tNow('skillStore.pending.reason.modified')
						: tNow('skillStore.pending.reason.deleteFailed'),
			});
		}

		if (this.openScripts === name && view && scriptCount > 0) {
			this.renderScriptTrustList(main, view, `ratel-skill-scripts-list-${name}`);
		}
		if (this.openDetails === name) {
			const detail = main.createDiv({
				cls: 'ratel-skill-detail',
				attr: { id: `ratel-skill-detail-${name}` },
			});
			const pre = detail.createEl('pre', { cls: 'ratel-skill-fulltext' });
			pre.setText(skill.instructions);
		}
		if (this.rowError?.name === name) {
			main.createDiv({ cls: 'ratel-skill-store-error', text: this.errorText(this.rowError.error) });
		}

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		// 关键路径:被 vault 同名覆盖时该行不生效,开关隐藏,避免误以为能启停。
		if (!coveredByVault) {
			new ToggleComponent(actions)
				.setValue(this.plugin.skillRegistry.isEnabled(name))
				.onChange(async (value) => {
					// 关键路径:开关持久化到 settings.skillEnabled,禁用时 Registry 清 active。
					this.plugin.settings.skillEnabled[name] = value;
					this.plugin.skillRegistry.setEnabled(name, value);
					await this.plugin.saveSettings();
				});
		}

		if (coveredByVault) {
			// spec §7/§10.2:被覆盖项只保留「打开库内版本」与「卸载商店版」。
			this.addActionButton(actions, tNow('skillStore.action.openVaultVersion')).onClick(() => {
				void this.app.workspace.openLinkText(`${skill.dir}/SKILL.md`, '', false);
			});
			if (view) {
				this.addActionButton(actions, tNow('skillStore.action.uninstallStore'), { danger: true })
					.setDisabled(this.busy)
					.onClick(() => void this.uninstallEntry(view));
			}
		} else if (source === 'vault') {
			this.addActionButton(actions, tNow('modal.skillManage.edit')).onClick(() => {
				// 有 open-chat-note.ts 先例:UI 层直接 openLinkText(vault 相对路径)。
				void this.app.workspace.openLinkText(`${skill.dir}/SKILL.md`, '', false);
			});
			this.wireDeleteButton(
				this.addActionButton(actions, tNow('modal.skillManage.delete'), { danger: true }),
				name,
				async () => {
					await this.plugin.vault.trashFolder(skill.dir);
				},
			);
		} else if (source === 'global') {
			if (view && view.dirExists) {
				this.renderStoreManagedButtons(actions, view, entry);
			} else {
				this.addActionButton(actions, tNow('modal.skillManage.edit')).onClick(() => {
					this.openInSystem(skill.dir);
				});
				this.wireDeleteButton(
					this.addActionButton(actions, tNow('modal.skillManage.delete'), { danger: true }),
					name,
					async () => {
						await rm(skill.dir, { recursive: true, force: true });
					},
				);
			}
		}
		// builtin:无编辑/删除(升级幂等重写,编辑必被覆盖)— 元信息已注明只读。

		if (builtinOld && entry) {
			this.addActionButton(actions, tNow('skillStore.action.install'))
				.setDisabled(this.busy)
				.onClick(() => void this.installEntry(entry));
		}
	}

	/** 来源徽章:官方/推荐+未审核/个人/内置/内置旧版。 */
	private renderSourceTags(
		head: HTMLElement,
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
	): void {
		const source = skill.source;
		const isStoreManaged = source === 'global' && view !== undefined && view.dirExists;
		const builtinOld = source === 'builtin' && entry?.channel === 'official';
		// 索引不可用时退回托管清单里的 channel,避免把商店技能误标为「个人」。
		const channel = entry?.channel ?? view?.record.channel;
		if (builtinOld) {
			this.addTag(head, tNow('skillStore.badge.builtinOld'), 'is-legacy');
			return;
		}
		if (isStoreManaged && channel === 'recommended') {
			this.addTag(head, tNow('skillStore.badge.recommended'), 'is-recommend');
			this.addTag(head, tNow('skillStore.badge.unsigned'), 'is-unsigned');
			return;
		}
		if (isStoreManaged && channel === 'official') {
			this.addTag(head, tNow('skillStore.badge.official'), 'is-official');
			return;
		}
		if (source === 'vault' || source === 'global') {
			this.addTag(head, tNow('skillStore.badge.personal'), 'is-personal');
			return;
		}
		this.addTag(head, tNow('skillStore.badge.builtin'), 'is-builtin');
	}

	/** 商店托管项的更新/回滚/卸载按钮。 */
	private renderStoreManagedButtons(
		actions: HTMLElement,
		view: InstalledStoreView,
		entry: SkillIndexEntry | undefined,
	): void {
		const name = view.name;
		this.addActionButton(actions, tNow('skillStore.action.openDir')).onClick(() =>
			this.openInSystem(view.dir),
		);

		// 关键路径:被 vault 同名覆盖时不显示更新徽标,手动检查更新仍给按钮并附警告。
		const covered = this.plugin.skillRegistry.get(name)?.source === 'vault';
		if (entry && !covered) {
			if (view.drift) {
				this.addActionButton(actions, tNow('skillStore.action.reinstall'))
					.setDisabled(this.busy)
					.onClick(() => void this.installEntry(entry));
			} else if (view.update === 'update') {
				this.addActionButton(actions, tNow('skillStore.action.update', { version: entry.version }))
					.setDisabled(this.busy)
					.onClick(() => void this.installEntry(entry));
			} else if (view.update === 'localNewer') {
				this.addActionButton(actions, tNow('skillStore.action.downgrade', { version: entry.version }))
					.setDisabled(this.busy)
					.onClick(() => void this.installEntry(entry));
			}
		}
		if (view.canRollback && view.record.previous) {
			const previousVersion = view.record.previous.version;
			this.addActionButton(actions, tNow('skillStore.action.rollback', { version: previousVersion }))
				.setDisabled(this.busy)
				.onClick(() => void this.rollbackEntry(view));
		}
		this.addActionButton(actions, tNow('skillStore.action.uninstall'), { danger: true })
			.setDisabled(this.busy)
			.onClick(() => void this.uninstallEntry(view));
	}

	/** 脚本授权列表:显示真实托管脚本及其授权状态。 */
	private renderScriptTrustList(container: HTMLElement, view: InstalledStoreView, id: string): void {
		const list = container.createDiv({ cls: 'ratel-skill-store-script-list', attr: { id } });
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
				const revoke = line.createEl('button', {
					cls: 'ratel-skill-link',
					text: tNow('skillStore.action.revoke'),
				});
				revoke.onclick = async () => {
					this.plugin.settings.trustedScripts = this.plugin.settings.trustedScripts.filter(
						(id) => id !== scriptId,
					);
					await this.plugin.saveSettings();
					new Notice(tNow('skillStore.msg.revoked', { id: scriptId }));
					this.focusAfterRender = `ratel-skill-scripts-${view.name}`;
					this.renderBody();
				};
			}
		}
	}

	/** 渲染「清单有条目但不在 registry」的行。 */
	private renderOrphanRow(container: HTMLElement, view: InstalledStoreView): void {
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: view.name });
		this.addTag(
			head,
			view.dirExists ? tNow('skillStore.notInList') : tNow('skillStore.notOnDisk'),
			'is-muted',
		);
		main.createDiv({ cls: 'ratel-skill-desc', text: `v${view.record.version}` });

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		if (view.dirExists) {
			this.addActionButton(actions, tNow('skillStore.action.openDir')).onClick(() =>
				this.openInSystem(view.dir),
			);
		}
		this.addActionButton(actions, tNow('skillStore.action.cleanupEntry'))
			.setDisabled(this.busy)
			.onClick(() => void this.cleanupEntry(view.name));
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
		this.addTag(head, tNow('skillStore.badge.pendingCleanup'), 'is-muted');
		main.createDiv({ cls: 'ratel-skill-desc', text: reason });

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		this.addActionButton(actions, tNow('skillStore.action.openDir')).onClick(() =>
			this.openInSystem(item.dir),
		);
	}

	// ==================== 商店 Tab ====================

	private renderStorePanel(container: HTMLElement): void {
		const visibleEntries = this.indexResult?.index?.skills ?? [];
		this.renderGlobalBanners(container, new Set(visibleEntries.map((entry) => entry.name)));
		if (this.loadingStore) {
			container.createEl('p', { cls: 'ratel-skill-store-loading', text: tNow('skillStore.store.loading') });
			return;
		}
		const result = this.indexResult;
		if (!result || !result.index) {
			this.renderStoreError(container, result);
			return;
		}
		if (result.source === 'cache' && result.fetchedAt) {
			this.renderBanner(
				container,
				'muted',
				tNow('skillStore.store.cachedNote', { date: formatDate(result.fetchedAt) }),
				'',
			);
		}
		const entries = result.index.skills;
		if (entries.length === 0) {
			this.renderStoreEmpty(container);
			return;
		}
		for (const channel of ['official', 'recommended'] as const) {
			const items = entries.filter((entry) => entry.channel === channel);
			if (items.length === 0) continue;
			this.renderSectionHead(
				container,
				tNow(channel === 'official' ? 'skillStore.badge.official' : 'skillStore.badge.recommended'),
				channel === 'official'
					? tNow('skillStore.store.sectionOfficialNote')
					: tNow('skillStore.store.sectionRecommendNote'),
			);
			for (const entry of items) this.renderStoreRow(container, entry);
		}
	}

	/** 商店不可用:按 404/未发布、网络不可达、超时分别说明,并保留内置兜底与动作。 */
	private renderStoreError(container: HTMLElement, result: SkillIndexLoadResult | null): void {
		const copy = this.storeErrorCopy(result?.error);
		this.renderBanner(container, 'warn', copy.title, copy.desc);

		const builtins = this.plugin.skillRegistry
			.getAll()
			.filter((skill) => skill.source === 'builtin')
			.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
		if (builtins.length > 0) {
			this.renderSectionHead(
				container,
				tNow('skillStore.store.builtinFallback'),
				tNow('skillStore.store.builtinFallbackNote'),
			);
			for (const skill of builtins) this.renderBuiltinFallbackRow(container, skill);
		}

		const actions = container.createDiv({ cls: 'ratel-skill-panel-actions' });
		this.addActionButton(actions, tNow('skillStore.store.viewInstalled')).onClick(() =>
			this.switchTab('installed'),
		);
		this.addActionButton(actions, tNow('skillStore.store.retryStore')).onClick(() =>
			void this.loadStore(true),
		);
	}

	private renderBuiltinFallbackRow(container: HTMLElement, skill: Skill): void {
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: skill.manifest.name });
		this.addTag(head, tNow('skillStore.badge.builtin'), 'is-builtin');
		main.createDiv({ cls: 'ratel-skill-desc', text: skill.manifest.description });
		main.createDiv({
			cls: 'ratel-skill-meta',
			text: `${skill.manifest.version ? `v${skill.manifest.version} · ` : ''}${tNow('skillStore.location.builtin')}`,
		});

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		this.addActionButton(actions, tNow('skillStore.store.builtinOnlyAction')).setDisabled(true);
	}

	private renderStoreEmpty(container: HTMLElement): void {
		const empty = container.createDiv({ cls: 'ratel-skill-empty' });
		empty.createDiv({ cls: 'ratel-skill-empty-title', text: tNow('skillStore.store.empty') });
		empty.createDiv({ cls: 'ratel-skill-empty-desc', text: tNow('skillStore.store.emptyHint') });
		new ButtonComponent(empty)
			.setButtonText(tNow('skillStore.store.viewInstalled'))
			.setClass('ratel-skill-btn')
			.onClick(() => this.switchTab('installed'));
	}

	/** 渲染单个索引条目与安装按钮。 */
	private renderStoreRow(container: HTMLElement, entry: SkillIndexEntry): void {
		const view = this.storeViews.find((item) => item.name === entry.name);
		const coveredByVault = this.plugin.skillRegistry.get(entry.name)?.source === 'vault';
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-main' });
		const head = main.createDiv({ cls: 'ratel-skill-row-head' });
		head.createSpan({ cls: 'ratel-skill-name', text: entry.name });
		if (entry.channel === 'official') {
			this.addTag(head, tNow('skillStore.badge.official'), 'is-official');
		} else {
			this.addTag(head, tNow('skillStore.badge.recommended'), 'is-recommend');
			this.addTag(head, tNow('skillStore.badge.unsigned'), 'is-unsigned');
		}
		if (isPrereleaseVersion(entry.version)) {
			this.addTag(head, tNow('skillStore.badge.beta'), 'is-beta');
		}
		if (entry.status === 'removed') {
			this.addTag(head, tNow('skillStore.status.removed'), 'is-muted');
		} else if (entry.status === 'deprecated') {
			this.addTag(head, tNow('skillStore.status.deprecated'), 'is-muted');
		}
		if (coveredByVault) {
			this.addTag(head, tNow('skillStore.badge.shadowed'), 'is-warn');
		} else if (view?.dirExists) {
			if (view.update === 'update') {
				this.addTag(head, tNow('skillStore.badge.update', { version: entry.version }), 'is-update');
			} else if (view.drift) {
				this.addTag(head, tNow('skillStore.badge.drift'), 'is-warn');
			} else if (view.update === 'localNewer') {
				this.addTag(head, tNow('skillStore.store.localNewer'), 'is-muted');
			} else {
				this.addTag(head, tNow('skillStore.action.installed'), 'is-muted');
			}
		} else if (entry.status === 'active') {
			this.addTag(head, tNow('skillStore.status.notInstalled'), 'is-muted');
		}

		main.createDiv({ cls: 'ratel-skill-desc', text: this.localizedDescription(entry) });

		const meta = main.createDiv({ cls: 'ratel-skill-meta' });
		const parts = [
			`v${entry.version}`,
			entry.author?.name ? tNow('skillStore.store.author', { name: entry.author.name }) : '',
			entry.hasScripts ? tNow('skillStore.store.hasScripts') : '',
		].filter(Boolean);
		parts.forEach((part, index) => {
			if (index > 0) meta.createSpan({ cls: 'sep', text: '·' });
			meta.createSpan({ text: part });
		});

		const actions = row.createDiv({ cls: 'ratel-skill-actions' });
		const button = new ButtonComponent(actions).setClass('ratel-skill-btn');
		button.setDisabled(this.busy);
		if (this.busyName === entry.name) {
			button.setButtonText(tNow('skillStore.action.busy')).setDisabled(true);
		} else if (coveredByVault) {
			button.setButtonText(tNow('skillStore.badge.shadowed')).setDisabled(true);
		} else if (entry.status === 'removed') {
			button.setButtonText(tNow('skillStore.status.removed')).setDisabled(true);
		} else if (!isMinAppVersionSatisfied(entry, this.plugin.manifest.version)) {
			button
				.setButtonText(tNow('skillStore.error.appVersionTooLow', { version: entry.minAppVersion }))
				.setDisabled(true);
		} else if (view && view.dirExists) {
			if (view.drift) {
				button.setButtonText(tNow('skillStore.action.reinstall')).setCta();
			} else if (view.update === 'update') {
				button.setButtonText(tNow('skillStore.action.update', { version: entry.version })).setCta();
			} else if (view.update === 'localNewer') {
				button.setButtonText(tNow('skillStore.action.downgrade', { version: entry.version }));
			} else {
				button.setButtonText(tNow('skillStore.action.installed')).setDisabled(true);
			}
		} else {
			button.setButtonText(tNow('skillStore.action.install')).setCta();
		}
		button.onClick(() => void this.installEntry(entry));

		if (this.rowError?.name === entry.name) {
			main.createDiv({ cls: 'ratel-skill-store-error', text: this.errorText(this.rowError.error) });
		}
	}

	// ==================== 操作 ====================

	/** 清掉上一次全局动作的红字;有内容时立即重绘,避免旧横幅跨操作残留。 */
	private clearGlobalError(): void {
		if (!this.globalError) return;
		this.globalError = null;
		this.renderBody();
	}

	/**
	 * 打开确认弹窗期间占用忙态,防止双击/回车并发打开第二个确认。
	 *
	 * @param name - 忙态名(技能名或 '*')
	 * @param opener - 实际弹窗调用
	 */
	private async confirmPending(name: string, opener: () => Promise<boolean>): Promise<boolean> {
		this.pendingName = name;
		this.rowError = null;
		this.renderBody();
		try {
			return await opener();
		} finally {
			this.pendingName = null;
		}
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
		const confirmed = await this.confirmPending(entry.name, () =>
			showSkillInstallConfirmModal(this.app, {
				entry,
				currentVersion: view?.dirExists ? view.record.version : undefined,
				drift: view?.drift,
				coveredByVault,
				peersMissing,
			}),
		);
		if (!confirmed) {
			this.renderBody();
			return;
		}

		this.busyName = entry.name;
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
		const confirmed = await this.confirmPending(view.name, () =>
			showSkillRollbackConfirmModal(this.app, {
				name: view.name,
				from: view.record.version,
				to: previous.version,
			}),
		);
		if (!confirmed) {
			this.renderBody();
			return;
		}
		this.busyName = view.name;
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
		const confirmed = await this.confirmPending(view.name, () =>
			showSkillUninstallConfirmModal(this.app, {
				name: view.name,
				drift: view.drift,
			}),
		);
		if (!confirmed) {
			this.renderBody();
			return;
		}
		this.busyName = view.name;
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
		const confirmed = await this.confirmPending(name, () =>
			showSkillCleanupConfirmModal(this.app, { name }),
		);
		if (!confirmed) {
			this.renderBody();
			return;
		}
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
		if (this.busy) return;
		const confirmed = await this.confirmPending('*', () => showSkillRepairConfirmModal(this.app));
		if (!confirmed) {
			this.renderBody();
			return;
		}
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
			if (!this.indexResult?.index) {
				// 关键路径:检查更新失败要留下可见横幅,底栏按钮保持可重试。
				this.checkFailed = true;
				return;
			}
			this.checkFailed = false;
			const names = this.storeViews.map((view) => view.name);
			await this.plugin.skillInstaller.markChecked(names);
			new Notice(tNow('skillStore.msg.checked', { count: names.length }));
		});
	}

	/** 重新扫描技能目录(底栏动作)。 */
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

	// ==================== 文案与工具 ====================

	/** 按当前语言取索引条目的描述(缺失回落 description)。 */
	private localizedDescription(entry: SkillIndexEntry): string {
		const locale = get(langStore);
		return entry.descriptionI18n?.[locale] ?? entry.description;
	}

	/** 技能来源位置:内置随 main.js,global/vault 显示真实目录。 */
	private sourceLocation(skill: Skill): string {
		if (skill.source === 'builtin') return tNow('skillStore.location.builtin');
		const key = skill.source === 'global' ? 'skillStore.location.global' : 'skillStore.location.vault';
		return tNow(key, { path: skill.dir });
	}

	/** 创建行内文本按钮,统一 class 与危险色。 */
	private addActionButton(
		container: HTMLElement,
		text: string,
		options: { danger?: boolean } = {},
	): ButtonComponent {
		const button = new ButtonComponent(container).setButtonText(text).setClass('ratel-skill-btn');
		if (options.danger) {
			button.setDestructive();
			button.buttonEl.addClass('is-danger');
		}
		return button;
	}

	/** 添加徽章。 */
	private addTag(container: HTMLElement, text: string, cls: string): void {
		container.createSpan({ cls: `ratel-skill-tag ${cls}`, text });
	}

	/** 分区标题:大写小标题 + 说明 + 延伸线。 */
	private renderSectionHead(container: HTMLElement, title: string, note: string): void {
		const head = container.createDiv({ cls: 'ratel-skill-section-head' });
		head.createSpan({ cls: 'ratel-skill-section-title', text: title });
		head.createSpan({ cls: 'ratel-skill-section-note', text: note });
		head.createSpan({ cls: 'ratel-skill-section-line' });
	}

	/** 提示条:警示 / 弱化 / 强调三种左侧色条。 */
	private renderBanner(
		container: HTMLElement,
		tone: 'accent' | 'warn' | 'muted',
		title: string,
		desc: string,
	): HTMLElement {
		const cls =
			tone === 'warn'
				? 'ratel-skill-banner is-warn'
				: tone === 'muted'
					? 'ratel-skill-banner is-muted'
					: 'ratel-skill-banner';
		const banner = container.createDiv({ cls });
		const body = banner.createDiv({ cls: 'ratel-skill-banner-body' });
		body.createDiv({ cls: 'ratel-skill-banner-title', text: title });
		if (desc) body.createDiv({ cls: 'ratel-skill-banner-desc', text: desc });
		return banner;
	}

	/** 展开/收起脚本授权列表,重建后焦点回到脚本链接。 */
	private toggleScripts(name: string): void {
		this.openScripts = this.openScripts === name ? null : name;
		this.focusAfterRender = `ratel-skill-scripts-${name}`;
		this.renderBody();
	}

	/** 展开/收起全文(行内卡片)。 */
	private toggleDetails(name: string): void {
		this.openDetails = this.openDetails === name ? null : name;
		this.focusAfterRender = `ratel-skill-name-${name}`;
		this.renderBody();
	}

	/** 商店错误原因 → 标题/说明(商店错误态与检查更新失败共用)。 */
	private storeErrorCopy(
		error: SkillIndexLoadResult['error'] | undefined,
	): { title: string; desc: string } {
		if (error === 'notFound') {
			return {
				title: tNow('skillStore.store.notFoundTitle'),
				desc: tNow('skillStore.store.notFoundDesc'),
			};
		}
		if (error === 'timeout') {
			return {
				title: tNow('skillStore.store.timeoutTitle'),
				desc: tNow('skillStore.store.timeoutDesc'),
			};
		}
		return {
			title: tNow('skillStore.store.networkTitle'),
			desc: tNow('skillStore.store.networkDesc'),
		};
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
