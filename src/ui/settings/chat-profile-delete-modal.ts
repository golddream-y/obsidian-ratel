/**
 * @file src/ui/settings/chat-profile-delete-modal.ts
 * @description 对话配置删除确认弹窗 — 列表行与详情页危险区共用
 * @module ui/settings/chat-profile-delete-modal
 * @depends obsidian, ../../settings/chat-profile-delete, ../../i18n
 */

import { App, ButtonComponent, Modal, Notice } from "obsidian";
import type { ChatProfileDeleteConfirmText } from "../../settings/chat-profile-delete";
import { tNow } from "../../i18n";

/**
 * 删除确认弹窗。
 *
 * 设计要点:
 * - 用宿主 Modal 的标题、正文段落与 `modal-button-container`,主题、宽度与按钮样式都由 Obsidian 提供。
 * - 取消按钮默认焦点:用户误开弹窗后直接回车不会删掉配置。
 * - Esc 关闭由 Modal 自身 keymap 处理,等同取消。
 * - 删除按钮走 warning 样式,删当前套时文案为「删除并切换」。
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
		titleEl.setText(this.text.title);

		// 每段一条普通段落:交给宿主 .modal-content 的排版,不套设置行,避免出现裸框与错位。
		for (const line of this.text.lines) {
			contentEl.createEl("p", {
				text: line,
				cls: "ratel-chat-profile-delete-line",
			});
		}

		const buttons = contentEl.createDiv({ cls: "modal-button-container" });
		this.cancelButton = new ButtonComponent(buttons)
			.setButtonText(this.text.cancel)
			.onClick(() => this.close());
		new ButtonComponent(buttons)
			.setButtonText(this.text.confirm)
			.setDestructive()
			.onClick(() => {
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

		// 关键路径:打开后把焦点放到取消上,危险按钮不接收默认回车。
		window.setTimeout(() => this.cancelButton?.buttonEl.focus(), 0);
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
