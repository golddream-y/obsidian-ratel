/**
 * @file src/ui/chat/session/queue-takeback.ts
 * @description 队列取回：排队附件快照恢复为待发送附件（尺寸解码经回调注入，保持纯逻辑可测）
 * @module ui/chat/session/queue-takeback
 */
import type { QueuedMessage } from '../../../core/session-run-registry';
import { estimateImageTokens } from '../input/attachment-utils';

/** 待发送附件草稿（id 由 UserStatus.addAttachment 生成）。 */
export interface PendingAttachmentDraft {
	fileName: string;
	mimeType: string;
	base64: string;
	estimatedTokens: number;
}

/** 从附件二进制解码图片尺寸；失败抛错，调用方兜底不丢图。 */
export type DecodeImageDimensions = (
	mimeType: string,
	base64: string,
) => Promise<{ width: number; height: number }>;

/**
 * 把排队条目附件快照转成待发送附件草稿。
 * 关键路径:token 按入队时同口径重估（estimateImageTokens）；尺寸解码失败不丢图，
 * estimatedTokens 兜底 0（用量条少算不断言，图必须回来）。
 */
export async function toPendingAttachments(
	attachments: QueuedMessage['attachments'],
	decode: DecodeImageDimensions,
): Promise<PendingAttachmentDraft[]> {
	if (!attachments || attachments.length === 0) return [];
	const out: PendingAttachmentDraft[] = [];
	for (const att of attachments) {
		let estimatedTokens = 0;
		try {
			const { width, height } = await decode(att.mimeType, att.base64);
			estimatedTokens = estimateImageTokens(width, height);
		} catch {
			estimatedTokens = 0;
		}
		out.push({
			fileName: att.fileName,
			mimeType: att.mimeType,
			base64: att.base64,
			estimatedTokens,
		});
	}
	return out;
}
