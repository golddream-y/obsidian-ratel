/**
 * @file tests/ui/settings/chat-profile-delete-modal.test.ts
 * @description 删除确认弹窗 — 宿主 Modal 结构、标题/正文/按钮文案与取消默认焦点
 * @module tests/ui/settings/chat-profile-delete-modal
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';

// 关键路径:node 环境没有 DOM,Modal/ButtonComponent 用最小桩;只验证结构装配与焦点，
// 不验证真实弹窗外观（那部分属于 Sandbox 预览库的真实入口验证）。
const captured = vi.hoisted(() => ({
	modals: [] as Array<{
		titleEl: { setText: ReturnType<typeof vi.fn> };
		contentEl: {
			empty: ReturnType<typeof vi.fn>;
			addClass: ReturnType<typeof vi.fn>;
			createEl: ReturnType<typeof vi.fn>;
			createDiv: ReturnType<typeof vi.fn>;
		};
		closed: boolean;
	}>,
	buttons: [] as Array<{
		text: string;
		destructive: boolean;
		buttonEl: { focus: ReturnType<typeof vi.fn> };		handler: (() => void) | null;
	}>,
	paragraphs: [] as Array<{ text: string; cls?: string }>,
	buttonContainers: [] as Array<{ cls?: string }>,
}));

vi.mock('obsidian', () => {
	class FakeButton {
		text = '';
		destructive = false;
		buttonEl = { focus: vi.fn() };
		handler: (() => void) | null = null;
		constructor(_el: unknown) {
			captured.buttons.push(this);
		}
		setButtonText(text: string) {
			this.text = text;
			return this;
		}
		setDestructive() {
			this.destructive = true;
			return this;
		}
		onClick(handler: () => void) {
			this.handler = handler;
			return this;
		}
	}
	class FakeModal {
		contentEl = {
			empty: vi.fn(),
			addClass: vi.fn(),
			createEl: (_tag: string, opts?: { text?: string; cls?: string }) => {
				captured.paragraphs.push({ text: opts?.text ?? '', cls: opts?.cls });
				return {};
			},
			createDiv: (opts?: { cls?: string }) => {
				captured.buttonContainers.push({ cls: opts?.cls });
				return {};
			},
		};
		titleEl = { setText: vi.fn() };
		closed = false;
		constructor(_app: unknown) {
			captured.modals.push(
				this as unknown as (typeof captured.modals)[number],
			);
		}
		open() {
			(this as unknown as { onOpen?: () => void }).onOpen?.();
		}
		close() {
			this.closed = true;
		}
	}
	class FakeNotice {
		constructor(_message: unknown, _duration?: number) {}
	}
	return {
		Modal: FakeModal,
		ButtonComponent: FakeButton,
		Notice: FakeNotice,
	};
});

import { showChatProfileDeleteConfirm } from '../../../src/ui/settings/chat-profile-delete-modal';
import { buildChatProfileDeleteConfirmText } from '../../../src/settings/chat-profile-delete';

/** 取最近一次打开弹窗的按钮（取消、删除）。 */
function lastButtons() {
	const [cancel, confirm] = captured.buttons.slice(-2);
	if (!cancel || !confirm) throw new Error('按钮未创建');
	return { cancel, confirm };
}

describe('ChatProfileDeleteConfirmModal', () => {
	beforeEach(() => {
		captured.modals.length = 0;
		captured.buttons.length = 0;
		captured.paragraphs.length = 0;
		captured.buttonContainers.length = 0;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('删当前套 - 标题正文与「删除并切换」按钮 - 取消默认获得焦点 - 不提供撤销', () => {
		vi.useFakeTimers();
		const text = buildChatProfileDeleteConfirmText({
			profileName: '甲',
			wasActive: true,
			nextActiveName: '乙',
		});
		const onConfirm = vi.fn();

		showChatProfileDeleteConfirm({} as App, text, onConfirm);

		const modal = captured.modals.at(-1)!;
		expect(modal.titleEl.setText).toHaveBeenCalledWith('删除「甲」？');
		// 正文只走普通段落:交给宿主 Modal 排版,不套设置行。
		expect(captured.paragraphs.map((item) => item.text)).toEqual([
			'配置与相关设置会一起移除。',
			'删除后将切换到「乙」。',
		]);
		// 按钮放在宿主标准的 modal-button-container 里,宽度与间距由主题给。
		expect(captured.buttonContainers.at(-1)?.cls).toBe('modal-button-container');

		const { cancel, confirm } = lastButtons();
		expect(captured.buttons).toHaveLength(2);
		expect(cancel.text).toBe('取消');
		expect(confirm.text).toBe('删除并切换');
		expect(confirm.destructive).toBe(true);
		expect(captured.buttons.some((btn) => btn.text === '撤销')).toBe(false);

		// 关键路径:焦点必须落在取消上,危险按钮不接收默认回车。
		vi.runAllTimers();
		expect(cancel.buttonEl.focus).toHaveBeenCalledTimes(1);
		expect(confirm.buttonEl.focus).not.toHaveBeenCalled();
	});

	it('删非当前套 - 按钮为「删除」 - 点确认后关闭并回调', () => {
		vi.useFakeTimers();
		const text = buildChatProfileDeleteConfirmText({
			profileName: '丙',
			wasActive: false,
		});
		const onConfirm = vi.fn();

		showChatProfileDeleteConfirm({} as App, text, onConfirm);
		const modal = captured.modals.at(-1)!;
		const { confirm } = lastButtons();
		expect(confirm.text).toBe('删除');

		confirm.handler?.();
		expect(modal.closed).toBe(true);
		expect(onConfirm).toHaveBeenCalledTimes(1);
	});

	it('取消按钮 - 只关闭弹窗 - 不触发删除', () => {
		vi.useFakeTimers();
		const text = buildChatProfileDeleteConfirmText({
			profileName: '甲',
			wasActive: false,
		});
		const onConfirm = vi.fn();

		showChatProfileDeleteConfirm({} as App, text, onConfirm);
		const modal = captured.modals.at(-1)!;
		const { cancel } = lastButtons();

		cancel.handler?.();
		expect(modal.closed).toBe(true);
		expect(onConfirm).not.toHaveBeenCalled();
	});
});
