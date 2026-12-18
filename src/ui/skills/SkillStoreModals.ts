/**
 * @file src/ui/skills/SkillStoreModals.ts
 * @description 商店安装/卸载/回滚/清理确认 Modal(S-SKILL-STORE §10.3)
 * @module ui/skills/SkillStoreModals
 * @depends obsidian, ../../i18n, ../../skills/store/skill-index
 */

import { Modal, type App } from 'obsidian';
import { tNow } from '../../i18n';
import type { SkillIndexEntry } from '../../skills/store/skill-index';
import { isPrereleaseVersion } from '../../skills/store/skill-index';

/** 安装确认所需的展示信息。 */
export interface SkillInstallConfirmInfo {
	entry: SkillIndexEntry;
	/** 已安装版本(更新/覆盖时) */
	currentVersion?: string;
	/** 本地已修改 */
	drift?: boolean;
	/** 被库内同名技能覆盖 */
	coveredByVault?: boolean;
	/** peers 中未安装的技能名 */
	peersMissing: string[];
}

/** 商店通用确认 Modal — 标题 + 多行说明 + 单个主操作。 */
class StoreConfirmModal extends Modal {
	private settled = false;

	constructor(
		app: App,
		private readonly options: {
			title: string;
			lines: string[];
			action: string;
			destructive?: boolean;
		},
		private readonly onResolve: (ok: boolean) => void,
	) {
		super(app);
	}

	private settle(ok: boolean): void {
		if (this.settled) return;
		this.settled = true;
		this.onResolve(ok);
	}

	onOpen(): void {
		this.titleEl.setText(this.options.title);
		for (const line of this.options.lines) {
			this.contentEl.createEl('p', { text: line });
		}
		const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
		const actionBtn = row.createEl('button', {
			text: this.options.action,
			cls: this.options.destructive ? 'mod-warning' : 'mod-cta',
		});
		actionBtn.onclick = () => {
			this.settle(true);
			this.close();
		};
		row.createEl('button', { text: tNow('common.cancel') }).onclick = () => {
			this.settle(false);
			this.close();
		};
	}

	onClose(): void {
		// 关键路径:ESC / 点遮罩关闭视为取消,避免调用方永久 await。
		this.settle(false);
		this.contentEl.empty();
	}
}

/** 弹窗并等待用户确认。 */
function confirmWith(
	app: App,
	options: { title: string; lines: string[]; action: string; destructive?: boolean },
): Promise<boolean> {
	return new Promise((resolve) => {
		new StoreConfirmModal(app, options, resolve).open();
	});
}

/**
 * 安装确认 — 技能名、渠道、版本、npm 包、仓库、license、脚本、未审核提示、peers。
 */
export function showSkillInstallConfirmModal(app: App, info: SkillInstallConfirmInfo): Promise<boolean> {
	const { entry } = info;
	const lines: string[] = [tNow('skillStore.confirm.installDesc')];
	lines.push(tNow('skillStore.confirm.fieldChannel', { channel: tNow(`skillStore.channel.${entry.channel}`) }));
	lines.push(tNow('skillStore.confirm.fieldVersion', { version: entry.version }));
	if (isPrereleaseVersion(entry.version)) lines.push(tNow('skillStore.confirm.beta', { version: entry.version }));
	lines.push(tNow('skillStore.confirm.fieldPackage', { package: entry.package }));
	if (entry.repo) lines.push(tNow('skillStore.confirm.fieldRepo', { repo: entry.repo }));
	if (entry.license) lines.push(tNow('skillStore.confirm.fieldLicense', { license: entry.license }));
	if (entry.hasScripts) lines.push(tNow('skillStore.confirm.scripts'));
	if (entry.channel === 'recommended') lines.push(tNow('skillStore.confirm.recommended'));
	if (info.currentVersion) lines.push(tNow('skillStore.confirm.overwrite', { version: info.currentVersion }));
	if (info.drift) lines.push(tNow('skillStore.confirm.drift'));
	if (info.coveredByVault) lines.push(tNow('skillStore.installNote.coveredWarning'));
	if (info.peersMissing.length > 0) {
		lines.push(tNow('skillStore.confirm.peers', { names: info.peersMissing.join(', ') }));
	}
	return confirmWith(app, {
		title: tNow('skillStore.confirm.installTitle', { name: entry.name }),
		lines,
		action: tNow('skillStore.confirm.install'),
	});
}

/** 卸载确认 — 带 drift 时追加「会一并删除你的改动」。 */
export function showSkillUninstallConfirmModal(
	app: App,
	info: { name: string; drift: boolean },
): Promise<boolean> {
	const lines = [tNow('skillStore.confirm.uninstallBody')];
	if (info.drift) lines.push(tNow('skillStore.confirm.uninstallDrift'));
	return confirmWith(app, {
		title: tNow('skillStore.confirm.uninstallTitle', { name: info.name }),
		lines,
		action: tNow('skillStore.confirm.uninstall'),
		destructive: true,
	});
}

/** 回滚确认 — 写明 from/to 与当前版本会被丢弃。 */
export function showSkillRollbackConfirmModal(
	app: App,
	info: { name: string; from: string; to: string },
): Promise<boolean> {
	return confirmWith(app, {
		title: tNow('skillStore.confirm.rollbackTitle', { name: info.name }),
		lines: [tNow('skillStore.confirm.rollbackBody', { name: info.name, from: info.from, to: info.to })],
		action: tNow('skillStore.confirm.rollback'),
	});
}

/** 清理清单条目确认 — 只删清单,不删磁盘。 */
export function showSkillCleanupConfirmModal(app: App, info: { name: string }): Promise<boolean> {
	return confirmWith(app, {
		title: tNow('skillStore.confirm.cleanupTitle', { name: info.name }),
		lines: [tNow('skillStore.confirm.cleanupBody')],
		action: tNow('skillStore.confirm.cleanup'),
		destructive: true,
	});
}

/**
 * 修复损坏清单确认 — 写明备份位置与「商店托管降级为手动安装」的副作用。
 *
 * 关键路径:修复会写空清单,商店技能失去来源记录;不隐藏该后果。
 */
export function showSkillRepairConfirmModal(app: App): Promise<boolean> {
	return confirmWith(app, {
		title: tNow('skillStore.confirm.repairTitle'),
		lines: [tNow('skillStore.confirm.repairBody'), tNow('skillStore.confirm.repairSideEffect')],
		action: tNow('skillStore.confirm.repair'),
		destructive: true,
	});
}
