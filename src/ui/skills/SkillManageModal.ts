/**
 * @file src/ui/skills/SkillManageModal.ts
 * @description 技能安装与管理 Modal — v2 单列 + Tab + 同一 Modal 内详情(S-SKILL-UX / S-SKILL-STORE §10)
 * @module ui/skills/SkillManageModal
 * @depends obsidian, node:fs/promises, node:path, ../../main, ../../i18n, ../../logging/dev-logger, ../../skills/store/*
 */

import { App, ButtonComponent, Modal, Notice, TFile, ToggleComponent } from 'obsidian';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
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

/** 已安装列表的分区键。 */
type InstalledGroup = 'personal' | 'official' | 'recommended' | 'builtin';

/** 详情文件条目(references / scripts 共用)。 */
interface SkillFileInfo {
	/** 相对技能目录的路径,如 references/flow.md */
	rel: string;
	/** 文件体积(字节);读取失败时为 null */
	size: number | null;
}

/** 详情文件清单。 */
interface SkillFiles {
	references: SkillFileInfo[];
	scripts: SkillFileInfo[];
}

/** ⋯ 菜单动作。 */
interface MenuAction {
	text: string;
	danger?: boolean;
	disabled?: boolean;
	/** 回调拿到按钮本身,供两击确认就地改文案。 */
	onClick: (button: ButtonComponent) => void;
}

/** 详情预览最多读取的字符数,避免巨型文件把 DOM 撑爆。 */
const PREVIEW_LIMIT = 64 * 1024;

/**
 * 是否应新建 Modal — 已有实例则 false。
 *
 * @param current - 插件持有的当前单例引用
 */
export function shouldCreateSkillManageModal(current: SkillManageModal | null): boolean {
	return current === null;
}

/**
 * 技能管理 Modal — v2 单列 + Tab,列表行点击进入同一 Modal 内详情(S-SKILL-STORE)。
 *
 * 设计要点:
 * - 默认「已安装」;按个人 / 官方 / 推荐 / 内置 / 孤儿 / 待清理分区,Tab 只计生效技能
 * - 行卡片压成三层:名称+来源徽标+开关 / 单行截断描述 / 版本·激活·使用次数
 * - 个人操作收进 ⋯ 菜单;内置来源只在分区头出现一次
 * - 行点击进入详情,隐藏 Tab 与底栏,不叠第二层 Modal;返回后焦点回到原行
 * - 详情说明用只读纯文本渲染,原始 HTML 不当标签解析,也不执行任何脚本
 * - 安装/更新/卸载/回滚全部走 SkillInstaller 的事务接口,界面只在成功后刷新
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
	/** 当前 Tab,默认已安装 */
	private activeTab: SkillTab = 'installed';
	/** 详情中的技能名(null=列表视图) */
	private detailName: string | null = null;
	/** 详情文件清单(null=读取中) */
	private detailFiles: SkillFiles | null = null;
	/** 文件清单属于哪个技能(防止异步回填错行) */
	private detailFilesFor: string | null = null;
	/** 详情正文滚动位置(重建后恢复) */
	private detailScrollTop = 0;
	/** 已展开预览的文件相对路径 */
	private previewRel: string | null = null;
	/** 预览文本(null=尚未读到) */
	private previewText: string | null = null;
	/** 正在读取预览的文件 */
	private loadingPreviewRel: string | null = null;
	/** 预览读取失败文案 */
	private previewError: string | null = null;
	/** 当前展开的 ⋯ 菜单键(null=全部收起) */
	private menuFor: string | null = null;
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
		this.modalEl.classList.remove('is-detail');
		this.modalEl.addEventListener('keydown', (event) => {
			// 菜单展开时 Esc 只收菜单,不关整个 Modal。
			if (event.key !== 'Escape' || !this.menuFor) return;
			event.stopPropagation();
			this.menuFor = null;
			this.renderBody();
		});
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
		if (this.detailName && !this.findSkill(this.detailName)) this.detailName = null;
		const inDetail = this.detailName !== null;
		this.modalEl.classList.toggle('is-detail', inDetail);
		if (inDetail) {
			this.renderDetail(this.contentEl, this.findSkill(this.detailName!)!);
		} else {
			this.renderTabs();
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
		}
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
			const skills = this.plugin.skillRegistry.getAll();
			const enabled = skills.filter((skill) =>
				this.plugin.skillRegistry.isEnabled(skill.manifest.name),
			).length;
			subtitle = tNow('skillStore.subtitle', { count: skills.length, enabled });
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
			text: tNow('skillStore.foot.hintLabel'),
		});
		const actions = this.footerEl.createDiv({ cls: 'ratel-skill-foot-actions' });
		this.checkButton = this.createButton(actions, tNow('skillStore.store.checkUpdates'), 'ghost');
		this.checkButton.onClick(() => void this.checkUpdates());
		this.rescanButton = this.createButton(actions, tNow('modal.skillManage.reload'), 'ghost');
		this.rescanButton.onClick(() => void this.rescanSkills());
	}

	private updateFooter(): void {
		// 底栏文案随语言设置刷新,不只初始化一次。
		this.footerHintEl?.setText(tNow('skillStore.foot.hintLabel'));
		// 关键路径:目录路径只做 tooltip,不常驻底栏。
		const hint = tNow('skillStore.foot.hint');
		this.footerHintEl?.setAttribute('title', hint);
		this.footerHintEl?.setAttribute('aria-label', hint);
		this.checkButton?.setButtonText(tNow('skillStore.store.checkUpdates'));
		this.rescanButton?.setButtonText(tNow('modal.skillManage.reload'));
		// 关键路径:检查更新失败时仍保持可点,避免离线状态无法重试。
		this.checkButton?.setDisabled(this.busy || this.loadingStore);
		this.rescanButton?.setDisabled(this.busy);
	}

	/** 创建统一 30px 按钮(primary / secondary / ghost)。 */
	private createButton(
		container: HTMLElement,
		text: string,
		tone: 'primary' | 'secondary' | 'ghost' = 'secondary',
	): ButtonComponent {
		const button = new ButtonComponent(container).setButtonText(text).setClass('ratel-skill-btn');
		if (tone === 'primary') {
			button.buttonEl.addClass('is-primary');
		} else if (tone === 'ghost') {
			button.buttonEl.addClass('is-ghost');
		}
		return button;
	}

	// ==================== Tab ====================

	private renderTabs(): void {
		const tabs = this.contentEl.createDiv({
			cls: 'ratel-skill-tabs',
			attr: { role: 'tablist', 'aria-label': tNow('skillStore.tab.listLabel') },
		});
		this.createTab(tabs, 'installed', tNow('skillStore.tab.installed'), this.plugin.skillRegistry.getAll().length);
		this.createTab(tabs, 'store', tNow('skillStore.tab.store'), null);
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
		this.detailName = null;
		this.menuFor = null;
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

	// ==================== 详情(同一 Modal 内) ====================

	/** 行点击进入详情:不新建 Modal,Tab 与底栏由 is-detail 隐藏。 */
	private openDetail(name: string): void {
		if (this.detailName === name || !this.findSkill(name)) return;
		this.detailName = name;
		this.menuFor = null;
		this.detailFiles = null;
		this.detailFilesFor = null;
		this.detailScrollTop = 0;
		this.previewRel = null;
		this.previewText = null;
		this.loadingPreviewRel = null;
		this.previewError = null;
		this.focusAfterRender = 'ratel-skill-back';
		this.renderBody();
		void this.loadDetailFiles(name);
	}

	/** 返回列表:Tab 不变,焦点回到进入详情的那一行。 */
	private closeDetail(): void {
		const name = this.detailName;
		if (!name) return;
		this.detailName = null;
		this.menuFor = null;
		this.detailFiles = null;
		this.detailFilesFor = null;
		this.previewRel = null;
		this.previewText = null;
		this.loadingPreviewRel = null;
		this.previewError = null;
		this.focusAfterRender =
			this.activeTab === 'store' ? `ratel-skill-store-row-${name}` : `ratel-skill-row-${name}`;
		this.renderBody();
	}

	/**
	 * 渲染详情:顶部 56px 身份栏 + 说明 / 文件 / 元数据三块。
	 *
	 * @param container - contentEl
	 * @param skill - 当前技能
	 */
	private renderDetail(container: HTMLElement, skill: Skill): void {
		const name = skill.manifest.name;
		const view = this.storeViews.find((item) => item.name === name);
		const entry = (this.indexResult?.index?.skills ?? []).find((item) => item.name === name);
		const pending = this.plugin.builtinRetirement.retained.find((item) => item.name === name);
		const coveredByVault = this.isCoveredByVault(skill, view);

		const viewEl = container.createDiv({ cls: 'ratel-skill-detail-view' });
		const head = viewEl.createDiv({ cls: 'ratel-skill-detail-head' });
		const back = head.createEl('button', {
			cls: 'ratel-skill-icon-btn ratel-skill-back',
			text: '←',
			attr: { id: 'ratel-skill-back', 'aria-label': tNow('skillStore.detail.back') },
		});
		back.onclick = () => this.closeDetail();

		this.renderSourceTags(head, skill, view, entry, true);
		const titleBlock = head.createDiv({ cls: 'ratel-skill-detail-title-block' });
		titleBlock.createDiv({ cls: 'ratel-skill-detail-title', text: name });
		titleBlock.createDiv({
			cls: 'ratel-skill-detail-sub',
			text: this.detailSourceLine(skill, view),
		});
		head.createDiv({ cls: 'ratel-skill-row-spacer' });
		const actions = this.buildActions(skill, view, entry, pending);
		// 详情 ⋯ 始终保留「复制路径」,承接元数据里移除的完整路径。
		if (!actions.some((action) => action.text === tNow('skillStore.detail.copyPath'))) {
			actions.push({
				text: tNow('skillStore.detail.copyPath'),
				onClick: () => {
					this.menuFor = null;
					this.copySkillPath(skill);
				},
			});
		}
		this.renderRowMenu(
			head,
			`detail:${name}`,
			`ratel-skill-detail-menu-${name}`,
			actions,
			tNow('skillStore.menu.label'),
		);
		if (!coveredByVault) this.renderToggle(head, name);

		const body = viewEl.createDiv({ cls: 'ratel-skill-detail-body' });
		body.onscroll = () => {
			this.detailScrollTop = body.scrollTop;
		};
		this.renderInstructions(body, skill);
		this.renderFiles(body, skill);
		this.renderMetadata(body, skill, view, entry, pending);
		body.scrollTop = this.detailScrollTop;
	}

	/** 说明区:只读 Markdown 子集,原始 HTML 一律当文本。 */
	private renderInstructions(container: HTMLElement, skill: Skill): void {
		const section = container.createDiv({ cls: 'ratel-skill-detail-section' });
		const head = section.createDiv({ cls: 'ratel-skill-detail-section-head' });
		head.createSpan({ cls: 'ratel-skill-detail-section-title', text: tNow('skillStore.detail.instructions') });
		head.createSpan({ cls: 'ratel-skill-detail-note', text: tNow('skillStore.detail.instructionsNote') });
		const md = section.createDiv({ cls: 'ratel-skill-md' });
		if (skill.instructions.trim()) {
			this.renderMarkdown(md, skill.instructions);
		} else {
			md.createDiv({ cls: 'ratel-skill-detail-empty', text: tNow('skillStore.detail.emptyInstructions') });
		}
	}

	/** 文件区:references 只读预览,scripts 只列不跑。 */
	private renderFiles(container: HTMLElement, skill: Skill): void {
		const name = skill.manifest.name;
		const section = container.createDiv({ cls: 'ratel-skill-detail-section' });
		const head = section.createDiv({ cls: 'ratel-skill-detail-section-head' });
		head.createSpan({ cls: 'ratel-skill-detail-section-title', text: tNow('skillStore.detail.files') });
		head.createSpan({ cls: 'ratel-skill-detail-note', text: tNow('skillStore.detail.filesNote') });

		if (!this.detailFiles || this.detailFilesFor !== name) {
			section.createDiv({ cls: 'ratel-skill-detail-empty', text: tNow('skillStore.detail.loadingFiles') });
			return;
		}
		this.renderFileGroup(section, 'references', this.detailFiles.references, skill);
		this.renderFileGroup(section, 'scripts', this.detailFiles.scripts, skill);
	}

	private renderFileGroup(
		container: HTMLElement,
		group: 'references' | 'scripts',
		files: SkillFileInfo[],
		skill: Skill,
	): void {
		const wrapper = container.createDiv({ cls: 'ratel-skill-file-group' });
		const head = wrapper.createDiv({ cls: 'ratel-skill-file-group-head' });
		head.createSpan({
			text:
				group === 'references'
					? tNow('skillStore.detail.references')
					: tNow('skillStore.detail.scripts'),
		});
		head.createSpan({ cls: 'ratel-skill-file-group-count', text: String(files.length) });
		if (group === 'scripts') {
			head.createSpan({ cls: 'ratel-skill-detail-note', text: tNow('skillStore.detail.scriptsNote') });
		}
		if (files.length === 0) {
			wrapper.createDiv({
				cls: 'ratel-skill-detail-empty',
				text:
					group === 'references'
						? tNow('skillStore.detail.emptyReferences')
						: tNow('skillStore.detail.emptyScripts'),
			});
			return;
		}
		for (const file of files) {
			const row = wrapper.createDiv({
				cls: `ratel-skill-file-row${group === 'references' ? ' is-link' : ''}`,
			});
			row.createSpan({ cls: 'ratel-skill-file-name', text: file.rel });
			const size = formatSize(file.size);
			if (size) row.createSpan({ cls: 'ratel-skill-file-size', text: size });
			if (group === 'references') {
				row.createSpan({
					cls: 'ratel-skill-file-tag is-readonly',
					text: tNow('skillStore.detail.fileReadonly'),
				});
				row.tabIndex = 0;
				row.onclick = () => void this.togglePreview(skill, file);
				row.onkeydown = (event: KeyboardEvent) => {
					if (event.key !== 'Enter' && event.key !== ' ') return;
					event.preventDefault();
					void this.togglePreview(skill, file);
				};
			} else {
				const trusted = this.isScriptTrusted(skill.manifest.name, file.rel);
				row.createSpan({
					cls: `ratel-skill-file-tag${trusted ? '' : ' is-exec'}`,
					text: trusted
						? tNow('skillStore.detail.fileTrusted')
						: tNow('skillStore.detail.fileExec'),
				});
				if (trusted) {
					const revoke = row.createEl('button', {
						cls: 'ratel-skill-text-btn',
						text: tNow('skillStore.action.revoke'),
					});
					revoke.onclick = (event) => {
						event.stopPropagation();
						void this.revokeScript(skill.manifest.name, file.rel);
					};
				}
			}
			if (group === 'references' && this.previewRel === file.rel) {
				this.renderPreview(wrapper);
			}
		}
	}

	/** 文件预览:只读文本,Markdown 走安全子集渲染。 */
	private renderPreview(container: HTMLElement): void {
		const preview = container.createDiv({ cls: 'ratel-skill-file-preview' });
		if (this.loadingPreviewRel === this.previewRel) {
			preview.createDiv({ cls: 'ratel-skill-detail-empty', text: tNow('skillStore.detail.previewLoading') });
			return;
		}
		if (this.previewError) {
			preview.createDiv({ cls: 'ratel-skill-detail-empty', text: this.previewError });
			return;
		}
		if (this.previewText === null) return;
		const isMarkdown = (this.previewRel ?? '').toLowerCase().endsWith('.md');
		if (isMarkdown) {
			const md = preview.createDiv({ cls: 'ratel-skill-md' });
			this.renderMarkdown(md, this.previewText);
		} else {
			preview.createEl('pre', { text: this.previewText });
		}
	}

	/** 元数据区:来源 / 版本 / 激活 / 使用次数 / 更新策略 / warnings(后三项按需显示)。 */
	private renderMetadata(
		container: HTMLElement,
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
		pending: { name: string; reason: 'modified' | 'deleteFailed'; dir: string } | undefined,
	): void {
		const section = container.createDiv({ cls: 'ratel-skill-detail-section' });
		const head = section.createDiv({ cls: 'ratel-skill-meta-head' });
		head.createSpan({ cls: 'ratel-skill-detail-section-title', text: tNow('skillStore.detail.metadata') });
		// 关键路径:builtin 无磁盘目录,不提供「在文件中打开」。
		if (skill.source !== 'builtin') {
			const open = this.createButton(head, tNow('skillStore.detail.openInFiles'), 'secondary');
			open.onClick(() => this.openSkillInFile(skill));
		}
		const dl = section.createEl('dl', { cls: 'ratel-skill-meta-grid' });
		const add = (label: string, value: string, warn = false): void => {
			dl.createEl('dt', { text: label });
			const dd = dl.createEl('dd', { cls: warn ? 'is-warn' : undefined });
			dd.setText(value);
		};
		const version = this.skillVersion(skill, view);
		// 关键路径:完整路径移出元数据,统一收进 ⋯ 的「复制路径」,避免低频信息占版面。
		add(tNow('skillStore.detail.fieldSource'), this.sourceLabel(skill));
		add(tNow('skillStore.detail.fieldVersion'), version ? `v${version}` : tNow('skillStore.detail.unknown'));
		add(
			tNow('skillStore.detail.fieldActivation'),
			skill.manifest.activation === 'manual'
				? tNow('skillStore.activation.manual')
				: tNow('skillStore.activation.auto'),
		);
		const usage = this.plugin.usageStats.getAll().skills[skill.manifest.name] ?? 0;
		if (usage > 0) add(tNow('skillStore.detail.fieldUsage'), String(usage));
		// 更新策略只对商店的官方/推荐渠道有意义。
		const policy = this.updatePolicy(skill, view, entry);
		if (policy) add(tNow('skillStore.detail.fieldPolicy'), policy);
		const warnings = this.detailWarnings(skill, view, entry, pending);
		if (warnings.length > 0) {
			add(tNow('skillStore.detail.fieldWarnings'), warnings.join('；'), true);
		}
	}

	/** 详情来源行:如 `vault · 库内 · v0.1.0`。 */
	private detailSourceLine(skill: Skill, view: InstalledStoreView | undefined): string {
		const version = this.skillVersion(skill, view);
		const source = this.sourceLabel(skill);
		return version ? `${source} · v${version}` : source;
	}

	private sourceLabel(skill: Skill): string {
		switch (skill.source) {
			case 'vault':
				return tNow('skillStore.source.vault');
			case 'global':
				return tNow('skillStore.source.global');
			default:
				return tNow('skillStore.source.builtin');
		}
	}

	/** 版本优先取商店托管清单,手动技能回落到 manifest.version。 */
	private skillVersion(skill: Skill, view: InstalledStoreView | undefined): string | undefined {
		const storeManaged = skill.source === 'global' && view?.dirExists;
		return storeManaged ? view?.record.version : skill.manifest.version;
	}

	/** 更新策略文案 — 只对商店官方/推荐渠道展示,其余来源隐藏。 */
	private updatePolicy(
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
	): string | null {
		if (skill.source !== 'global' || !view?.dirExists) return null;
		const channel = entry?.channel ?? view.record.channel;
		if (channel === 'official') return tNow('skillStore.detail.policyStore');
		if (channel === 'recommended') return tNow('skillStore.detail.policyRecommended');
		return null;
	}

	/** 详情 warnings:把已有状态折算成用户可读条目。 */
	private detailWarnings(
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
		pending: { reason: 'modified' | 'deleteFailed' } | undefined,
	): string[] {
		const warnings: string[] = [];
		if (view?.drift && skill.source === 'global') warnings.push(tNow('skillStore.detail.warningDrift'));
		if (this.isCoveredByVault(skill, view)) warnings.push(tNow('skillStore.detail.warningShadowed'));
		if (pending) {
			warnings.push(
				pending.reason === 'modified'
					? tNow('skillStore.pending.reason.modified')
					: tNow('skillStore.pending.reason.deleteFailed'),
			);
		}
		if (entry?.status === 'removed') warnings.push(tNow('skillStore.detail.warningRemoved'));
		else if (entry?.status === 'deprecated') warnings.push(tNow('skillStore.detail.warningDeprecated'));
		if (entry?.channel === 'recommended') warnings.push(tNow('skillStore.detail.warningUnsigned'));
		const scripts = view?.dirExists ? Object.keys(view.record.scripts) : [];
		if (scripts.some((rel) => !this.isScriptTrusted(skill.manifest.name, rel))) {
			warnings.push(tNow('skillStore.detail.warningScripts'));
		}
		return warnings;
	}

	/** 在 Obsidian / 系统文件管理器中打开技能文件或目录。 */
	private openSkillInFile(skill: Skill): void {
		if (skill.source === 'vault') {
			this.openVaultSkillFile(skill);
			return;
		}
		this.openInSystem(skill.dir);
	}

	/**
	 * vault 技能:必须打开真实 TFile,不能把目录路径交给 openLinkText。
	 *
	 * 关键路径:openLinkText 会把不存在的路径当新笔记创建,目录已存在时报
	 * 「Folder already exists」;这里先查 TFile,缺失时提示并给出可复制路径。
	 */
	private openVaultSkillFile(skill: Skill): void {
		const target = `${skill.dir.replace(/\/+$/, '')}/SKILL.md`;
		const file = this.app.vault.getAbstractFileByPath(target);
		if (!(file instanceof TFile)) {
			devLogger.warn('skill', `找不到技能文件: ${target}`);
			this.notifyWithCopy(tNow('skillStore.detail.fileMissing', { path: target }), target);
			return;
		}
		void this.app.workspace
			.getLeaf(false)
			.openFile(file)
			.catch((err) => {
				devLogger.warn('skill', `打开技能文件失败: ${target}`, err);
				this.notifyWithCopy(tNow('modal.skillManage.editHint', { path: target }), target);
			});
	}

	private isCoveredByVault(skill: Skill, view: InstalledStoreView | undefined): boolean {
		return skill.source === 'vault' && view !== undefined;
	}

	/** 复制技能目录(builtin 为打包目录),失败时退回路径提示。 */
	private copySkillPath(skill: Skill): void {
		this.copyText(skill.dir);
	}

	/** 复制文本;剪贴板不可用时用 Notice 展示路径。 */
	private copyText(text: string): void {
		const clipboard = navigator.clipboard as Clipboard | undefined;
		if (!clipboard) {
			new Notice(tNow('modal.skillManage.editHint', { path: text }));
			return;
		}
		void clipboard.writeText(text).then(
			() => new Notice(tNow('skillStore.detail.copied')),
			() => new Notice(tNow('modal.skillManage.editHint', { path: text })),
		);
	}

	/** 带「复制路径」按钮的 Notice — 系统打开失败时的降级出口。 */
	private notifyWithCopy(message: string, pathText: string): void {
		const notice = new Notice(message, 8000);
		const button = notice.messageEl.createEl('button', {
			cls: 'ratel-skill-text-btn',
			text: tNow('skillStore.detail.copyPath'),
		});
		button.onclick = (event) => {
			event.stopPropagation();
			this.copyText(pathText);
			notice.hide();
		};
	}

	private isScriptTrusted(name: string, rel: string): boolean {
		return this.plugin.settings.trustedScripts.includes(`${name}/${rel}`);
	}

	private async revokeScript(name: string, rel: string): Promise<void> {
		const scriptId = `${name}/${rel}`;
		this.plugin.settings.trustedScripts = this.plugin.settings.trustedScripts.filter((id) => id !== scriptId);
		await this.plugin.saveSettings();
		new Notice(tNow('skillStore.msg.revoked', { id: scriptId }));
		const detail = this.detailName;
		this.focusAfterRender = detail ? 'ratel-skill-back' : null;
		this.renderBody();
	}

	// ==================== 文件读取与预览 ====================

	/** 读取详情文件清单;失败按空列表处理,不阻塞详情。 */
	private async loadDetailFiles(name: string): Promise<void> {
		const skill = this.findSkill(name);
		if (!skill) return;
		const view = this.storeViews.find((item) => item.name === name);
		const files = await this.listSkillFiles(skill, view);
		if (this.detailName !== name) return;
		this.detailFiles = files;
		this.detailFilesFor = name;
		this.renderBody();
	}

	/**
	 * 列出 references / scripts。
	 *
	 * - vault:走 VaultPort(相对路径)
	 * - global / builtin:走 node:fs(绝对路径)
	 * - 商店托管:磁盘列不到时回落到托管清单,避免界面伪造文件
	 */
	private async listSkillFiles(skill: Skill, view: InstalledStoreView | undefined): Promise<SkillFiles> {
		const references: SkillFileInfo[] = [];
		const scripts: SkillFileInfo[] = [];
		for (const group of ['references', 'scripts'] as const) {
			const target = group === 'references' ? references : scripts;
			await this.collectFiles(skill, group, target);
		}
		if (view?.dirExists) {
			// 关键路径:托管清单是安装时写入的可信清单,磁盘读失败时仍可展示名称。
			for (const rel of Object.keys(view.record.files).sort()) {
				if (rel.startsWith('references/') && !references.some((file) => file.rel === rel)) {
					references.push({ rel, size: null });
				}
			}
			for (const rel of Object.keys(view.record.scripts).sort()) {
				if (!scripts.some((file) => file.rel === rel)) finalPush(scripts, rel);
			}
		}
		references.sort((a, b) => a.rel.localeCompare(b.rel));
		scripts.sort((a, b) => a.rel.localeCompare(b.rel));
		return { references, scripts };
	}

	private async collectFiles(
		skill: Skill,
		group: 'references' | 'scripts',
		target: SkillFileInfo[],
	): Promise<void> {
		try {
			if (skill.source === 'vault') {
				const root = skill.dir.replace(/\/+$/, '');
				const listed = await this.plugin.vault.listFiles(`${root}/${group}`);
				for (const full of listed.files) {
					const rel = `${group}/${full.split('/').pop() ?? full}`;
					target.push({ rel, size: this.plugin.vault.stat(full)?.size ?? null });
				}
				return;
			}
			const dir = path.join(skill.dir, group);
			const entries = await readdir(dir, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isFile()) continue;
				const full = path.join(dir, entry.name);
				let size: number | null = null;
				try {
					size = (await stat(full)).size;
				} catch {
					size = null;
				}
				target.push({ rel: `${group}/${entry.name}`, size });
			}
		} catch (err) {
			// 目录不存在是常态(技能可以没有 references/scripts)。
			devLogger.debug('skill', `读取技能文件目录失败: ${group}`, err);
		}
	}

	/** 展开/收起 references 预览(只读,不执行任何脚本)。 */
	private async togglePreview(skill: Skill, file: SkillFileInfo): Promise<void> {
		if (this.previewRel === file.rel) {
			this.previewRel = null;
			this.previewText = null;
			this.previewError = null;
			this.renderBody();
			return;
		}
		const name = this.detailName;
		this.previewRel = file.rel;
		this.previewText = null;
		this.previewError = null;
		this.loadingPreviewRel = file.rel;
		this.renderBody();
		try {
			const text = await this.readSkillFile(skill, file.rel);
			if (this.detailName !== name || this.previewRel !== file.rel) return;
			this.previewText = text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}\n${tNow('skillStore.detail.previewTruncated')}` : text;
		} catch (err) {
			if (this.detailName !== name || this.previewRel !== file.rel) return;
			devLogger.warn('skill', `读取技能文件失败: ${file.rel}`, err);
			this.previewError = tNow('skillStore.detail.previewFailed');
		} finally {
			if (this.detailName === name && this.previewRel === file.rel) {
				this.loadingPreviewRel = null;
				this.renderBody();
			}
		}
	}

	private async readSkillFile(skill: Skill, rel: string): Promise<string> {
		if (!rel.startsWith('references/') || rel.includes('..')) {
			throw new Error('invalid reference path');
		}
		if (skill.source === 'vault') {
			return this.plugin.vault.readFile(`${skill.dir.replace(/\/+$/, '')}/${rel}`);
		}
		return readFile(path.join(skill.dir, rel), 'utf8');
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

		const grouped: Record<InstalledGroup, Skill[]> = {
			personal: [],
			official: [],
			recommended: [],
			builtin: [],
		};
		for (const skill of skills) {
			const view = viewsByName.get(skill.manifest.name);
			const entry = entriesByName.get(skill.manifest.name);
			grouped[this.installedGroup(skill, view, entry)].push(skill);
		}
		for (const group of ['personal', 'official', 'recommended', 'builtin'] as const) {
			const items = grouped[group];
			if (items.length === 0) continue;
			this.renderSectionHead(
				container,
				tNow(`skillStore.badge.${group}`),
				group === 'builtin' ? tNow('skillStore.installed.builtinBadge') : undefined,
			);
			for (const skill of items) {
				this.renderSkillRow(
					container,
					skill,
					viewsByName.get(skill.manifest.name),
					entriesByName.get(skill.manifest.name),
					pendingByName.get(skill.manifest.name),
				);
			}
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

	/** 分区归属:商店官方/推荐单独成区,其余非内置归「个人」。 */
	private installedGroup(
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
	): InstalledGroup {
		if (skill.source === 'builtin') return 'builtin';
		if (skill.source === 'global' && view?.dirExists) {
			const channel = entry?.channel ?? view.record.channel;
			if (channel === 'official') return 'official';
			if (channel === 'recommended') return 'recommended';
		}
		return 'personal';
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
		const goStore = this.createButton(empty, tNow('skillStore.installed.goStore'), 'primary');
		goStore.onClick(() => this.switchTab('store'));
	}

	/**
	 * 渲染单个已生效技能行 — 三层:名称+徽标+开关 / 截断描述 / 元信息。
	 *
	 * @param container - 已安装 Tab 容器
	 * @param skill - 合并后生效的 skill
	 * @param view - 商店托管视图(手动技能为 undefined)
	 * @param entry - 索引条目(商店有该技能时)
	 * @param pending - 合并进来的待清理标记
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
		const coveredByVault = this.isCoveredByVault(skill, view);
		const builtinOld = source === 'builtin' && entry?.channel === 'official';
		const version = this.skillVersion(skill, view);

		const row = container.createDiv({
			cls: 'ratel-skill-row',
			attr: {
				id: `ratel-skill-row-${name}`,
				role: 'button',
				tabindex: '0',
				'aria-label': tNow('skillStore.row.openLabel', { name }),
			},
		});
		row.onclick = () => this.openDetail(name);
		row.onkeydown = (event: KeyboardEvent) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			this.openDetail(name);
		};

		const main = row.createDiv({ cls: 'ratel-skill-row-main' });
		const top = main.createDiv({ cls: 'ratel-skill-row-top' });
		// 关键路径:内置来源只在分区头出现一次,行内不再重复「内置」徽标。
		top.createSpan({ cls: 'ratel-skill-name', text: name });
		if (source !== 'builtin') this.renderSourceTags(top, skill, view, entry, false);
		if (view?.update === 'removed') this.addTag(top, tNow('skillStore.status.removed'), 'is-muted');
		if (view?.update === 'deprecated') this.addTag(top, tNow('skillStore.status.deprecated'), 'is-muted');
		if (builtinOld) this.addTag(top, tNow('skillStore.badge.builtinOld'), 'is-legacy');
		if (view?.update === 'update' && entry && !coveredByVault) {
			this.addTag(top, tNow('skillStore.badge.update', { version: entry.version }), 'is-update');
		}
		if (view?.drift && isStoreManaged) this.addTag(top, tNow('skillStore.badge.drift'), 'is-warn');
		if (coveredByVault) this.addTag(top, tNow('skillStore.badge.shadowed'), 'is-warn');
		if (pending) this.addTag(top, tNow('skillStore.badge.pendingCleanup'), 'is-muted');

		top.createDiv({ cls: 'ratel-skill-row-spacer' });
		this.renderRowMenu(
			top,
			`row:${name}`,
			`ratel-skill-row-menu-${name}`,
			this.buildActions(skill, view, entry, pending),
			tNow('skillStore.menu.label'),
		);
		// 关键路径:被 vault 同名覆盖时该行不生效,开关隐藏,避免误以为能启停。
		if (!coveredByVault) this.renderToggle(top, name);

		main.createDiv({ cls: 'ratel-skill-desc', text: skill.manifest.description });

		const meta = main.createDiv({ cls: 'ratel-skill-meta' });
		const parts = [
			version ? `v${version}` : '',
			skill.manifest.activation === 'manual'
				? tNow('skillStore.activation.manual')
				: tNow('skillStore.activation.auto'),
			tNow('modal.skillManage.usedTimes', { count: usedCount }),
		].filter(Boolean);
		parts.forEach((part, index) => {
			if (index > 0) meta.createSpan({ cls: 'sep', text: '·' });
			meta.createSpan({ text: part });
		});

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
		if (this.rowError?.name === name) {
			main.createDiv({ cls: 'ratel-skill-store-error', text: this.errorText(this.rowError.error) });
		}
	}

	/** 来源徽章:官方/推荐+未审核/个人/内置(详情才显示内置)。 */
	private renderSourceTags(
		head: HTMLElement,
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
		includeBuiltin: boolean,
	): void {
		const source = skill.source;
		const isStoreManaged = source === 'global' && view !== undefined && view.dirExists;
		// 索引不可用时退回托管清单里的 channel,避免把商店技能误标为「个人」。
		const channel = entry?.channel ?? view?.record.channel;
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
		if (includeBuiltin) this.addTag(head, tNow('skillStore.badge.builtin'), 'is-builtin');
	}

	/** 按来源组装 ⋯ 菜单动作;空数组时不渲染菜单。 */
	private buildActions(
		skill: Skill,
		view: InstalledStoreView | undefined,
		entry: SkillIndexEntry | undefined,
		pending?: { name: string; reason: 'modified' | 'deleteFailed'; dir: string },
	): MenuAction[] {
		const name = skill.manifest.name;
		const actions: MenuAction[] = [];
		if (this.isCoveredByVault(skill, view) && view) {
			// spec §7/§10.2:被覆盖项只保留「打开库内版本」与「卸载商店版」。
			actions.push({
				text: tNow('skillStore.action.openVaultVersion'),
				onClick: () => {
					this.menuFor = null;
					this.openVaultSkillFile(skill);
				},
			});
			actions.push({
				text: tNow('skillStore.action.uninstallStore'),
				danger: true,
				onClick: () => void this.uninstallEntry(view),
			});
			return actions;
		}
		if (skill.source === 'vault') {
			actions.push({
				text: tNow('modal.skillManage.edit'),
				onClick: () => {
					this.menuFor = null;
					this.openVaultSkillFile(skill);
				},
			});
			actions.push({
				text: tNow('modal.skillManage.delete'),
				danger: true,
				onClick: (button) => this.confirmDelete(name, button, async () => {
					await this.plugin.vault.trashFolder(skill.dir);
				}),
			});
			return actions;
		}
		if (skill.source === 'global') {
			if (view && view.dirExists) {
				actions.push({
					text: tNow('skillStore.action.openDir'),
					onClick: () => {
						this.menuFor = null;
						this.openInSystem(view.dir);
					},
				});
				if (entry && !this.isCoveredByVault(skill, view)) {
					if (view.drift) {
						actions.push({
							text: tNow('skillStore.action.reinstall'),
							disabled: this.busy,
							onClick: () => void this.installEntry(entry),
						});
					} else if (view.update === 'update') {
						actions.push({
							text: tNow('skillStore.action.update', { version: entry.version }),
							disabled: this.busy,
							onClick: () => void this.installEntry(entry),
						});
					} else if (view.update === 'localNewer') {
						actions.push({
							text: tNow('skillStore.action.downgrade', { version: entry.version }),
							disabled: this.busy,
							onClick: () => void this.installEntry(entry),
						});
					}
				}
				if (view.canRollback && view.record.previous) {
					const previousVersion = view.record.previous.version;
					actions.push({
						text: tNow('skillStore.action.rollback', { version: previousVersion }),
						disabled: this.busy,
						onClick: () => void this.rollbackEntry(view),
					});
				}
				actions.push({
					text: tNow('skillStore.action.uninstall'),
					danger: true,
					disabled: this.busy,
					onClick: () => void this.uninstallEntry(view),
				});
				return actions;
			}
			actions.push({
				text: tNow('modal.skillManage.edit'),
				onClick: () => {
					this.menuFor = null;
					this.openInSystem(skill.dir);
				},
			});
			actions.push({
				text: tNow('modal.skillManage.delete'),
				danger: true,
				onClick: (button) => this.confirmDelete(name, button, async () => {
					await rm(skill.dir, { recursive: true, force: true });
				}),
			});
			return actions;
		}
		// builtin:无编辑/删除(升级幂等重写);旧版可安装商店版覆盖。
		const builtinOld = skill.source === 'builtin' && entry?.channel === 'official';
		if (builtinOld && entry) {
			actions.push({
				text: tNow('skillStore.action.install'),
				disabled: this.busy,
				onClick: () => void this.installEntry(entry),
			});
		}
		if (pending) {
			actions.push({
				text: tNow('skillStore.action.openDir'),
				onClick: () => {
					this.menuFor = null;
					this.openInSystem(pending.dir);
				},
			});
		}
		return actions;
	}

	/** 渲染 ⋯ 按钮与菜单;菜单常驻 DOM,靠 is-open 控制显隐。 */
	private renderRowMenu(
		container: HTMLElement,
		key: string,
		idPrefix: string,
		actions: MenuAction[],
		label: string,
	): void {
		if (actions.length === 0) return;
		const open = this.menuFor === key;
		const more = container.createEl('button', {
			cls: 'ratel-skill-icon-btn ratel-skill-more',
			text: '⋯',
			attr: {
				id: `${idPrefix}-more`,
				'aria-label': label,
				'aria-haspopup': 'menu',
				'aria-expanded': open ? 'true' : 'false',
			},
		});
		more.onclick = (event) => {
			event.stopPropagation();
			this.menuFor = open ? null : key;
			this.focusAfterRender = open ? `${idPrefix}-more` : `${idPrefix}-item-0`;
			this.renderBody();
		};
		const menu = container.createDiv({
			cls: `ratel-skill-menu${open ? ' is-open' : ''}`,
			attr: { role: 'menu', 'aria-label': label },
		});
		actions.forEach((action, index) => {
			const button = new ButtonComponent(menu)
				.setButtonText(action.text)
				.setClass('ratel-skill-menu-item');
			button.setDisabled(!!action.disabled || this.busy);
			if (action.danger) {
				button.setDestructive();
				button.buttonEl.addClass('is-danger');
			}
			button.buttonEl.setAttribute('id', `${idPrefix}-item-${index}`);
			button.buttonEl.setAttribute('role', 'menuitem');
			button.buttonEl.addEventListener('click', (event) => event.stopPropagation());
			button.buttonEl.addEventListener('keydown', (event) => event.stopPropagation());
			button.onClick(() => action.onClick(button));
		});
	}

	/** 行内开关:点击/按键都不冒泡到行,避免误进详情。 */
	private renderToggle(container: HTMLElement, name: string): void {
		const toggle = new ToggleComponent(container);
		toggle.setValue(this.plugin.skillRegistry.isEnabled(name));
		toggle.toggleEl.addClass('ratel-skill-toggle');
		toggle.toggleEl.setAttribute('aria-label', tNow('skillStore.toggle.label', { name }));
		toggle.toggleEl.addEventListener('click', (event) => event.stopPropagation());
		toggle.toggleEl.addEventListener('keydown', (event) => event.stopPropagation());
		toggle.onChange(async (value) => {
			// 关键路径:开关持久化到 settings.skillEnabled,禁用时 Registry 清 active。
			this.plugin.settings.skillEnabled[name] = value;
			this.plugin.skillRegistry.setEnabled(name, value);
			await this.plugin.saveSettings();
		});
	}

	/** 两击确认删除 — 第一击就地改文案,第二击执行后重扫描。 */
	private confirmDelete(name: string, button: ButtonComponent, remove: () => Promise<void>): void {
		if (this.busy) return;
		if (this.confirmDeleteName !== name) {
			// 修复: 跨行切换确认态时,旧武装按钮文案残留「再点一次确认删除」,重置回删除。
			if (this.confirmDeleteBtn && this.confirmDeleteBtn !== button) {
				this.confirmDeleteBtn.setButtonText(tNow('modal.skillManage.delete'));
			}
			this.confirmDeleteName = name;
			this.confirmDeleteBtn = button;
			button.setButtonText(tNow('modal.skillManage.confirmDelete'));
			return;
		}
		this.confirmDeleteName = null;
		this.confirmDeleteBtn = null;
		this.menuFor = null;
		this.clearGlobalError();
		this.busyName = name;
		this.renderBody();
		void (async () => {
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
		})();
	}

	/** 渲染「清单有条目但不在 registry」的行。 */
	private renderOrphanRow(container: HTMLElement, view: InstalledStoreView): void {
		const row = container.createDiv({ cls: 'ratel-skill-row' });
		const main = row.createDiv({ cls: 'ratel-skill-row-main' });
		const top = main.createDiv({ cls: 'ratel-skill-row-top' });
		top.createSpan({ cls: 'ratel-skill-name', text: view.name });
		this.addTag(
			top,
			view.dirExists ? tNow('skillStore.notInList') : tNow('skillStore.notOnDisk'),
			'is-muted',
		);
		top.createDiv({ cls: 'ratel-skill-row-spacer' });
		this.renderRowMenu(top, `row:${view.name}`, `ratel-skill-orphan-menu-${view.name}`, [
			...(view.dirExists
				? [
						{
							text: tNow('skillStore.action.openDir'),
							onClick: () => {
								this.menuFor = null;
								this.openInSystem(view.dir);
							},
						},
					]
				: []),
			{
				text: tNow('skillStore.action.cleanupEntry'),
				disabled: this.busy,
				onClick: () => void this.cleanupEntry(view.name),
			},
		], tNow('skillStore.menu.label'));
		main.createDiv({ cls: 'ratel-skill-desc', text: `v${view.record.version}` });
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
		const main = row.createDiv({ cls: 'ratel-skill-row-main' });
		const top = main.createDiv({ cls: 'ratel-skill-row-top' });
		top.createSpan({ cls: 'ratel-skill-name', text: item.name });
		this.addTag(top, tNow('skillStore.badge.pendingCleanup'), 'is-muted');
		top.createDiv({ cls: 'ratel-skill-row-spacer' });
		this.renderRowMenu(top, `row:${item.name}`, `ratel-skill-pending-menu-${item.name}`, [
			{
				text: tNow('skillStore.action.openDir'),
				onClick: () => {
					this.menuFor = null;
					this.openInSystem(item.dir);
				},
			},
		], tNow('skillStore.menu.label'));
		main.createDiv({ cls: 'ratel-skill-desc', text: reason });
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
			this.renderStoreOffline(container, result);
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
		this.renderOfficialLink(container);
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

	/** 商店不可用:只留一张紧凑卡,不重复内置长列表。 */
	private renderStoreOffline(container: HTMLElement, result: SkillIndexLoadResult | null): void {
		const copy = this.storeErrorCopy(result?.error);
		const card = container.createDiv({ cls: 'ratel-skill-offline-card' });
		card.createSpan({
			cls: 'ratel-skill-offline-icon',
			text: '!',
			attr: { 'aria-hidden': 'true' },
		});
		const body = card.createDiv({ cls: 'ratel-skill-offline-body' });
		body.createDiv({ cls: 'ratel-skill-offline-title', text: copy.title });
		body.createDiv({
			cls: 'ratel-skill-offline-desc',
			text: tNow('skillStore.store.offlineStillUsable'),
		});
		this.renderOfficialLink(body);
		const actions = body.createDiv({ cls: 'ratel-skill-offline-actions' });
		const retry = this.createButton(actions, tNow('skillStore.store.retry'), 'secondary');
		retry.setDisabled(this.busy || this.loadingStore);
		retry.onClick(() => void this.loadStore(true));
		const goInstalled = this.createButton(actions, tNow('skillStore.store.viewInstalled'), 'ghost');
		goInstalled.onClick(() => this.switchTab('installed'));
	}

	/** 官网独立下载不写入托管清单。只有用户打开链接后才访问网站。 */
	private renderOfficialLink(container: HTMLElement): void {
		container.createEl('a', {
			cls: 'ratel-official-skills-link',
			text: tNow('skillStore.store.downloads'),
			attr: { href: 'https://golddream-y.github.io/obsidian-ratel/skills/', target: '_blank', rel: 'noopener noreferrer' },
		});
	}

	private renderStoreEmpty(container: HTMLElement): void {
		const empty = container.createDiv({ cls: 'ratel-skill-empty' });
		empty.createDiv({ cls: 'ratel-skill-empty-title', text: tNow('skillStore.store.empty') });
		empty.createDiv({ cls: 'ratel-skill-empty-desc', text: tNow('skillStore.store.emptyHint') });
		this.renderOfficialLink(empty);
		const goInstalled = this.createButton(empty, tNow('skillStore.store.viewInstalled'), 'secondary');
		goInstalled.onClick(() => this.switchTab('installed'));
	}

	/** 渲染单个索引条目;已安装项点击进详情,未安装项点击走安装确认。 */
	private renderStoreRow(container: HTMLElement, entry: SkillIndexEntry): void {
		const view = this.storeViews.find((item) => item.name === entry.name);
		const installedSkill = this.plugin.skillRegistry.get(entry.name);
		const canDetail = !!installedSkill && !!view?.dirExists;
		const coveredByVault = installedSkill?.source === 'vault';
		const row = container.createDiv({
			cls: 'ratel-skill-row',
			attr: {
				id: `ratel-skill-store-row-${entry.name}`,
				role: 'button',
				tabindex: '0',
				'aria-label': tNow('skillStore.row.openLabel', { name: entry.name }),
			},
		});
		row.onclick = () => this.activateStoreRow(entry, canDetail);
		row.onkeydown = (event: KeyboardEvent) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			this.activateStoreRow(entry, canDetail);
		};

		const main = row.createDiv({ cls: 'ratel-skill-row-main' });
		const top = main.createDiv({ cls: 'ratel-skill-row-top' });
		top.createSpan({ cls: 'ratel-skill-name', text: entry.name });
		if (entry.channel === 'official') {
			this.addTag(top, tNow('skillStore.badge.official'), 'is-official');
		} else {
			this.addTag(top, tNow('skillStore.badge.recommended'), 'is-recommend');
			this.addTag(top, tNow('skillStore.badge.unsigned'), 'is-unsigned');
		}
		if (isPrereleaseVersion(entry.version)) {
			this.addTag(top, tNow('skillStore.badge.beta'), 'is-beta');
		}
		if (entry.status === 'removed') {
			this.addTag(top, tNow('skillStore.status.removed'), 'is-muted');
		} else if (entry.status === 'deprecated') {
			this.addTag(top, tNow('skillStore.status.deprecated'), 'is-muted');
		}
		if (coveredByVault) {
			this.addTag(top, tNow('skillStore.badge.shadowed'), 'is-warn');
		} else if (view?.dirExists) {
			if (view.update === 'update') {
				this.addTag(top, tNow('skillStore.badge.update', { version: entry.version }), 'is-update');
			} else if (view.drift) {
				this.addTag(top, tNow('skillStore.badge.drift'), 'is-warn');
			} else if (view.update === 'localNewer') {
				this.addTag(top, tNow('skillStore.store.localNewer'), 'is-muted');
			} else {
				this.addTag(top, tNow('skillStore.action.installed'), 'is-muted');
			}
		} else if (entry.status === 'active') {
			this.addTag(top, tNow('skillStore.status.notInstalled'), 'is-muted');
		}

		top.createDiv({ cls: 'ratel-skill-row-spacer' });
		if (!canDetail) {
			const button = this.createButton(top, '', 'primary');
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
			} else {
				button.setButtonText(tNow('skillStore.action.install'));
			}
			button.buttonEl.addEventListener('click', (event) => event.stopPropagation());
			button.buttonEl.addEventListener('keydown', (event) => event.stopPropagation());
			button.onClick(() => void this.installEntry(entry));
		} else if (view.update === 'update' && !coveredByVault) {
			const update = this.createButton(top, tNow('skillStore.action.update', { version: entry.version }), 'primary');
			update.setDisabled(this.busy);
			update.buttonEl.addEventListener('click', (event) => event.stopPropagation());
			update.buttonEl.addEventListener('keydown', (event) => event.stopPropagation());
			update.onClick(() => void this.installEntry(entry));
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

		if (this.rowError?.name === entry.name) {
			main.createDiv({ cls: 'ratel-skill-store-error', text: this.errorText(this.rowError.error) });
		}
	}

	/** 商店行点击:已安装进详情,未安装走安装确认。 */
	private activateStoreRow(entry: SkillIndexEntry, canDetail: boolean): void {
		if (canDetail) {
			this.openDetail(entry.name);
			return;
		}
		void this.installEntry(entry);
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
		this.menuFor = null;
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
				this.renderBody();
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

	/** 加载索引与托管清单,刷新当前 Tab。 */
	private async loadStore(force = false): Promise<void> {
		this.loadingStore = true;
		this.checkFailed = false;
		this.renderBody();
		try {
			// 关键路径:索引错误分类(network/timeout/notFound)必须原样保留;
			// 托管清单读取失败不能把 404 覆盖成「网络不可达」。
			try {
				this.indexResult = await this.plugin.skillIndex.load(force);
			} catch (err) {
				devLogger.error('skill', '读取技能商店索引失败', err);
				this.indexResult = { index: null, source: 'none', error: 'network' };
			}
			try {
				const stateRead = await this.plugin.skillInstaller.getState();
				this.stateCorrupt = stateRead.corrupt;
				this.storeViews = await this.plugin.skillInstaller.describeInstalled(
					this.indexResult?.index?.skills ?? [],
				);
			} catch (err) {
				devLogger.error('skill', '读取技能托管清单失败', err);
				this.stateCorrupt = false;
				this.storeViews = [];
			}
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
		if (this.detailName) void this.loadDetailFiles(this.detailName);
	}

	// ==================== 只读 Markdown ====================

	/**
	 * 只读 Markdown 子集渲染:标题 / 列表 / 引用块 / 代码块 / 行内代码。
	 *
	 * 关键路径:全程用 DOM 文本节点,不使用 innerHTML — 原始 HTML 只会当普通文本显示,
	 * 也不会创建可执行元素。
	 */
	private renderMarkdown(container: HTMLElement, text: string): void {
		const lines = text.split(/\r?\n/);
		let index = 0;
		let list: HTMLElement | null = null;
		let listTag: 'ul' | 'ol' | null = null;
		const flushList = (): void => {
			list = null;
			listTag = null;
		};
		while (index < lines.length) {
			const line = lines[index] ?? '';
			const fence = line.trim();
			if (fence.startsWith('```')) {
				flushList();
				const code: string[] = [];
				index += 1;
				while (index < lines.length && !(lines[index] ?? '').trim().startsWith('```')) {
					code.push(lines[index] ?? '');
					index += 1;
				}
				index += 1;
				const pre = container.createEl('pre');
				pre.createEl('code', { text: code.join('\n') });
				continue;
			}
			const heading = /^(#{1,6})\s+(.*)$/.exec(line);
			if (heading) {
				flushList();
				container.createEl('h3', { text: heading[2] ?? '' });
				index += 1;
				continue;
			}
			const ordered = /^\s*(\d+)\.\s+(.*)$/.exec(line);
			const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
			if (ordered || unordered) {
				const tag = ordered ? 'ol' : 'ul';
				if (!list || listTag !== tag) {
					list = container.createEl(tag);
					listTag = tag;
				}
				const item = list.createEl('li');
				this.renderInline(item, (ordered ? ordered[2] : unordered?.[1]) ?? '');
				index += 1;
				continue;
			}
			if (!line.trim()) {
				flushList();
				index += 1;
				continue;
			}
			flushList();
			const paragraph: string[] = [line];
			index += 1;
			while (index < lines.length) {
				const next = lines[index] ?? '';
				if (!next.trim() || /^(#{1,6})\s|^\s*[-*+]\s|^\s*\d+\.\s|^```/.test(next)) break;
				paragraph.push(next);
				index += 1;
			}
			const p = container.createEl('p');
			this.renderInline(p, paragraph.join(' '));
		}
	}

	/** 行内代码与 **粗体**;其余内容一律按纯文本落入 span。 */
	private renderInline(container: HTMLElement, text: string): void {
		const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
		for (const token of tokens) {
			if (!token) continue;
			if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
				container.createEl('code', { text: token.slice(1, -1) });
			} else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
				container.createEl('strong', { text: token.slice(2, -2) });
			} else {
				container.createSpan({ text: token });
			}
		}
	}

	// ==================== 文案与工具 ====================

	/** 按当前语言取索引条目的描述(缺失回落 description)。 */
	private localizedDescription(entry: SkillIndexEntry): string {
		const locale = get(langStore);
		return entry.descriptionI18n?.[locale] ?? entry.description;
	}

	private findSkill(name: string): Skill | undefined {
		return this.plugin.skillRegistry.get(name);
	}

	/** 添加徽章。 */
	private addTag(container: HTMLElement, text: string, cls: string): void {
		container.createSpan({ cls: `ratel-skill-tag ${cls}`, text });
	}

	/** 分区标题:小号分区名 + 可选徽标(内置只在这里出现)。 */
	private renderSectionHead(container: HTMLElement, title: string, badge?: string): void {
		const head = container.createDiv({ cls: 'ratel-skill-section-head' });
		head.createSpan({ cls: 'ratel-skill-section-title', text: title });
		if (badge) head.createSpan({ cls: 'ratel-skill-section-badge', text: badge });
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
	 * 系统文件管理器打开全局技能目录(Electron shell;仅桌面端可用)。
	 * 失败降级为带「复制路径」的 Notice,不再走 openLinkText。
	 */
	private openInSystem(dir: string): void {
		try {
			if (typeof window !== 'undefined') {
				const electron = (
					window as unknown as {
						require?: (m: string) => { shell: { openPath: (p: string) => Promise<string> } };
					}
				).require?.('electron');
				if (electron) {
					// 关键路径: openPath 失败时 resolve 错误字符串而非 reject,需显式检查。
					void electron.shell
						.openPath(dir)
						.then((errMsg) => {
							if (errMsg) this.notifyWithCopy(tNow('modal.skillManage.editHint', { path: dir }), dir);
						})
						.catch((err) => {
							devLogger.warn('skill', 'electron shell openPath 失败,降级显示路径', err);
							this.notifyWithCopy(tNow('modal.skillManage.editHint', { path: dir }), dir);
						});
					return;
				}
			}
		} catch (err) {
			devLogger.warn('skill', 'electron shell 不可用,降级显示路径', err);
		}
		this.notifyWithCopy(tNow('modal.skillManage.editHint', { path: dir }), dir);
	}
}

/** ISO 时间转本地短日期(缓存日期标注用)。 */
function formatDate(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 字节数转展示文本(1 位小数 KB)。 */
function formatSize(bytes: number | null): string {
	if (bytes === null || !Number.isFinite(bytes)) return '';
	if (bytes < 1024) return `${bytes} B`;
	return `${(bytes / 1024).toFixed(1)} KB`;
}

/** 兜底补一条托管清单脚本(避免重复)。 */
function finalPush(target: SkillFileInfo[], rel: string): void {
	if (!target.some((file) => file.rel === rel)) target.push({ rel, size: null });
}
