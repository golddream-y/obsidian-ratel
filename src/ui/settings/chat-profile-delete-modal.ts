/**
 * @file src/ui/settings/chat-profile-delete-modal.ts
 * @description 对话配置删除确认弹窗 — 列表行与详情页危险区共用
 * @module ui/settings/chat-profile-delete-modal
 * @depends obsidian, ../../settings/chat-profile-delete, ../../i18n
 */

import { App, ButtonComponent, Modal, Notice, Setting } from "obsidian";
import type { ChatProfileDeleteConfirmText } from "../../settings/chat-profile-delete";
import { tNow } from "../../i18n";

/**
 * 删除确认弹窗。
 *
 * 设计要点:
 * - 取消按钮默认焦点:用户误开弹窗后直接回车不会删掉配置。
 * - Esc 关闭由 Modal 自身 keymap 处理,等同取消。
 * - 删除按钮走 destructive 样式,删当前套时文案为「删除并切换」。
 */
export class ChatProfileDeleteConfirmModal extends Modal {
	private cancelButton: ButtonComponent | null = null;

	constructor(
		app: App,
		private readonly text: ChatProfileDeleteConfirmText,
		private readonly onConfirm: () => void | Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		contentEl.empty();
		contentEl.addClass("ratel-chat-profile-delete-confirm");
		titleEl.setText(this.text.title);

		// 每段一行说明:与设置行同构,框架改版时内边距仍与其他面板一致。
		for (const line of this.text.lines) {
			new Setting(contentEl).setDesc(line);
		}

		new Setting(contentEl)
			.addButton((btn) => {
				btn.setButtonText(this.text.cancel);
				btn.onClick(() => this.close());
				this.cancelButton = btn;
			})
			.addButton((btn) => {
				btn.setButtonText(this.text.confirm);
				btn.setDestructive();
				btn.onClick(() => {
					this.close();
					// 关键路径:确认回调自行处理落盘失败与回滚,这里只兜住未捕获的异常,
					// 避免 Modal 已关闭时异常静默丢失。
					void Promise.resolve(this.onConfirm()).catch((err) => {
						new Notice(
							tNow("notice.operationFailed", {
								message: err instanceof Error ? err.message : String(err),
							}),
						);
					});
				});
			});

		// 关键路径:打开后把焦点放到取消上,危险按钮不接收默认回车。
		window.setTimeout(() => {
			if (!this.cancelButton) return;
			this.cancelButton.buttonEl.focus();
		}, 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * 打开删除确认弹窗。
 *
 * @param app - Obsidian App
 * @param text - 由 buildChatProfileDeleteConfirmText 生成的文案
 * @param onConfirm - 用户点「删除」后的回调
 */
export function showChatProfileDeleteConfirm(
	app: App,
	text: ChatProfileDeleteConfirmText,
	onConfirm: () => void | Promise<void>,
): void {
	new ChatProfileDeleteConfirmModal(app, text, onConfirm).open();
}
