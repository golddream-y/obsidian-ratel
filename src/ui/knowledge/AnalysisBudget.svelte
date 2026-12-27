<script lang="ts">
	/**
	 * @file src/ui/knowledge/AnalysisBudget.svelte
	 * @description 单组分析发送前的费用提示、当前面板用量和可选上限
	 * @module ui/knowledge/AnalysisBudget
	 * @depends core/knowledge-budget, i18n
	 */
	import type { BudgetLimits, BudgetPreview } from '../../core/knowledge-budget';
	import { t } from '../../i18n';

	let {limits = $bindable(), quote, disabled = false}: {
		limits: BudgetLimits;
		quote: BudgetPreview;
		disabled?: boolean;
	} = $props();
</script>

<details class="ratel-km-budget">
	<summary>
		{quote.cost === undefined ? $t('knowledge.budget.unknown') : $t('knowledge.budget.cost', {amount: quote.cost})}
		{#if quote.remaining !== undefined}
			· {$t('knowledge.budget.remaining', {amount: quote.remaining})}
		{:else if !limits.cap?.trim()}
			· {$t('knowledge.budget.uncapped')}
		{/if}
	</summary>
	<div>
		{$t('knowledge.budget.usage', {requests: quote.requests, input: quote.input, output: quote.output})}
		{#if quote.used !== undefined}{$t('knowledge.budget.used', {amount: quote.used})}{/if}
	</div>
	<div>{$t('knowledge.budget.rates')}</div>
	<div class="ratel-km-rates">
		<label>{$t('knowledge.budget.inputPrice')}<input type="text" inputmode="decimal" bind:value={limits.inputPrice} {disabled} /></label>
		<label>{$t('knowledge.budget.outputPrice')}<input type="text" inputmode="decimal" bind:value={limits.outputPrice} {disabled} /></label>
		<label>{$t('knowledge.budget.cap')}<input type="text" inputmode="decimal" bind:value={limits.cap} {disabled} /></label>
	</div>
	<div>{$t('knowledge.budget.hint')}</div>
</details>
{#if quote.unknown}
	<div>{$t('knowledge.budget.held', {n: quote.unknown})}</div>
{/if}
{#if quote.reason}
	<div role="status" class:ratel-km-paused={quote.reason !== 'pending'}>{$t(`knowledge.budget.${quote.reason}`)}</div>
{/if}

<style>
	.ratel-km-budget { margin-block-start: 6px; color: var(--text-muted); }
	.ratel-km-budget summary { cursor: pointer; color: var(--text-accent); }
	.ratel-km-rates { display: grid; gap: 8px; margin-block: 6px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 120px), 1fr)); }
	.ratel-km-rates label { display: grid; align-content: end; min-width: 0; gap: 4px; }
	.ratel-km-rates input { width: 100%; min-width: 0; }
	.ratel-km-paused { color: var(--text-error); }
</style>
