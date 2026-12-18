/**
 * @file tests/ui/skills/skill-store-modal.test.ts
 * @description 技能商店单列 Tab Modal 回归 — 二次确认重置、忙态互斥、离线态与确认弹窗(S-SKILL-STORE §10)
 * @module tests/ui/skills/skill-store-modal
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** 测试共享的假 DOM 与 Modal 记录。 */
const ui = vi.hoisted(() => ({
	modals: [] as FakeModal[],
	buttons: [] as FakeButton[],
	toggles: [] as { value: boolean }[],
	rows: [] as { name: string; desc: string }[],
}));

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
	onclick: (() => void) | null;
	empty(): void;
	addClass(cls: string): void;
	setText(text: string): void;
	setAttribute(name: string, value: string): void;
	getAttribute(name: string): string | null;
	createEl(tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeEl;
	createDiv(options?: { cls?: string; text?: string }): FakeEl;
	createSpan(options?: { cls?: string; text?: string }): FakeEl;
}

interface FakeButton {
	text: string;
	disabled: boolean;
	click(): Promise<void>;
}

vi.mock('obsidian', () => {
	class El implements FakeEl {
		tag: string;
		textContent = '';
		className = '';
		children: FakeEl[] = [];
		attrs: Record<string, string> = {};
		onclick: (() => void) | null = null;
		constructor(tag = 'div') {
			this.tag = tag;
		}
		empty(): void {
			this.children = [];
			this.textContent = '';
			this.attrs = {};
		}
		addClass(cls: string): void {
			this.className = `${this.className} ${cls}`.trim();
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
		buttonEl = { addClass: (_cls: string): void => {} };
		private handler: (() => unknown) | null = null;
		constructor() {
			ui.buttons.push(this);
		}
		setButtonText(text: string): this {
			this.text = text;
			return this;
		}
		setDisabled(value = true): this {
			this.disabled = value;
			return this;
		}
		setDestructive(): this {
			return this;
		}
		setCta(): this {
			return this;
		}
		setClass(_cls: string): this {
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
		constructor() {
			ui.toggles.push(this);
		}
		setValue(value: boolean): this {
			this.value = value;
			return this;
		}
		onChange(_handler: (value: boolean) => unknown): this {
			return this;
		}
	}

	class Setting {
		private row = { name: '', desc: '' };
		constructor(_container: unknown) {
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

	class Notice {
		constructor(_message?: unknown) {}
	}

	return {
		Modal,
		Setting,
		Notice,
		ButtonComponent: Button,
		ToggleComponent: Toggle,
		App: class {},
	};
});

import { SkillManageModal } from '../../../src/ui/skills/SkillManageModal';
import { showSkillInstallConfirmModal } from '../../../src/ui/skills/SkillStoreModals';
import type { Skill } from '../../../src/skills/types';

/** 等待异步加载/渲染落地。 */
function flush(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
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

/** 在元素树中找按钮并点击。 */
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

/** 构造假的插件依赖。 */
function makePlugin(skills: Skill[]) {
	return {
		manifest: { version: '1.6.0' },
		settings: { skillEnabled: {} as Record<string, boolean>, trustedScripts: [] as string[] },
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
		vault: { trashFolder: vi.fn(async () => {}) },
		reloadSkills: vi.fn(async () => 0),
		saveSettings: vi.fn(async () => {}),
	};
}

/** 构造已加载完成的 Modal(跳过联网)。 */
function openModal(plugin: ReturnType<typeof makePlugin>): SkillManageModal {
	const modal = new SkillManageModal({} as never, plugin as never);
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

describe('技能管理 Modal 交互回归', () => {
	it('删除二次确认 - 重新渲染后重置 - 不会一次点击就删除', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL]);
		const modal = openModal(plugin);

		let deleteButton = ui.buttons.find((button) => button.text === '删除');
		expect(deleteButton).toBeTruthy();
		await deleteButton?.click();
		expect(plugin.vault.trashFolder).not.toHaveBeenCalled();

		// 模拟商店加载/操作触发的整栏重建:确认态必须失效。
		ui.buttons.length = 0;
		(modal as unknown as { renderBody: () => void }).renderBody();
		deleteButton = ui.buttons.find((button) => button.text === '删除');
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
		const deleting = deleteButton!.click();
		await flush();
		expect((modal as unknown as { busyName: string | null }).busyName).toBe('my-skill');
		expect((modal as unknown as { globalError: unknown }).globalError).toBeNull();
		release();
		await deleting;
		expect((modal as unknown as { busyName: string | null }).busyName).toBeNull();
		expect(plugin.vault.trashFolder).toHaveBeenCalledTimes(1);
	});

	it('安装进行中 - 卸载/回滚/检查更新一律拒绝 - 不弹确认也不写清单', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([]);
		const modal = openModal(plugin);
		const view = {
			name: 'daily-ledger',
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
			changed: [],
			dir: '/tmp/daily-ledger',
			canRollback: true,
			update: undefined,
		};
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
		const entry = {
			name: 'daily-ledger',
			channel: 'official',
			status: 'active',
			description: '每日台账',
			package: '@acme/ratel-skill-daily-ledger',
			version: '1.2.0',
			integrity: 'sha512-x',
			minAppVersion: '1.6.0',
			hasScripts: false,
		};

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

		const deleteBtn = ui.buttons.find((button) => button.text === '删除');
		expect(deleteBtn?.disabled).toBe(true);
		await deleteBtn?.click();

		expect(plugin.vault.trashFolder).not.toHaveBeenCalled();
		expect((modal as unknown as { confirmDeleteName: string | null }).confirmDeleteName).toBeNull();
	});

	it('离线态 - 默认已安装可用 - 商店 Tab 失败提示与重试', async () => {
		ui.buttons.length = 0;
		const plugin = makePlugin([VAULT_SKILL]);
		plugin.skillIndex.load.mockResolvedValue({ index: null, source: 'none', error: 'network' } as never);
		const modal = new SkillManageModal({} as never, plugin as never);
		modal.open();
		await flush();
		await flush();

		expect(plugin.skillIndex.load).toHaveBeenCalled();
		// 默认「已安装」:左栏技能仍可查看全文。
		const installedTexts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(installedTexts).toContain('查看全文');

		(modal as unknown as { switchTab: (tab: string) => void }).switchTab('store');
		const texts = collectText(ui.modals[ui.modals.length - 1]!.contentEl);
		expect(texts.some((text) => text.includes('网络不可达'))).toBe(true);
		expect(ui.buttons.some((button) => button.text === '重试加载商店')).toBe(true);
		expect(ui.buttons.some((button) => button.text === '看已安装')).toBe(true);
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
		expect(ui.buttons.some((button) => button.text === '重试加载商店')).toBe(true);
	});

	it('默认已安装 - Tab 计数只算生效技能 - 孤儿与待清理单独分区', () => {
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
		expect(counts[0]?.textContent).toBe('2');
		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts).toContain('清单孤儿');
		expect(texts).toContain('待清理');
	});

	it('行卡片 - 名称/描述/元信息三行 - 查看全文在元信息内', () => {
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
		expect(collectText(meta!)).toContain('激活：仅手动');
		expect(collectText(meta!)).toContain('查看全文');
	});

	it('测试版 - 商店行标测试版 - 安装确认标测试版', async () => {
		ui.buttons.length = 0;
		const betaEntry = {
			name: 'diary-month-ledger',
			channel: 'official' as const,
			status: 'active' as const,
			description: '日记台账',
			package: '@ratel-works/obsidian-skill-diary-month-ledger',
			version: '1.0.0-beta.1',
			integrity: 'sha512-x',
			minAppVersion: '1.6.0',
			hasScripts: false,
		};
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
				skills: [
					{
						name: 'daily-ledger',
						channel: 'official',
						status: 'active',
						description: '每日台账',
						package: '@acme/ratel-skill-daily-ledger',
						version: '1.1.0',
						integrity: 'sha512-x',
						minAppVersion: '1.6.0',
						hasScripts: false,
					},
				],
			},
			source: 'network',
		};
		modal.open();

		const texts = collectText((modal as unknown as { contentEl: FakeEl }).contentEl);
		expect(texts).toContain('已被库内同名技能覆盖');
		expect(texts.some((text) => text.includes('可更新'))).toBe(false);
		expect(ui.buttons.some((button) => button.text === '更新')).toBe(false);
		expect(ui.buttons.some((button) => button.text === '删除')).toBe(false);
		expect(ui.buttons.some((button) => button.text === '打开库内版本')).toBe(true);
		expect(ui.buttons.some((button) => button.text === '卸载商店版')).toBe(true);
		// 被覆盖行不生效,开关隐藏。
		expect(ui.toggles).toHaveLength(0);
	});

	it('被覆盖项 - 打开库内版本 - 走 vault 相对路径', async () => {
		ui.buttons.length = 0;
		ui.toggles.length = 0;
		const skill = { ...VAULT_SKILL, manifest: { ...VAULT_SKILL.manifest, name: 'daily-ledger' } } as Skill;
		const plugin = makePlugin([skill]);
		const app = { workspace: { openLinkText: vi.fn(async () => {}) } };
		const modal = new SkillManageModal(app as never, plugin as never);
		(modal as unknown as { storeLoaded: boolean }).storeLoaded = true;
		(modal as unknown as { storeViews: unknown[] }).storeViews = [makeView()];
		modal.open();

		const openVault = ui.buttons.find((button) => button.text === '打开库内版本');
		await openVault?.click();
		expect(app.workspace.openLinkText).toHaveBeenCalledWith(
			'.ratel/skills/my-skill/SKILL.md',
			'',
			false,
		);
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
		const checkButton = ui.buttons.find((button) => button.text === '检查更新');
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
		const entry = {
			name: 'daily-ledger',
			channel: 'official',
			status: 'active',
			description: '每日台账',
			package: '@acme/ratel-skill-daily-ledger',
			version: '1.2.0',
			integrity: 'sha512-x',
			minAppVersion: '1.6.0',
			hasScripts: false,
		};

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

	it('展开全文 - aria-expanded 与 aria-controls 同步', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;

		let name = findAllByClass(contentEl, 'ratel-skill-name')[0]!;
		expect(name.getAttribute('aria-expanded')).toBe('false');
		name.onclick?.();
		name = findAllByClass(contentEl, 'ratel-skill-name')[0]!;
		expect(name.getAttribute('aria-expanded')).toBe('true');
		expect(name.getAttribute('aria-controls')).toBe('ratel-skill-detail-my-skill');
	});

	it('整栏重建后 - 焦点还给触发元素', () => {
		ui.buttons.length = 0;
		const modal = openModal(makePlugin([VAULT_SKILL]));
		const contentEl = (modal as unknown as { contentEl: FakeEl }).contentEl;
		const focus = vi.fn();
		const getById = vi.fn(() => ({ focus }));
		(contentEl as unknown as { ownerDocument: unknown }).ownerDocument = { getElementById: getById };

		findAllByClass(contentEl, 'ratel-skill-name')[0]!.onclick?.();

		expect(getById).toHaveBeenCalledWith('ratel-skill-name-my-skill');
		expect(focus).toHaveBeenCalled();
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
