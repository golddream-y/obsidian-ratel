<!--
	@file src/ui/chat/QueuePanel.svelte
	@description 当前会话排队消息 — 序号 + 正文(点击取回) + 状态字 + 删除
	@module ui/chat/QueuePanel
-->
<script lang="ts">
	import { t } from '../../i18n';

	interface QueuePanelItem {
		id: string;
		text: string;
		needsReview?: boolean;
	}

	let {
		items,
		waiting = false,
		onEdit,
		onDelete,
	}: {
		items: QueuePanelItem[];
		waiting?: boolean;
		onEdit: (id: string) => void;
		onDelete: (id: string) => void;
	} = $props();
</script>

{#if items.length > 0}
	<div class="ratel-queue-panel" role="list">
		{#each items as item, i (item.id)}
			<div class="ratel-queue-item" role="listitem">
				<span class="ratel-queue-index" aria-hidden="true">{i + 1}</span>
				<button
					type="button"
					class="ratel-queue-text"
					title={item.text}
					onclick={() => onEdit(item.id)}
				>{item.text}</button>
				<span class="ratel-queue-state"
					>{item.needsReview ? $t('knowledge.reviewQueue') : waiting ? $t('chat.session.queueStateSlot') : $t('chat.session.queueStateRound')}</span
				>
				<button
					type="button"
					class="ratel-queue-del"
					title={$t('chat.session.delete')}
					aria-label={$t('chat.session.delete')}
					onclick={() => onDelete(item.id)}
				>
					×
				</button>
			</div>
		{/each}
	</div>
{/if}

<style>
	.ratel-queue-panel {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 6px 8px;
		margin: 0 12px 6px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: transparent;
	}

	.ratel-queue-item {
		display: grid;
		grid-template-columns: auto 1fr auto auto;
		gap: 8px;
		align-items: center;
		min-width: 0;
	}

	.ratel-queue-index {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		flex-shrink: 0;
		border: 1px solid var(--background-modifier-border);
		border-radius: 50%;
		font-size: 11px;
		line-height: 1;
		color: var(--text-muted);
	}

	.ratel-queue-text {
		min-width: 0;
		border: none;
		background: transparent;
		padding: 0;
		text-align: left;
		font: inherit;
		font-size: 12px;
		color: var(--text-normal);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}

	.ratel-queue-text:hover {
		color: var(--text-accent, var(--text-normal));
		text-decoration: underline;
	}

	.ratel-queue-state {
		flex-shrink: 0;
		font-size: 11px;
		color: var(--text-faint, var(--text-muted));
		white-space: nowrap;
	}

	.ratel-queue-del {
		width: 22px;
		height: 22px;
		flex-shrink: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		font-size: 13px;
		line-height: 1;
		padding: 0;
	}

	.ratel-queue-del:hover {
		color: var(--text-error, var(--text-normal));
	}
</style>
