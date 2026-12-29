/**
 * @file tests/ui/skills/skill-store-modal.test.ts
 * @description 技能商店 v2 Modal 回归 — 行点击详情、⋯ 菜单、离线紧凑卡与事务边界(S-SKILL-STORE §10)
 * @module tests/ui/skills/skill-store-modal
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** 测试共享的假 DOM 与 Modal 记录。 */
const ui = vi.hoisted(() => ({
	modals: [] as FakeModal[],
	buttons: [] as FakeButton[],
	toggles: [] as { value: boolean; toggleEl: FakeEl }[],
	rows: [] as { name: string; desc: string }[],
	notices: [] as string[],
}));

/** 最小事件对象(只覆盖被测代码用到的字段)。 */
interface FakeEvent {
	key?: string;
	stopPropagation: () => void;
	preventDefault: () => void;
}

interface FakeModal {
	contentEl: FakeEl;
	titleEl: FakeEl;
	modalEl: FakeEl;
	open(): void;
	close(): void;
	onOpen?: () => void;
	onClose?: () => void;
}

interface FakeEl {
	tag: string;
	textContent: string;
	className: string;
	children: FakeEl[];
	attrs: Record<string, string>;
	onclick: ((event?: FakeEvent) => void) | null;
	onkeydown: ((event: FakeEvent) => void) | null;
	tabIndex: number;
	scrollTop: number;
	onscroll: (() => void) | null;
	ownerDocument?: { getElementById: (id: string) => { focus: () => void } | null };
	classList: {
		add: (cls: string) => void;
		remove: (cls: string) => void;
		toggle: (cls: string, force?: boolean) => void;
		contains: (cls: string) => boolean;
	};
	empty(): void;
	addClass(cls: string): void;
	removeClass(cls: string): void;
	setText(text: string): void;
	setAttribute(name: string, value: string): void;
	getAttribute(name: string): string | null;
	addEventListener(type: string, handler: (event: FakeEvent) => void): void;
	dispatch(type: string, event?: FakeEvent): void;
	createEl(tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeEl;
	createDiv(options?: { cls?: string; text?: string }): FakeEl;
	createSpan(options?: { cls?: string; text?: string }): FakeEl;
}

interface FakeButton {
	text: string;
	disabled: boolean;
	buttonEl: FakeEl;
	click(): Promise<void>;
}

vi.mock('obsidian', () => {
	class El implements FakeEl {
		tag: string;
		textContent = '';
		className = '';
		children: FakeEl[] = [];
		attrs: Record<string, string> = {};
		onclick: ((event?: FakeEvent) => void) | null = null;
		onkeydown: ((event: FakeEvent) => void) | null = null;
		tabIndex = 0;
		scrollTop = 0;
		onscroll: (() => void) | null = null;
		ownerDocument?: { getElementById: (id: string) => { focus: () => void } | null };
		private listeners: Record<string, Array<(event: FakeEvent) => void>> = {};
		classList = {
			add: (cls: string): void => this.addClass(cls),
			remove: (cls: string): void => this.removeClass(cls),
			toggle: (cls: string, force?: boolean): void => {
				const has = this.hasClass(cls);
				const next = force === undefined ? !has : force;
				if (next) this.addClass(cls);
				else this.removeClass(cls);
			},
			contains: (cls: string): boolean => this.hasClass(cls),
		};
		constructor(tag = 'div') {
			this.tag = tag;
		}
		empty(): void {
			this.children = [];
			this.textContent = '';
			this.attrs = {};
		}
		addClass(cls: string): void {
			if (!this.hasClass(cls)) this.className = `${this.className} ${cls}`.trim();
		}
		removeClass(cls: string): void {
			this.className = this.className
				.split(/\s+/)
				.filter((item) => item && item !== cls)
				.join(' ');
		}
		private hasClass(cls: string): boolean {
			return this.className.split(/\s+/).includes(cls);
		}
		setText(text: string): void {
			this.textContent = text;
		}
		setAttribute(name: string, value: string): void {
			this.attrs[name] = value;
		}
		getAttribute(name: string): string | null {
			return this.attrs[name] ?? null;
		}
		addEventListener(type: string, handler: (event: FakeEvent) => void): void {
			(this.listeners[type] ??= []).push(handler);
		}
		dispatch(type: string, event?: FakeEvent): void {
			for (const handler of this.listeners[type] ?? []) {
				handler(event ?? { stopPropagation: () => {}, preventDefault: () => {} });
			}
		}
		createEl(
			tag: string,
			options?: { cls?: string; text?: string; attr?: Record<string, string> },
		): FakeEl {
			const el = new El(tag);
			if (options?.cls) el.className = options.cls;
			if (options?.text) el.textContent = options.text;
			if (options?.attr) el.attrs = { ...options.attr };
			this.children.push(el);
			return el;
		}
		createDiv(options?: { cls?: string; text?: string }): FakeEl {
			return this.createEl('div', options);
		}
		createSpan(options?: { cls?: string; text?: string }): FakeEl {
			return this.createEl('span', options);
		}
	}

	class Button {
		text = '';
		disabled = false;
		buttonEl = new El('button');
		private handler: (() => unknown) | null = null;
		constructor() {
			ui.buttons.push(this);
		}
		setButtonText(text: string): this {
			this.text = text;
			this.buttonEl.setText(text);
			return this;
		}
		setDisabled(value = true): this {
			this.disabled = value;
			return this;
		}
		setDestructive(): this {
			this.buttonEl.addClass('is-danger');
			return this;
		}
		setCta(): this {
			this.buttonEl.addClass('mod-cta');
			return this;
		}
		setClass(cls: string): this {
			this.buttonEl.addClass(cls);
			return this;
		}
		onClick(handler: () => unknown): this {
			this.handler = handler;
			return this;
		}
		async click(): Promise<void> {
			await this.handler?.();
		}
	}

	class Toggle {
		value = false;
		toggleEl = new El('div');
		private handler: ((value: boolean) => unknown) | null = null;
		constructor() {
			ui.toggles.push(this);
		}
		setValue(value: boolean): this {
			this.value = value;
			return this;
		}
		setDisabled(_value = true): this {
			return this;
		}
		onChange(handler: (value: boolean) => unknown): this {
			this.handler = handler;
			return this;
		}
	}

	class Setting {
		settingEl = new El();
		nameEl = new El();
		private row = { name: '', desc: '' };
		constructor(_container: FakeEl) {
			_container.children.push(this.settingEl);
			this.settingEl.children.push(this.nameEl);
			ui.rows.push(this.row);
		}
		setName(name: string): this {
			this.row.name = name;
			return this;
		}
		setDesc(desc: string): this {
			this.row.desc = desc;
			return this;
		}
		setHeading(): this {
			return this;
		}
		addButton(callback: (button: Button) => void): this {
			callback(new Button());
			return this;
		}
		addToggle(callback: (toggle: unknown) => void): this {
			const toggle = {
				toggleEl: new El(),
				setValue: () => toggle,
				onChange: () => toggle,
			};
			callback(toggle);
			return this;
		}
	}

	class Modal implements FakeModal {
		contentEl = new El();
		titleEl = new El();
		modalEl = new El();
		app: unknown;
		onOpen?: () => void;
		onClose?: () => void;
		constructor(app: unknown) {
			this.app = app;
			ui.modals.push(this);
		}
		open(): void {
			this.onOpen?.();
		}
		close(): void {
			this.onClose?.();
		}
	}

	class TFile {
		path = '';
		constructor(path = '') {
			this.path = path;
		}
	}

	class Notice {
		messageEl = new El();
		constructor(message?: unknown, _timeout?: number) {
			ui.notices.push(String(message ?? ''));
		}
		hide(): void {}
	}

	return {
		Modal,
		Setting,
		Notice,
		TFile,
		setIcon: vi.fn(),
		ButtonComponent: Button,
		ToggleComponent: Toggle,
		App: class {},
	};
});

import { TFile } from 'obsidian';
import { SkillManageModal } from '../../../src/ui/skills/SkillManageModal';
import { showSkillInstallConfirmModal } from '../../../src/ui/skills/SkillStoreModals';
import type { Skill } from '../../../src/skills/types';

/** 等待异步加载/渲染落地。 */
function flush(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 等待详情文件清单回填(避免并行跑全量时的宏任务抖动)。 */
async function waitForDetailFiles(modal: SkillManageModal, name: string): Promise<void> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		if ((modal as unknown as { detailFilesFor: string | null }).detailFilesFor === name) return;
		await flush();
	}
}

/** 递归收集元素文本。 */
function collectText(el: FakeEl): string[] {
	const out = [el.textContent];
	for (const child of el.children) out.push(...collectText(child));
	return out.filter(Boolean);
}

/** 按 class 递归收集元素。 */
function findAllByClass(el: FakeEl, cls: string): FakeEl[] {
	const out = el.className.split(/\s+/).includes(cls) ? [el] : [];
	for (const child of el.children) out.push(...findAllByClass(child, cls));
	return out;
}

/** 在元素树中找按钮并点击(确认弹窗等原生按钮)。 */
async function clickByText(el: FakeEl, text: string): Promise<boolean> {
	if (el.tag === 'button' && el.textContent === text) {
		el.onclick?.();
		return true;
	}
	for (const child of el.children) {
		if (await clickByText(child, text)) return true;
	}
	return false;
}

/** 在 ButtonComponent 记录里按文案找按钮。 */
function findButton(text: string): FakeButton | undefined {
	return ui.buttons.find((button) => button.text === text);
}

/** 读取 styles.css 中某个选择器后的第一个声明块(样式契约测试用)。 */
function cssBlock(css: string, selector: string): string {
	const index = css.indexOf(selector);
	expect(index).toBeGreaterThan(-1);
	const start = css.indexOf('{', index);
	const end = css.indexOf('}', start);
	return css.slice(start + 1, end);
}

/** 构造假的插件依赖。 */
function makePlugin(skills: Skill[]) {
	return {
		manifest: { version: '1.6.0' },
		settings: { mcpServers: [], skillEnabled: {} as Record<string, boolean>, trustedScripts: [] as string[] },
		skillRegistry: {
			getAll: () => skills,
			get: (name: string) => skills.find((skill) => skill.manifest.name === name),
			isEnabled: () => true,
			setEnabled: () => {},
		},
		usageStats: { getAll: () => ({ skills: {} }) },
		skillIndex: {
			load: vi.fn(async () => ({ index: null, source: 'none' as const, error: 'network' as const })),
		},
		skillInstaller: {
			getState: vi.fn(async () => ({
				state: { schemaVersion: 1 as const, updatedAt: '', skills: {} },
				corrupt: false,
			})),
			describeInstalled: vi.fn(async () => []),
			install: vi.fn(),
			uninstall: vi.fn(),
			rollback: vi.fn(),
			forget: vi.fn(),
			markChecked: vi.fn(),
		},
		builtinRetirement: {
			removed: [] as string[],
			retained: [] as { name: string; reason: 'modified' | 'deleteFailed'; dir: string }[],
		},
		vault: {
			trashFolder: vi.fn(async () => {}),
			readFile: vi.fn(async () => ''),
			stat: vi.fn(() => null),
			listFiles: vi.fn(async () => ({ files: [] as string[], folders: [] as string[] })),
		},
		reloadSkills: vi.fn(async () => 0),
		saveSettings: vi.fn(async () => {}),
	};
}

/** 构造已加载完成的 Modal(跳过联网)。 */
function openModal(plugin: ReturnType<typeof makePlugin>, app: unknown = {}): SkillManageModal {
	const modal = new SkillManageModal(app as never, plugin as never);
	(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
	(modal as unknown as { indexResult: unknown }).indexResult = {
		index: null,
		source: 'none',
		error: 'network',
	};
	modal.open();
	return modal;
}

const VAULT_SKILL: Skill = {
	manifest: { name: 'my-skill', version: '1.0.0', description: '演示' },
	source: 'vault',
	instructions: '正文',
	dir: '.ratel/skills/my-skill',
} as Skill;

const BUILTIN_SKILL: Skill = {
	manifest: { name: 'ratel-config', version: '1.6.0', description: '内置配置技能' },
	source: 'builtin',
	instructions: '# 何时使用\n\n- 第一条\n- 第二条',
	dir: '/plugin/skills/ratel-config',
} as Skill;

const GLOBAL_SKILL: Skill = {
	manifest: { name: 'daily-ledger', version: '1.0.0', description: '全局技能' },
	source: 'global',
	instructions: '全局正文',
	dir: '/tmp/daily-ledger',
} as Skill;

/** 已安装商店技能视图。 */
function makeView(name = 'daily-ledger') {
	return {
		name,
		record: {
			package: 'demo',
			channel: 'official',
			version: '1.0.0',
			integrity: 'sha512-x',
			installedAt: '2026-12-10T08:00:00Z',
			updatedAt: '2026-12-17T02:10:00Z',
			treeHash: 'sha256:t',
			files: {},
			scripts: {},
			previous: {
				version: '0.9.0',
				integrity: 'sha512-y',
				treeHash: 'sha256:u',
				files: {},
				savedAt: '2026-12-10T08:00:00Z',
			},
		},
		dirExists: true,
		drift: false,
		changed: [] as string[],
		dir: `/tmp/${name}`,
		canRollback: true,
		update: undefined,
	};
}

/** 索引条目。 */
function makeEntry(name = 'daily-ledger', version = '1.2.0') {
	return {
		name,
		channel: 'official' as const,
		status: 'active' as const,
		description: '每日台账',
		package: '@acme/ratel-skill-daily-ledger',
		version,
		integrity: 'sha512-x',
		minAppVersion: '1.6.0',
		hasScripts: false,
	};
}

describe('技能管理 Modal 交互回归', () => {
	it('从 MCP 进入扩展 - 默认展示服务列表 - 不请求技能索引', () => {
		const plugin = makePlugin([]);
		const modal = new SkillManageModal({} as never, plugin as never, 'mcp');
		modal.open();
		expect(findAllByClass(modal.contentEl as unknown as FakeEl, 'ratel-skill-tab')[2]?.attrs['aria-selected']).toBe('true');
		expect(plugin.skillIndex.load).not.toHaveBeenCalled();
		modal.showTab('installed');
		expect(plugin.skillIndex.load).toHaveBeenCalledOnce();
	});

	it.each([false, true])('明确引用 MCP 的技能 - 提前返回 %s - 恢复详情滚动和最新状态', async (early) => {
		ui.buttons.length = 0;
		const plugin = makePlugin([{ ...VAULT_SKILL, instructions: '使用 mcp__docs__search' }]);
		let status = 'offline';
		let finish!: () => void;
		const connected = new Promise<void>(resolve => { finish = resolve; });
		const reconnect = vi.fn(async () => { await connected; status = 'online'; });
		Object.assign(plugin.settings, { mcpServers: [{ id: 'docs', label: '资料', enabled: true, transport: 'http' }] });
		Object.assign(plugin, { mcpHost: { getStatus: () => status, reconnect } });
		const modal = openModal(plugin, { secretStorage: { getSecret: () => null } });
		const content = modal.contentEl as unknown as FakeEl;
		findAllByClass(content, 'ratel-skill-row')[0]!.onclick?.();
		await waitForDetailFiles(modal, 'my-skill');
		findAllByClass(content, 'ratel-skill-detail-body')[0]!.scrollTop = 53;
		await [...ui.buttons].reverse().find(b => b.text === '资料 不可用 · 查看服务')!.click();
		expect(reconnect).not.toHaveBeenCalled();
		const pending = findButton('重连')!.click();
		expect(reconnect).toHaveBeenCalledOnce();
		const back = findButton('← 返回「my-skill」')!;
		if (early) {
			await back.click();
			await waitForDetailFiles(modal, 'my-skill');
			expect(findButton('资料 已连接 · 查看服务')).toBeUndefined();
		}
		finish();
		await pending;
		if (!early) await back.click();
		expect(findButton('资料 已连接 · 查看服务')).toBeDefined();
		expect(findAllByClass(content, 'ratel-skill-detail-body')[0]!.scrollTop).toBe(53);
	});

	it('我的技能 - 只显示可更新项 - 行内更新先确认并保留当前页', async () => {
		const plugin = makePlugin([GLOBAL_SKILL, BUILTIN_SKILL]);
		const modal = openModal(plugin);
		const entry = makeEntry();
		Object.assign(modal, {
			indexResult: { index: { skills: [entry] } },
			storeViews: [{ ...makeView(entry.name), update: 'update', entry }],
		});
		const content = modal.contentEl as unknown as FakeEl;
		(modal as unknown as { renderBody(): void }).renderBody();
		expect(findAllByClass(content, 'ratel-skill-tab-count')[0]?.textContent).toBe('1');
		const updates = findAllByClass(content, 'ratel-filter-update')[0];
		expect(updates).toBeDefined();
		updates!.onclick?.();
		expect(findAllByClass(content, 'ratel-skill-row')).toHaveLength(1);
		const action = [...ui.buttons].reverse().find(b => b.buttonEl.classList.contains('is-primary') && b.text === '更新到 v1.2.0');
		expect(action).toBeDefined();
		await action!.click();
		expect(plugin.skillInstaller.install).not.toHaveBeenCalled();
		expect(findAllByClass(content, 'ratel-skill-tab')[0]?.attrs['aria-selected']).toBe('true');
		ui.modals.at(-1)?.close();
	});

	it('删除二次确认 - ⋯ 菜单两击 - 整栏重建后重置', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL]);
		const modal = openModal(plugin);

		let deleteButton = findButton('删除');
		expect(deleteButton).toBeTruthy();
		await deleteButton?.click();
		expect((modal as unknown as { confirmDeleteName: string | null }).confirmDeleteName).toBe('my-skill');
		expect(plugin.vault.trashFolder).not.toHaveBeenCalled();

		// 模拟商店加载/操作触发的整栏重建:确认态必须失效。
		ui.buttons.length = 0;
		(modal as unknown as { renderBody: () => void }).renderBody();
		deleteButton = findButton('删除');
		expect(deleteButton).toBeTruthy();
		await deleteButton?.click();
		expect(plugin.vault.trashFolder).not.toHaveBeenCalled();

		let release!: () => void;
		plugin.vault.trashFolder.mockImplementation(
			() => new Promise<void>((resolve) => {
				release = resolve;
			}),
		);
		(modal as unknown as { globalError: unknown }).globalError = new Error('stale global error');
		await deleteButton!.click();
		await flush();
		expect((modal as unknown as { busyName: string | null }).busyName).toBe('my-skill');
		expect((modal as unknown as { globalError: unknown }).globalError).toBeNull();
		release();
		await flush();
		await flush();
		expect((modal as unknown as { busyName: string | null }).busyName).toBeNull();
		expect(plugin.vault.trashFolder).toHaveBeenCalledTimes(1);
	});

	it('安装进行中 - 卸载/回滚/检查更新一律拒绝 - 不弹确认也不写清单', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		const modal = openModal(plugin);
		const view = makeView();
		(modal as unknown as { busyName: string | null }).busyName = 'other';
		const modalCount = ui.modals.length;

		await (modal as unknown as { uninstallEntry: (v: unknown) => Promise<void> }).uninstallEntry(view);
		await (modal as unknown as { rollbackEntry: (v: unknown) => Promise<void> }).rollbackEntry(view);
		await (modal as unknown as { cleanupEntry: (n: string) => Promise<void> }).cleanupEntry('daily-ledger');
		await (modal as unknown as { checkUpdates: () => Promise<void> }).checkUpdates();

		expect(ui.modals.length).toBe(modalCount);
		expect(plugin.skillInstaller.uninstall).not.toHaveBeenCalled();
		expect(plugin.skillInstaller.rollback).not.toHaveBeenCalled();
		expect(plugin.skillInstaller.forget).not.toHaveBeenCalled();
		expect(plugin.skillInstaller.markChecked).not.toHaveBeenCalled();
		expect(plugin.skillIndex.load).not.toHaveBeenCalled();
	});

	it('清理清单条目 - 执行期间置忙 - 并发卸载被拒绝', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		let release: (() => void) | undefined;
		plugin.skillInstaller.forget.mockImplementation(
			() => new Promise<void>((resolve) => {
				release = resolve;
			}),
		);
		const modal = openModal(plugin);
		const action = (modal as unknown as { cleanupEntry: (n: string) => Promise<void> }).cleanupEntry(
			'daily-ledger',
		);
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '清理')).toBe(true);
		await flush();
		expect((modal as unknown as { busyName: string | null }).busyName).toBe('daily-ledger');

		const modalCount = ui.modals.length;
		await (modal as unknown as { uninstallEntry: (v: unknown) => Promise<void> }).uninstallEntry(makeView());
		expect(ui.modals.length).toBe(modalCount);
		expect(plugin.skillInstaller.uninstall).not.toHaveBeenCalled();

		release?.();
		await action;
		expect((modal as unknown as { busyName: string | null }).busyName).toBeNull();
	});

	it('回滚成功 - 写回撤销后的脚本授权并重扫', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.settings.trustedScripts = ['daily-ledger/scripts/report.js', 'other/scripts/x.js'];
		plugin.skillInstaller.rollback.mockResolvedValue({
			version: '0.9.0',
			revokedScripts: ['daily-ledger/scripts/report.js'],
			trustedScripts: ['other/scripts/x.js'],
		});
		const modal = openModal(plugin);
		(modal as unknown as { globalError: unknown }).globalError = new Error('stale global error');
		const action = (modal as unknown as { rollbackEntry: (v: unknown) => Promise<void> }).rollbackEntry(makeView());
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '回滚')).toBe(true);
		await action;

		expect(plugin.skillInstaller.rollback).toHaveBeenCalledWith('daily-ledger', [
			'daily-ledger/scripts/report.js',
			'other/scripts/x.js',
		]);
		expect(plugin.settings.trustedScripts).toEqual(['other/scripts/x.js']);
		expect(plugin.saveSettings).toHaveBeenCalled();
		expect(plugin.reloadSkills).toHaveBeenCalled();
		expect((modal as unknown as { globalError: unknown }).globalError).toBeNull();
	});

	it('安装入口 - 清掉上一次全局错误 - 失败只写行错误', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillInstaller.install.mockRejectedValue(new Error('injected install failure'));
		const modal = openModal(plugin);
		(modal as unknown as { globalError: unknown }).globalError = new Error('stale global error');
		const entry = makeEntry();

		const action = (modal as unknown as { installEntry: (e: unknown) => Promise<void> }).installEntry(entry);
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '安装')).toBe(true);
		await action;

		expect(plugin.skillInstaller.install).toHaveBeenCalled();
		expect((modal as unknown as { globalError: unknown }).globalError).toBeNull();
		expect((modal as unknown as { rowError: { name: string } | null }).rowError?.name).toBe('daily-ledger');
		// P0-1:失败必须在界面上可见(此处行不生效,走顶部横幅兜底)。
		expect(
			collectText((modal as unknown as { contentEl: FakeEl }).contentEl).some((text) =>
				text.includes('injected install failure'),
			),
		).toBe(true);
	});

	it('清理清单条目失败 - 孤儿行也有可见横幅', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillInstaller.forget.mockRejectedValue(new Error('injected cleanup failure'));
		const modal = openModal(plugin);

		const action = (modal as unknown as { cleanupEntry: (n: string) => Promise<void> }).cleanupEntry('orphan');
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '清理')).toBe(true);
		await action;

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts.some((text) => text.includes('injected cleanup failure'))).toBe(true);
		expect((modal as unknown as { rowError: unknown }).rowError).toBeNull();
	});

	it('修复清单 - 调用修复并重扫 - 原文件备份提示', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		const repairMock = vi.fn(async () => ({ repaired: true, backupPath: '/tmp/state.json.corrupt-x' }));
		Object.assign(plugin.skillInstaller, { repairState: repairMock });
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { stateCorrupt: boolean }).stateCorrupt = true;
		(modal as unknown as { indexResult: unknown }).indexResult = {
			index: { schemaVersion: 1, updatedAt: '', skills: [] },
			source: 'network',
		};
		modal.open();

		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts).toContain('修复清单');
		expect(await clickByText(ui.modals[ui.modals.length - 1]!.contentEl, '修复清单')).toBe(true);
		await flush();
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(collectText(confirm.contentEl).join(' ')).toContain('手动删除对应技能目录并重新安装');
		expect(await clickByText(confirm.contentEl, '修复')).toBe(true);
		await flush();
		expect(repairMock).toHaveBeenCalled();
		expect(plugin.reloadSkills).toHaveBeenCalled();
		expect((modal as unknown as { stateCorrupt: boolean }).stateCorrupt).toBe(false);
	});

	it('修复清单 - 实际未损坏 - 给无需修复提示且不重扫', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		const repairMock = vi.fn(async () => ({ repaired: false, backupPath: null }));
		Object.assign(plugin.skillInstaller, { repairState: repairMock });
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { stateCorrupt: boolean }).stateCorrupt = true;
		(modal as unknown as { indexResult: unknown }).indexResult = { index: null, source: 'none', error: 'network' };
		modal.open();

		await clickByText(ui.modals[ui.modals.length - 1]!.contentEl, '修复清单');
		await flush();
		await clickByText(ui.modals[ui.modals.length - 1]!.contentEl, '修复');
		await flush();
		expect(repairMock).toHaveBeenCalled();
		expect(plugin.reloadSkills).not.toHaveBeenCalled();
	});

	it('全局动作失败 - 顶部横幅可见 - 不写入行错误', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillIndex.load.mockResolvedValue({
			index: { schemaVersion: 1, updatedAt: '', skills: [] },
			source: 'network',
		} as never);
		plugin.skillInstaller.markChecked.mockRejectedValue(new Error('injected markChecked failure'));
		const modal = openModal(plugin);

		await (modal as unknown as { checkUpdates: () => Promise<void> }).checkUpdates();

		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts.some((text) => text.includes('injected markChecked failure'))).toBe(true);
		expect((modal as unknown as { rowError: unknown }).rowError).toBeNull();
	});

	it('删除按钮 - 忙态禁用并拒绝两击删除', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL]);
		const modal = openModal(plugin);
		(modal as unknown as { busyName: string | null }).busyName = 'other';
		ui.buttons.length = 0;
		(modal as unknown as { renderBody: () => void }).renderBody();

		const deleteBtn = findButton('删除');
		expect(deleteBtn?.disabled).toBe(true);
		await deleteBtn?.click();

		expect(plugin.vault.trashFolder).not.toHaveBeenCalled();
		expect((modal as unknown as { confirmDeleteName: string | null }).confirmDeleteName).toBeNull();
	});

	it('离线态 - 紧凑卡说明已安装仍可用 - 重试与去已安装', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL, BUILTIN_SKILL]);
		plugin.skillIndex.load.mockResolvedValue({ index: null, source: 'none', error: 'network' } as never);
		const modal = new SkillManageModal({} as never, plugin as never);
		modal.open();
		await flush();
		await flush();

		expect(plugin.skillIndex.load).toHaveBeenCalled();
		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts.some((text) => text.includes('网络不可达'))).toBe(true);
		expect(texts.some((text) => text.includes('索引未发布'))).toBe(false);
		expect(texts.some((text) => text.includes('已安装技能仍可正常启停'))).toBe(true);
		// 离线态不再重复内置长列表。
		expect(texts).not.toContain('ratel-config');
		expect(texts).not.toContain('内置兜底');
		expect(findButton('重试')).toBeTruthy();
		expect(findButton('看已安装')).toBeTruthy();
	});

	it('在线清单为空 - 商店仍可找到官网下载入口 - 不自动安装', () => {
		const plugin = makePlugin([]);
		const modal = openModal(plugin);
		(modal as unknown as { indexResult: unknown }).indexResult = { index: { skills: [] }, source:'network' };
		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const body=ui.modals[ui.modals.length-1]!.contentEl;
		const links=findAllByClass(body,'ratel-official-skills-link');
		expect(links).toHaveLength(1);
		expect(links[0]?.attrs['href']).toBe('https://golddream-y.github.io/obsidian-ratel/skills/');
		expect(collectText(body).join('')).toContain('知识挖掘');
		expect(plugin.skillInstaller.install).not.toHaveBeenCalled();
	});

	it('索引 404 - 商店标未发布 - 与网络不可达区分', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillIndex.load.mockResolvedValue({ index: null, source: 'none', error: 'notFound' } as never);
		const modal = new SkillManageModal({} as never, plugin as never);
		modal.open();
		await flush();
		await flush();

		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts.some((text) => text.includes('索引未发布'))).toBe(true);
		expect(texts.some((text) => text.includes('网络不可达'))).toBe(false);
	});

	it('索引超时 - 商店 Tab 给超时提示与重试', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL]);
		plugin.skillIndex.load.mockResolvedValue({ index: null, source: 'none', error: 'timeout' } as never);
		const modal = new SkillManageModal({} as never, plugin as never);
		modal.open();
		await flush();
		await flush();

		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts.some((text) => text.includes('读取技能索引超时'))).toBe(true);
		expect(findButton('重试')).toBeTruthy();
	});

	it('我的技能 - 无可更新技能时不显示计数 - 孤儿与待清理单独分区', () => {
		ui.buttons.length = 0;
		const second = {
			...VAULT_SKILL,
			manifest: { ...VAULT_SKILL.manifest, name: 'second-skill' },
		} as Skill;
		const plugin = makePlugin([VAULT_SKILL, second]);
		plugin.builtinRetirement.retained = [
			{ name: 'pending-skill', reason: 'modified', dir: '/tmp/pending-skill' },
		];
		const modal = openModal(plugin);
		(modal as unknown as { storeViews: unknown[] }).storeViews = [makeView('orphan-skill')];
		(modal as unknown as { renderBody: () => void }).renderBody();

		const counts = findAllByClass(
			(modal as unknown as { contentEl: FakeEl }).contentEl,
			'ratel-skill-tab-count',
		);
		expect(counts).toHaveLength(0);
		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts).toContain('清单孤儿');
		expect(texts).toContain('待清理');
	});

	it('搜索我的技能 - 中文显示名和命令名都能匹配内置技能', () => {
		const modal = openModal(makePlugin([BUILTIN_SKILL]));
		const content = modal.contentEl as unknown as FakeEl;
		const input = findAllByClass(content, 'ratel-extension-search')[0] as unknown as HTMLInputElement;
		for (const query of ['Ratel 配置助手', 'ratel-config']) {
			input.value = query;
			input.oninput?.(new Event('input'));
			expect(findAllByClass(content, 'ratel-skill-name')[0]?.textContent).toBe('Ratel 配置助手');
		}
	});

	it('行卡片 - 名称/描述/元信息三层 - 不再有查看全文', () => {
		ui.buttons.length = 0;
		const skill = {
			...VAULT_SKILL,
			manifest: {
				...VAULT_SKILL.manifest,
				description: '演示描述',
				activation: 'manual',
			},
		} as Skill;
		const modal = openModal(makePlugin([skill]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;

		expect(findAllByClass(contentEl, 'ratel-skill-name')[0]?.textContent).toBe('my-skill');
		expect(findAllByClass(contentEl, 'ratel-skill-desc')[0]?.textContent).toBe('演示描述');
		const meta = findAllByClass(contentEl, 'ratel-skill-meta')[0];
		expect(meta).toBeTruthy();
		expect(collectText(meta!)).toContain('仅手动');
		expect(collectText(meta!)).toContain('使用 0 次');
		expect(collectText(contentEl)).not.toContain('查看全文');
	});

	it('测试版 - 商店行标测试版 - 安装确认标测试版', async () => {
		ui.buttons.length = 0;
		const betaEntry = { ...makeEntry('diary-month-ledger', '1.0.0-beta.1') };
		const plugin = makePlugin([]);
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { indexResult: unknown }).indexResult = {
			index: { schemaVersion: 1, updatedAt: '', skills: [betaEntry] },
			source: 'network',
		};
		modal.open();
		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		expect(collectText(ui.modals[ui.modals.length - 1]!.contentEl)).toContain('测试版');

		const promise = showSkillInstallConfirmModal({} as never, { entry: betaEntry, peersMissing: [] });
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(collectText(confirm.contentEl).some((text) => text.includes('测试版'))).toBe(true);
		expect(await clickByText(confirm.contentEl, '取消')).toBe(true);
		await expect(promise).resolves.toBe(false);
	});

	it('vault 同名覆盖 - 只留打开库内版本与卸载商店版 - 无更新无开关', () => {
		ui.buttons.length = 0;
		ui.toggles.length = 0;
		const skill = { ...VAULT_SKILL, manifest: { ...VAULT_SKILL.manifest, name: 'daily-ledger' } } as Skill;
		const plugin = makePlugin([skill]);
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { storeViews: unknown[] }).storeViews = [makeView()];
		(modal as unknown as { indexResult: unknown }).indexResult = {
			index: {
				schemaVersion: 1,
				updatedAt: '2026-12-17T00:00:00Z',
				skills: [makeEntry('daily-ledger', '1.1.0')],
			},
			source: 'network',
		};
		modal.open();

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts).toContain('已被库内同名技能覆盖');
		expect(texts.some((text) => text.includes('可更新'))).toBe(false);
		expect(findButton('更新')).toBeUndefined();
		expect(findButton('删除')).toBeUndefined();
		expect(findButton('打开库内版本')).toBeTruthy();
		expect(findButton('卸载商店版')).toBeTruthy();
		// 被覆盖行不生效,开关隐藏。
		expect(ui.toggles).toHaveLength(0);
	});

	it('被覆盖项 - 打开库内版本 - 用 openFile 打开 SKILL.md - 不调用 openLinkText', async () => {
		ui.buttons.length = 0;
		ui.toggles.length = 0;
		const skill = { ...VAULT_SKILL, manifest: { ...VAULT_SKILL.manifest, name: 'daily-ledger' } } as Skill;
		const plugin = makePlugin([skill]);
		const file = new TFile();
		file.path = '.ratel/skills/my-skill/SKILL.md';
		const openFile = vi.fn(async () => {});
		const app = {
			vault: { getAbstractFileByPath: vi.fn(() => file) },
			workspace: { getLeaf: vi.fn(() => ({ openFile })), openLinkText: vi.fn(async () => {}) },
		};
		const modal = new SkillManageModal(app as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { storeViews: unknown[] }).storeViews = [makeView()];
		modal.open();

		const openVault = findButton('打开库内版本');
		await openVault?.click();
		expect(app.vault.getAbstractFileByPath).toHaveBeenCalledWith('.ratel/skills/my-skill/SKILL.md');
		expect(openFile).toHaveBeenCalledWith(file);
		expect(app.workspace.openLinkText).not.toHaveBeenCalled();
	});

	it('卸载成功 - 同时清理 skillEnabled 与脚本信任', async () => {
		ui.buttons.length = 0;
		ui.rows.length = 0;
		const plugin = makePlugin([]);
		plugin.settings.skillEnabled['daily-ledger'] = true;
		plugin.settings.trustedScripts = ['daily-ledger/scripts/report.js', 'other/scripts/x.js'];
		const modal = openModal(plugin);
		(modal as unknown as { globalError: unknown }).globalError = new Error('stale global error');

		const action = (modal as unknown as { uninstallEntry: (v: unknown) => Promise<void> }).uninstallEntry(
			makeView(),
		);
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '卸载')).toBe(true);
		await action;

		expect(plugin.skillInstaller.uninstall).toHaveBeenCalledWith('daily-ledger');
		expect(plugin.settings.skillEnabled['daily-ledger']).toBeUndefined();
		expect(plugin.settings.trustedScripts).toEqual(['other/scripts/x.js']);
		expect(plugin.reloadSkills).toHaveBeenCalled();
		expect((modal as unknown as { globalError: unknown }).globalError).toBeNull();
	});

	it('卸载失败 - 行已消失时顶部横幅仍可见', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillInstaller.uninstall.mockRejectedValue(new Error('injected uninstall failure'));
		const modal = openModal(plugin);

		const action = (modal as unknown as { uninstallEntry: (v: unknown) => Promise<void> }).uninstallEntry(
			makeView(),
		);
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '卸载')).toBe(true);
		await action;

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts.some((text) => text.includes('injected uninstall failure'))).toBe(true);
		expect((modal as unknown as { rowError: { name: string } | null }).rowError?.name).toBe('daily-ledger');
	});

	it('回滚失败 - 顶部横幅可见', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillInstaller.rollback.mockRejectedValue(new Error('injected rollback failure'));
		const modal = openModal(plugin);

		const action = (modal as unknown as { rollbackEntry: (v: unknown) => Promise<void> }).rollbackEntry(
			makeView(),
		);
		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '回滚')).toBe(true);
		await action;

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts.some((text) => text.includes('injected rollback failure'))).toBe(true);
		expect((modal as unknown as { rowError: { name: string } | null }).rowError?.name).toBe('daily-ledger');
	});

	it('检查更新失败 - 出错误横幅且按钮保持可重试', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillIndex.load.mockResolvedValue({ index: null, source: 'none', error: 'network' } as never);
		const modal = openModal(plugin);

		await (modal as unknown as { checkUpdates: () => Promise<void> }).checkUpdates();

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts).toContain('检查更新失败');
		expect(texts.some((text) => text.includes('无法连接技能索引地址'))).toBe(true);
		const checkButton = findButton('检查更新');
		expect(checkButton?.disabled).toBe(false);
	});

	it('确认弹窗打开即占忙态 - 双击只开一个确认且只安装一次', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillInstaller.install.mockResolvedValue({
			kind: 'installed',
			version: '1.2.0',
			trustedScripts: [],
		});
		const modal = openModal(plugin);
		const entry = makeEntry();

		const install = (modal as unknown as {
			installEntry: (e: unknown) => Promise<void>;
		}).installEntry.bind(modal);
		const before = ui.modals.length;
		const first = install(entry);
		const second = install(entry);
		expect(ui.modals).toHaveLength(before + 1);
		expect((modal as unknown as { pendingName: string | null }).pendingName).toBe('daily-ledger');

		const confirm = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(confirm.contentEl, '安装')).toBe(true);
		await Promise.all([first, second]);

		expect(plugin.skillInstaller.install).toHaveBeenCalledTimes(1);
		expect((modal as unknown as { pendingName: string | null }).pendingName).toBeNull();
	});

	it('beta fixture - 内置旧版与待清理合并 - 重叠期不重复行', () => {
		ui.buttons.length = 0;
		ui.toggles.length = 0;
		const betaIndex = JSON.parse(
			readFileSync(path.join(process.cwd(), 'tests/fixtures/skill-index-beta.json'), 'utf-8'),
		) as { schemaVersion: 1; updatedAt: string; skills: unknown[] };
		const builtin = (name: string): Skill =>
			({
				manifest: {
					name,
					version: '1.6.0',
					description: `${name} 内置版`,
					activation: 'auto',
				},
				source: 'builtin',
				instructions: '内置正文',
				dir: `/plugin/skills/${name}`,
			}) as Skill;
		const plugin = makePlugin([builtin('install-diary-plugins'), builtin('diary-month-ledger')]);
		plugin.builtinRetirement.retained = [
			{ name: 'diary-month-ledger', reason: 'modified', dir: '/tmp/diary-month-ledger' },
		];
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { storeViews: unknown[] }).storeViews = [makeView('diary-month-ledger')];
		(modal as unknown as { indexResult: unknown }).indexResult = {
			index: betaIndex,
			source: 'network',
		};
		modal.open();

		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		const texts = collectText(contentEl);
		expect(texts).toContain('内置旧版');
		expect(texts).toContain('待清理');
		// 两个内置技能各一行,待清理标记合并,不再重复出第三行。
		expect(findAllByClass(contentEl, 'ratel-skill-row')).toHaveLength(2);

		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const storeTexts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(storeTexts).toContain('测试版');
		expect(storeTexts).toContain('未安装');
	});

	it('空态不与孤儿/待清理并存', () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.builtinRetirement.retained = [
			{ name: 'pending-skill', reason: 'deleteFailed', dir: '/tmp/pending-skill' },
		];
		const modal = openModal(plugin);
		(modal as unknown as { storeViews: unknown[] }).storeViews = [makeView('orphan-skill')];
		(modal as unknown as { renderBody: () => void }).renderBody();

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts).not.toContain('还没有技能');
		expect(texts).toContain('清单孤儿');
		expect(texts).toContain('待清理');
	});

	it('行点击 - 进入同一 Modal 内详情 - 隐藏 Tab 与底栏', async () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		findAllByClass(contentEl, 'ratel-skill-row')[0]!.onclick?.();
		await waitForDetailFiles(modal, 'my-skill');

		expect((modal as unknown as { detailName: string | null }).detailName).toBe('my-skill');
		expect((modal as unknown as { modalEl: FakeEl }).modalEl.classList.contains('is-detail')).toBe(true);
		expect(findAllByClass(contentEl, 'ratel-skill-tabs')).toHaveLength(0);
		const texts = collectText(contentEl);
		expect(texts).toContain('说明');
		expect(texts).toContain('文件');
		expect(texts).toContain('元数据');
		expect(texts).toContain('正文');
		expect(texts).toContain('没有 references 文件');
	});

	it('内置详情 - 文件空态 - 不显示在文件中打开', async () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([BUILTIN_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		findAllByClass(contentEl, 'ratel-skill-row')[0]!.onclick?.();
		await waitForDetailFiles(modal, 'ratel-config');

		const texts = collectText(contentEl);
		expect(texts).toContain('没有 references 文件');
		expect(texts).toContain('没有 scripts；此技能不运行脚本');
		expect(texts).not.toContain('完整路径');
		expect(findButton('复制路径')).toBeTruthy();
		expect(texts).not.toContain('在文件中打开');
		// 说明区把 Markdown 标题/列表渲染成结构,而不是原样显示 #。
		expect(texts).toContain('何时使用');
		expect(texts).toContain('第一条');
	});

	it('返回 - 焦点回到原行 - 详情态清除', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		const focus = vi.fn();
		const getById = vi.fn(() => ({ focus }));
		(contentEl as unknown as { ownerDocument: unknown }).ownerDocument = { getElementById: getById };

		findAllByClass(contentEl, 'ratel-skill-row')[0]!.onclick?.();
		expect(getById).toHaveBeenLastCalledWith('ratel-skill-back');
		const back = findAllByClass(contentEl, 'ratel-skill-back')[0]!;
		back.onclick?.();

		expect(getById).toHaveBeenLastCalledWith('ratel-skill-row-my-skill');
		expect((modal as unknown as { modalEl: FakeEl }).modalEl.classList.contains('is-detail')).toBe(false);
	});

	it('行内开关与 ⋯ 不触发详情', () => {
		ui.buttons.length = 0;
		ui.toggles.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;

		const stop = vi.fn();
		ui.toggles[0]!.toggleEl.dispatch('click', { stopPropagation: stop, preventDefault: vi.fn() });
		expect(stop).toHaveBeenCalled();
		expect((modal as unknown as { detailName: string | null }).detailName).toBeNull();

		const more = findAllByClass(contentEl, 'ratel-skill-more')[0]!;
		const moreStop = vi.fn();
		more.onclick?.({ stopPropagation: moreStop, preventDefault: vi.fn() });
		expect(moreStop).toHaveBeenCalled();
		expect((modal as unknown as { detailName: string | null }).detailName).toBeNull();
		expect((modal as unknown as { menuFor: string | null }).menuFor).toBe('row:my-skill');
	});

	it('键盘 Enter/Space - 进入详情', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		const preventDefault = vi.fn();

		findAllByClass(contentEl, 'ratel-skill-row')[0]!.onkeydown?.({
			key: 'Enter',
			stopPropagation: vi.fn(),
			preventDefault,
		});
		expect(preventDefault).toHaveBeenCalled();
		expect((modal as unknown as { detailName: string | null }).detailName).toBe('my-skill');

		findAllByClass(contentEl, 'ratel-skill-back')[0]!.onclick?.();
		findAllByClass(contentEl, 'ratel-skill-row')[0]!.onkeydown?.({
			key: ' ',
			stopPropagation: vi.fn(),
			preventDefault,
		});
		expect((modal as unknown as { detailName: string | null }).detailName).toBe('my-skill');
	});

	it('商店行点击 - 未安装走安装确认 - 已安装进详情', async () => {
		ui.buttons.length = 0;
		const entry = makeEntry();
		const plugin = makePlugin([]);
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { storeViews: unknown[] }).storeViews = [];
		(modal as unknown as { indexResult: unknown }).indexResult = {
			index: { schemaVersion: 1, updatedAt: '', skills: [entry] },
			source: 'network',
		};
		modal.open();
		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');

		const before = ui.modals.length;
		findAllByClass((modal as unknown as { contentEl: FakeEl }).contentEl, 'ratel-skill-row')[0]!.onclick?.();
		expect(ui.modals).toHaveLength(before + 1);
		expect((modal as unknown as { detailName: string | null }).detailName).toBeNull();
		await clickByText(ui.modals[ui.modals.length - 1]!.contentEl, '取消');
		await flush();

		// 已安装项:点击进入详情,不再弹安装确认。
		const installedPlugin = makePlugin([
			{
				manifest: { name: 'daily-ledger', version: '1.0.0', description: '每日台账' },
				source: 'global',
				instructions: '已安装正文',
				dir: '/tmp/daily-ledger',
			} as Skill,
		]);
		const installedModal = new SkillManageModal({} as never, installedPlugin as never);
		(installedModal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(installedModal as unknown as { storeViews: unknown[] }).storeViews = [makeView()];
		(installedModal as unknown as { indexResult: unknown }).indexResult = {
			index: { schemaVersion: 1, updatedAt: '', skills: [entry] },
			source: 'network',
		};
		installedModal.open();
		(installedModal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const modalsBefore = ui.modals.length;
		findAllByClass(
			(installedModal as unknown as { contentEl: FakeEl }).contentEl,
			'ratel-skill-row',
		)[0]!.onclick?.();
		expect(ui.modals).toHaveLength(modalsBefore);
		expect((installedModal as unknown as { detailName: string | null }).detailName).toBe('daily-ledger');
	});

	it('文件区 - references 只读预览 - scripts 只列不跑', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL]);
		plugin.vault.readFile.mockResolvedValue('# 流程图\n\n- 步骤一');
		const modal = openModal(plugin);
		const state = modal as unknown as {
			detailName: string | null;
			detailFiles: unknown;
			detailFilesFor: string | null;
			renderBody: () => void;
		};
		state.detailName = 'my-skill';
		state.detailFiles = {
			references: [{ rel: 'references/flow.md', size: 2048 }],
			scripts: [{ rel: 'scripts/run.js', size: 100 }],
		};
		state.detailFilesFor = 'my-skill';
		state.renderBody();

		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		let texts = collectText(contentEl);
		expect(texts).toContain('references/flow.md');
		expect(texts).toContain('2.0 KB');
		expect(texts).toContain('100 B');
		expect(texts).toContain('只读 · 预览');
		expect(texts).toContain('可执行 · 需授权');
		expect(texts).not.toContain('运行');

		const fileRows = findAllByClass(contentEl, 'ratel-skill-file-row');
		expect(fileRows[0]?.className).toContain('is-link');
		expect(fileRows[1]?.className).not.toContain('is-link');

		fileRows[0]!.onclick?.();
		await flush();
		expect(plugin.vault.readFile).toHaveBeenCalledWith('.ratel/skills/my-skill/references/flow.md');
		texts = collectText(contentEl);
		expect(texts).toContain('流程图');
		expect(texts).toContain('步骤一');
		expect(findAllByClass(contentEl, 'ratel-skill-md').length).toBeGreaterThan(0);
	});

	it('索引 404 - 托管清单读取失败也不改判为网络不可达', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		plugin.skillIndex.load.mockResolvedValue({ index: null, source: 'none', error: 'notFound' } as never);
		plugin.skillInstaller.describeInstalled.mockRejectedValue(new Error('injected state failure'));
		const modal = new SkillManageModal({} as never, plugin as never);
		modal.open();
		await flush();
		await flush();

		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts.some((text) => text.includes('索引未发布'))).toBe(true);
		expect(texts.some((text) => text.includes('网络不可达'))).toBe(false);
	});

	it('Header 副标题 - 只留计数与启用数 - 不再写优先级', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const titleTexts = collectText(findAllByClass(modal.contentEl as unknown as FakeEl, 'ratel-ext-head')[0]!);
		expect(titleTexts).toContain('共 1 个技能 · 1 个已启用');
		expect(titleTexts.some((text) => text.includes('优先级'))).toBe(false);
	});

	it('Tab 结构 - 三个原生 button - 无更新不显示计数徽标', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL, BUILTIN_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		const tabs = findAllByClass(contentEl, 'ratel-skill-tab');
		expect(tabs).toHaveLength(3);
		expect(tabs.every((tab) => tab.tag === 'button')).toBe(true);
		expect(findAllByClass(contentEl, 'ratel-skill-tab-count')).toHaveLength(0);
		expect(findAllByClass(contentEl, 'ratel-skill-foot')).toHaveLength(1);
		expect(findAllByClass(contentEl, 'ratel-ext-head')).toHaveLength(1);
		expect(findAllByClass(contentEl, 'ratel-ext-brand')).toHaveLength(1);
		expect(findAllByClass(contentEl, 'ratel-ext-symbol')).toHaveLength(2);
	});

	it('列表以行内徽标区分来源，避免重复的分区标题', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL, BUILTIN_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		const titles = findAllByClass(contentEl, 'ratel-skill-section-title').map((el) => el.textContent);
		expect(titles).toEqual([]);
		const tags = findAllByClass(contentEl, 'ratel-skill-tag').map((el) => el.textContent);
		expect(tags.filter((text) => text === '内置')).toHaveLength(1);
	});

	it('详情元数据 - 只留来源/版本/激活 - 无值不显示使用/策略/警告 - 无完整路径', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		findAllByClass(contentEl, 'ratel-skill-row')[0]?.onclick?.();

		const texts = collectText(contentEl);
		expect(texts).toContain('来源');
		expect(texts).toContain('版本');
		expect(texts).toContain('激活');
		expect(texts).not.toContain('完整路径');
		expect(texts).not.toContain('使用次数');
		expect(texts).not.toContain('更新策略');
		expect(texts).not.toContain('Warnings');
		// 完整路径改由详情 ⋯ 的「复制路径」承接。
		expect(findButton('复制路径')).toBeTruthy();
	});

	it('详情元数据 - 有使用次数才显示 - 官方渠道才显示更新策略与警告', () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([GLOBAL_SKILL]);
		plugin.usageStats.getAll = () => ({ skills: { 'daily-ledger': 3 } });
		const view = makeView();
		view.drift = true;
		const modal = new SkillManageModal({} as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { storeViews: unknown[] }).storeViews = [view];
		modal.open();

		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		findAllByClass(contentEl, 'ratel-skill-row')[0]?.onclick?.();
		const texts = collectText(contentEl);
		expect(texts).toContain('使用次数');
		expect(texts).toContain('3');
		expect(texts).toContain('更新策略');
		expect(texts).toContain('Warnings');
		expect(texts).not.toContain('完整路径');
	});

	it('在文件中打开 - vault 用 openFile(SKILL.md) - 不调用 openLinkText', async () => {
		ui.buttons.length = 0;
		ui.notices.length = 0;
		const file = new TFile();
		file.path = '.ratel/skills/my-skill/SKILL.md';
		const openFile = vi.fn(async () => {});
		const app = {
			vault: { getAbstractFileByPath: vi.fn(() => file) },
			workspace: { getLeaf: vi.fn(() => ({ openFile })), openLinkText: vi.fn() },
		};
		const modal = openModal(makePlugin([VAULT_SKILL]), app);
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		findAllByClass(contentEl, 'ratel-skill-row')[0]?.onclick?.();

		await findButton('在文件中打开')?.click();
		expect(app.vault.getAbstractFileByPath).toHaveBeenCalledWith('.ratel/skills/my-skill/SKILL.md');
		expect(openFile).toHaveBeenCalledWith(file);
		expect(app.workspace.openLinkText).not.toHaveBeenCalled();
	});

	it('在文件中打开 - vault 文件缺失 - Notice 提示且不调用 openLinkText', async () => {
		ui.buttons.length = 0;
		ui.notices.length = 0;
		const app = {
			vault: { getAbstractFileByPath: vi.fn(() => null) },
			workspace: { openLinkText: vi.fn() },
		};
		const modal = openModal(makePlugin([VAULT_SKILL]), app);
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		findAllByClass(contentEl, 'ratel-skill-row')[0]?.onclick?.();

		await findButton('在文件中打开')?.click();
		expect(app.workspace.openLinkText).not.toHaveBeenCalled();
		expect(ui.notices.some((text) => text.includes('找不到技能文件'))).toBe(true);
	});

	it('在文件中打开 - global/builtin 走 shell.openPath - 不调用 openLinkText', async () => {
		const originalWindow = (globalThis as unknown as { window?: unknown }).window;
		const openPath = vi.fn(async () => '');
		(globalThis as unknown as { window?: unknown }).window = {
			require: () => ({ shell: { openPath } }),
		};
		try {
			ui.buttons.length = 0;
			const globalApp = { workspace: { openLinkText: vi.fn() } };
			const globalModal = openModal(makePlugin([GLOBAL_SKILL]), globalApp);
			const globalContent = (globalModal as unknown as { contentEl: FakeEl }).contentEl;
			findAllByClass(globalContent, 'ratel-skill-row')[0]?.onclick?.();
			await findButton('在文件中打开')?.click();
			expect(openPath).toHaveBeenCalledWith('/tmp/daily-ledger');
			expect(globalApp.workspace.openLinkText).not.toHaveBeenCalled();

			// builtin 详情按既有口径不展示「在文件中打开」,直接验证底层分流。
			const builtinModal = openModal(makePlugin([BUILTIN_SKILL]));
			(builtinModal as unknown as { openSkillInFile: (skill: Skill) => void }).openSkillInFile(
				BUILTIN_SKILL,
			);
			expect(openPath).toHaveBeenCalledWith('/plugin/skills/ratel-config');
		} finally {
			(globalThis as unknown as { window?: unknown }).window = originalWindow;
		}
	});
});

describe('技能商店 v2 样式契约', () => {
	const css = readFileSync(path.join(process.cwd(), 'styles.css'), 'utf8');

	it('扩展导航 - 36px 透明底 - 选中项使用主题强调色 - count 18px', () => {
		const tabs = cssBlock(css, '.ratel-skill-tabs {');
		expect(tabs).toContain('background: transparent');

		const tab = cssBlock(css, '.ratel-skill-manage-modal .ratel-skill-tabs button.ratel-skill-tab {');
		expect(tab).toContain('height: 36px');
		expect(tab).toContain('background: transparent');
		expect(tab).toContain('border: 0');
		expect(tab).toContain('box-shadow: none');
		// 不能残留 Obsidian 默认按钮灰底。
		expect(tab).not.toContain('--interactive-normal');

		const active = cssBlock(
			css,
			'.ratel-skill-manage-modal .ratel-extension-rail .ratel-skill-tabs button.ratel-skill-tab.is-active,',
		);
		expect(active).toContain('color: var(--text-accent)');
		expect(active).toContain('background: var(--background-modifier-active-hover)');

		const count = cssBlock(css, '.ratel-skill-tab-count {');
		expect(count).toContain('height: 18px');
		expect(count).toContain('line-height: 18px');
	});

	it('原生开关 - 宿主控制轨道和圆点 - 只固定行内布局，不叠加位移', () => {
		const track = cssBlock(css, '.ratel-skill-manage-modal .ratel-skill-toggle {');
		expect(track).toContain('flex: 0 0 auto');
		expect(track).toContain('margin: 0');
		// 宿主拥有独立的 translate，叠加 transform 会让启用态圆点滑出轨道。
		for (const [, rules] of css.matchAll(/\.ratel-skill-toggle[^{}]*\{([^{}]*)\}/g)) {
			expect(rules).not.toMatch(/\b(?:width|height|transform|translate|inset|left|right|top|bottom)\s*:/);
		}
	});

	it('行内 ⋯ - 始终可见 - hover / focus-within 不移位', () => {
		const hidden = cssBlock(css, '.ratel-skill-row .ratel-skill-more {');
		expect(hidden).toContain('opacity: 1');

		const hover = cssBlock(css, '.ratel-skill-row:hover .ratel-skill-more');
		expect(hover).toContain('opacity: 1');
		const focus = cssBlock(css, '.ratel-skill-row:focus-within .ratel-skill-more');
		expect(focus).toContain('opacity: 1');

		const icon = cssBlock(css, '.ratel-skill-manage-modal button.ratel-skill-icon-btn {');
		expect(icon).toContain('width: 28px');
		expect(icon).toContain('height: 28px');
		expect(icon).toContain('background: transparent');
	});

	it('Header / Footer / Modal 尺寸', () => {
		const title = cssBlock(css, '.ratel-skill-manage-modal .modal-title {');
		expect(title).toContain('font-size: 18px');
		const sub = cssBlock(css, '.ratel-skill-sub {');
		expect(sub).toContain('font-size: 13px');

		const modal = cssBlock(css, '.modal.ratel-skill-manage-modal {');
		expect(modal).toContain('max-height: 90vh');
		expect(modal).toContain('padding: 0');

		const foot = cssBlock(css, '\n.ratel-skill-foot {');
		expect(foot).toContain('min-height: 56px');
		expect(foot).toContain('padding: 0 22px');
		expect(foot).toContain('background: var(--background-primary)');
		expect(foot).not.toContain('--background-secondary');

		const row = cssBlock(css, '.ratel-skill-row {');
		expect(row).toContain('min-height: 86px');
		expect(row).toContain('padding: 12px');
	});

	it('离线卡 - max-width 560 / padding 16', () => {
		const card = cssBlock(css, '.ratel-skill-offline-card {');
		expect(card).toContain('max-width: 560px');
		expect(card).toContain('padding: 16px');
	});
});

describe('商店确认弹窗', () => {
	it('推荐技能确认 - 含未审核/脚本/peers 提示 - 取消返回 false', async () => {
		const promise = showSkillInstallConfirmModal({} as never, {
			entry: {
				name: 'daily-ledger',
				channel: 'recommended',
				status: 'active',
				description: '每日台账',
				package: '@acme/ratel-skill-daily-ledger',
				version: '1.2.0',
				integrity: 'sha512-x',
				minAppVersion: '1.6.0',
				hasScripts: true,
				peers: ['weekly-review'],
				repo: 'https://github.com/acme/skill-daily-ledger',
				license: 'MIT',
			},
			peersMissing: ['weekly-review'],
		});
		const modal = ui.modals[ui.modals.length - 1]!;
		const texts = collectText(modal.contentEl);
		expect(texts.some((text) => text.includes('未审核、未签名'))).toBe(true);
		expect(texts.some((text) => text.includes('脚本'))).toBe(true);
		expect(texts.some((text) => text.includes('weekly-review'))).toBe(true);

		expect(await clickByText(modal.contentEl, '取消')).toBe(true);
		await expect(promise).resolves.toBe(false);
	});

	it('确认按钮 - 返回 true', async () => {
		const promise = showSkillInstallConfirmModal({} as never, {
			entry: {
				name: 'daily-ledger',
				channel: 'official',
				status: 'active',
				description: '每日台账',
				package: '@acme/ratel-skill-daily-ledger',
				version: '1.2.0',
				integrity: 'sha512-x',
				minAppVersion: '1.6.0',
				hasScripts: false,
			},
			peersMissing: [],
		});
		const modal = ui.modals[ui.modals.length - 1]!;
		expect(await clickByText(modal.contentEl, '安装')).toBe(true);
		await expect(promise).resolves.toBe(true);
	});
});

describe('MCP 服务列表', () => {
	it('未接入时直接显示三种连接方式，不显示旧列表说明', () => {
		ui.buttons.length = 0;
		const modal = new SkillManageModal({} as never, makePlugin([]) as never, 'mcp');
		modal.open();
		const content = modal.contentEl as unknown as FakeEl;
		expect(findAllByClass(content, 'ratel-mcp-empty')).toHaveLength(1);
		expect(findAllByClass(content, 'ratel-mcp-choice')).toHaveLength(3);
		expect(collectText(content).join('')).not.toContain('已安装（0）');
	});

	it('已连接、异常与停用分开计数，可筛选服务并展开工具', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		Object.assign(plugin.settings, { mcpServers: ['git','doc','time'].map(id => ({
			id, label: id, transport: 'http', enabled: id !== 'time',
		})) });
		Object.assign(plugin, { mcpHost: { getStatus: (id: string) => id === 'git' ? 'online' : 'offline', getLastError: () => 'ETIMEDOUT internal' },
			tools: { definitions: () => [{name:'mcp__git__search'}] } });
		const modal = new SkillManageModal({secretStorage:{getSecret:()=>null}} as never, plugin as never, 'mcp');
		modal.open();
		const content = modal.contentEl as unknown as FakeEl;
		expect(collectText(content)).toContain('1 个已连接 · 1 个连接失败');
		expect(findAllByClass(content, 'ratel-mcp-service')).toHaveLength(3);
		await findButton('工具 1')!.click();
		expect(collectText(content)).toContain('search');
		await clickByText(content, '异常 1');
		expect(findAllByClass(content, 'ratel-mcp-service')).toHaveLength(1);
		expect(collectText(content)).toContain('doc');
		expect(ui.rows.some(r => r.desc === 'HTTP · 连接超时')).toBe(true);
		expect(collectText(content)).not.toContain('time');
	});
});
