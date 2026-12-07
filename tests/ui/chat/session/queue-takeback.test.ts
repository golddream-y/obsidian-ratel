/**
 * @file tests/ui/chat/session/queue-takeback.test.ts
 * @description 队列取回 — 排队附件快照恢复为待发送附件，不静默丢图
 */
import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { SessionRunRegistry } from '../../../../src/core/session-run-registry';
import { UserStatus } from '../../../../src/user-feedback/user-status';
import { toPendingAttachments } from '../../../../src/ui/chat/session/queue-takeback';

const PNG_1PX =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('queue take-back restores attachments', () => {
	it('带附件的队列条目取回后附件回到待发送区', async () => {
		const registry = new SessionRunRegistry();
		const userStatus = new UserStatus();
		const sid = 's-takeback';
		const queued = registry.enqueue(sid, '看这张图', [
			{ fileName: 'a.png', mimeType: 'image/png', base64: PNG_1PX },
		]);
		// 模拟 ChatView.takeBackQueueItem 的恢复链路：认领移除 + 快照转待发送
		const item = registry.removeQueuedMessage(sid, queued.id);
		expect(item?.attachments).toHaveLength(1);
		for (const draft of await toPendingAttachments(item?.attachments, async () => ({ width: 1500, height: 750 }))) {
			userStatus.addAttachment(draft);
		}
		const pending = get(userStatus.pendingAttachments$);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({ fileName: 'a.png', mimeType: 'image/png', base64: PNG_1PX });
		// token 按入队同口径重估：ceil(1500*750/750)
		expect(pending[0]?.estimatedTokens).toBe(1500);
		expect(registry.get(sid).queue).toHaveLength(0);
	});

	it('尺寸解码失败不丢图，token 兜底 0', async () => {
		const drafts = await toPendingAttachments(
			[{ fileName: 'b.png', mimeType: 'image/png', base64: 'corrupt' }],
			async () => {
				throw new Error('decode failed');
			},
		);
		expect(drafts).toHaveLength(1);
		expect(drafts[0]).toMatchObject({ fileName: 'b.png', base64: 'corrupt', estimatedTokens: 0 });
	});

	it('无附件的队列条目取回返回空', async () => {
		await expect(toPendingAttachments(undefined, async () => ({ width: 1, height: 1 }))).resolves.toEqual([]);
	});
});
