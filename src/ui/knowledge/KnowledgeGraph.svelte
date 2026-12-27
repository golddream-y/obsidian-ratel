<script lang="ts">
	/**
	 * @file src/ui/knowledge/KnowledgeGraph.svelte
	 * @description 只在本次知识模型浏览中核对独立实践，并从同一份快照展示关系和出处
	 * @module ui/knowledge/KnowledgeGraph
	 * @depends core/knowledge-graph
	 */
	import { t } from '../../i18n';
	import { knowledgeGraph, PRACTICE_PHASES, PRACTICE_RELATIONS, type PracticeReview } from '../../core/knowledge-graph';
	import type { KnowledgeItem } from './actions';

	let { items, onInspect, disabled = false, concept = '', reviews = $bindable([]) }: {
		items: KnowledgeItem[];
		onInspect: (item: KnowledgeItem) => void;
		disabled?: boolean;
		concept?: string;
		reviews?: PracticeReview[];
	} = $props();

	const eventList = $props.id();
	const votes = ['support', 'against', 'missing'] as const;
	const counts = ['support', 'against', 'conflict', 'missing'] as const;
	const candidates = $derived(items.filter(item => !concept || item.nodes.some(n => n.action === concept)));
	let scope = $state('');
	const graph = $derived(knowledgeGraph(candidates, reviews, scope));
	let pendingIndex = $state(0);
	const pending = $derived(graph.pending[pendingIndex] ?? graph.pending[0]);
	const preview = $derived.by(() => {
		if (!pending || scope) return;
		// 多端类比无法指定唯一的一对端点，仍由原对照卡呈现，不拼接新的关系。
		const points = pending.nodes.filter(node => node.side === 'support');
		const symmetric = pending.kind === 'analogy' || pending.kind === 'contrast';
		if (symmetric && points.length !== 2) return;
		const a = symmetric ? points[0] : points.find(node => node.direction === 'from');
		const b = symmetric ? points[1] : points.find(node => node.direction === 'to');
		return a && b ? {a, b, symmetric} : undefined;
	});
	const total = $derived(graph.events.length);
	const nodes = $derived(new Map(graph.nodes.map(n => [n.name, n])));
	let focus = $state('');
	let selected = $state.raw<typeof graph.edges[number]>();
	const active = $derived(selected && graph.edges.includes(selected) ? selected : undefined);
	const focused = $derived(nodes.get(focus));
	const edges = $derived(graph.edges.filter(edge => !focused || edge.from === focus || edge.to === focus));
	const connected = $derived(new Set(edges.flatMap(edge => [edge.from, edge.to])));

	// 关键路径:不把宿主签发的判断对象放进深层代理，保证回查仍使用原对象。
	let source = $state.raw<KnowledgeItem>();
	let editing = $state.raw<PracticeReview>();
	let phase = $state<PracticeReview['phase'] | ''>('');
	let event = $state('');
	let scene = $state('');
	let from = $state(0);
	let to = $state(1);
	let relation = $state<PracticeReview['relation']>('single');
	let vote = $state<PracticeReview['vote']>('missing');
	const draft = $derived(source && candidates.includes(source) ? source : undefined);
	const ready = $derived(draft && phase && (phase !== 'done' || event.trim()) && draft.nodes[from] &&
		(relation === 'single' || (draft.nodes[to] && draft.nodes[from]?.action.trim() !== draft.nodes[to]?.action.trim())));

	function begin(item: KnowledgeItem, row?: PracticeReview) {
		source = item;
		editing = row;
		phase = row?.phase ?? '';
		event = row?.event ?? '';
		scene = row?.scope ?? scope;
		from = row?.from ?? Math.max(0, item.nodes.findIndex(node => node.direction === 'from'));
		to = row?.to ?? item.nodes.findIndex((node, i) => i !== from && node.direction === 'to');
		if (to < 0) to = item.nodes.findIndex((node, i) => i !== from && node.action !== item.nodes[from]?.action);
		// 旧判断只提供原文词与方向，不把类比或计划自动升级为已实施的业务关系。
		relation = row?.relation ?? 'single';
		vote = row?.vote ?? 'missing';
	}

	function fromPreview(item: KnowledgeItem, a: KnowledgeItem['nodes'][number], b: KnowledgeItem['nodes'][number]) {
		begin(item);
		from = item.nodes.indexOf(a);
		to = item.nodes.indexOf(b);
	}

	function update(row?: PracticeReview) {
		if (disabled) return;
		if (row) reviews = reviews.filter(other => other !== row);
		else {
			if (!draft || !phase || !ready) return;
			const record = {item: draft, phase, event: event.trim(), scope: scene.trim(), from, to, relation, vote};
			reviews = editing ? reviews.map(other => other === editing ? record : other) : [...reviews, record];
		}
		scope = focus = '';
		selected = source = editing = undefined;
	}
</script>

{#snippet node(name: string)}
	{@const n = nodes.get(name)!}
	{@const ratio = total ? n.events.length / total : 0}
	<button type="button" class="point" {disabled} aria-pressed={focus === name}
		onclick={() => { focus = focus === name ? '' : name; selected = undefined; }}>
		<span class="dot" style:--size="{8 + 15 * ratio}px" aria-hidden="true"></span>
		<span>{name}{#if total}<small>{n.events.length}/{total} ({Math.round(ratio * 100)}%)</small>{/if}</span>
	</button>
{/snippet}

<section aria-label={$t('knowledge.graph.title')} class="graph">
	<div class="row">
		<strong>{$t('knowledge.graph.title')}</strong>
		<span role="status">{total ? $t('knowledge.graph.count', {n: total}) : $t('knowledge.graph.empty')}</span>
		{#if graph.pending.length}<span>{$t('knowledge.graph.pending', {n: graph.pending.length})}</span>{/if}
		{#if graph.readingSources}<span>{$t('knowledge.graph.sources', {n: graph.readingSources})}</span>{/if}
		{#if !draft && candidates.length}
			<button type="button" {disabled} onclick={() => begin(pending ?? candidates[0]!)}>{$t('knowledge.graph.check')}</button>
		{/if}
	</div>
	<p>{$t('knowledge.graph.local')}</p>

	{#if !draft && !scope && pending}
		{#if graph.pending.length > 1}
			<select aria-label={$t('knowledge.pending')} {disabled} value={graph.pending.indexOf(pending)}
				onchange={e => { pendingIndex = e.currentTarget.selectedIndex; }}>
				{#each graph.pending as item, i}
					<option value={i}>{$t('knowledge.discovery', {n: i + 1})} · {item.paths.join(' · ')}</option>
				{/each}
			</select>
		{/if}
		{#if preview}
			<div class="link">
				<button class="point" type="button" {disabled} onclick={() => fromPreview(pending, preview.a, preview.b)}>
					<span>{preview.a.action}<small>{pending.paths[preview.a.source - 1]}</small></span>
				</button>
				<div class="predicate">
					<button type="button" {disabled} onclick={() => onInspect(pending)}>{$t(`knowledge.graph.${pending.kind}`)}</button>
					<span class="line dashed" aria-hidden="true" class:arrow={!preview.symmetric}></span>
					<small>{$t('knowledge.pending')}</small>
				</div>
				<button class="point" type="button" {disabled} onclick={() => fromPreview(pending, preview.b, preview.a)}>
					<span>{preview.b.action}<small>{pending.paths[preview.b.source - 1]}</small></span>
				</button>
			</div>
		{/if}
	{/if}

	{#if draft}
		<div class="review">
			<p>{$t('knowledge.graph.help')}</p>
			<div class="row">
				<label>{$t('knowledge.graph.item')}
					<select name="finding" disabled={disabled || !!editing} value={candidates.indexOf(draft)}
						onchange={e => begin(candidates[e.currentTarget.selectedIndex]!)}>
						{#each candidates as item, i}
							<option value={i}>{i + 1} · {item.claim}</option>
						{/each}
					</select>
				</label>
				<button type="button" {disabled} onclick={() => onInspect(draft)}>{$t('knowledge.graph.inspect')}</button>
			</div>
			<div class="fields">
				<label>{$t('knowledge.graph.phase')}
					<select name="phase" {disabled} bind:value={phase}>
						<option value="">{$t('knowledge.pending')}</option>
						{#each PRACTICE_PHASES as key}<option value={key}>{$t(`knowledge.graph.${key}`)}</option>{/each}
					</select>
				</label>
				<label>{$t('knowledge.graph.event')}
					<input name="event" type="text" {disabled} list={eventList} maxlength="120" required={phase === 'done'} bind:value={event} />
				</label>
				<datalist id={eventList}>
					{#each graph.events as entry}<option value={entry.name}></option>{/each}
				</datalist>
				<label>{$t('knowledge.graph.scope')}
					<input name="scope" type="text" {disabled} maxlength="80" bind:value={scene} />
				</label>
				<label>{$t('knowledge.graph.from')}
					<select name="from" {disabled} bind:value={from}>
						{#each draft.nodes as point, i}<option value={i}>{point.action} · {draft.paths[point.source - 1]}</option>{/each}
					</select>
				</label>
				<label>{$t('knowledge.graph.relation')}
					<select name="relation" {disabled} bind:value={relation}>
						{#each PRACTICE_RELATIONS as key}<option value={key}>{$t(`knowledge.graph.${key}`)}</option>{/each}
					</select>
				</label>
				{#if relation !== 'single'}
					<label>{$t('knowledge.graph.to')}
						<select name="to" {disabled} bind:value={to}>
							{#each draft.nodes as point, i}<option value={i}>{point.action} · {draft.paths[point.source - 1]}</option>{/each}
						</select>
					</label>
					{#if phase === 'done'}
						<label>{$t('knowledge.graph.vote')}
							<select name="vote" {disabled} bind:value={vote}>
								{#each votes as key}<option value={key}>{$t(`knowledge.graph.${key}`)}</option>{/each}
							</select>
						</label>
					{/if}
				{/if}
			</div>
			<div class="row">
				<button type="button" disabled={disabled || !ready} onclick={() => update()}>{$t('knowledge.graph.save')}</button>
				<button type="button" {disabled} onclick={() => { source = undefined; }}>{$t('common.cancel')}</button>
			</div>
		</div>
	{/if}

	{#if graph.scopes.length || scope}
		<div class="row">
			<label>{$t('knowledge.graph.scope')}
				<select {disabled} bind:value={scope} onchange={() => { focus = ''; selected = undefined; }}>
					<option value="">{$t('knowledge.graph.all')}</option>
					{#each graph.scopes as tag}<option value={tag}>{tag}</option>{/each}
				</select>
			</label>
			{#if graph.uncertain.length}<span>{$t('knowledge.graph.uncertain')} · {graph.uncertain.join('、')}</span>{/if}
		</div>
	{/if}
	{#if graph.nodes.length}
		<p>{$t('knowledge.graph.legend')}</p>
		{#if focused}
			<div class="row">
				<strong>{focused.name}</strong>
				<span>{focused.events.join(' · ')}</span>
				<button type="button" {disabled} onclick={() => { focus = ''; selected = undefined; }}>{$t('knowledge.graph.clear')}</button>
			</div>
		{/if}
		<div class="row">
			{#each graph.nodes.filter(n => !connected.has(n.name) && (!focused || n.name === focus)) as n}
				{@render node(n.name)}
			{/each}
		</div>
		{#each edges as edge}
			<div class="link">
				{@render node(edge.from)}
				<div class="predicate">
					<button type="button" {disabled} aria-expanded={active === edge}
						onclick={() => { selected = active === edge ? undefined : edge; }}>{$t(`knowledge.graph.${edge.relation}`)}</button>
					<span class="line" aria-hidden="true" class:arrow={!edge.symmetric} class:dashed={!edge.support.length}
						style:--weight="{Math.min(6, 1 + edge.support.length)}px"></span>
					<small>{[...new Set(edge.reviews.map(row => $t(`knowledge.graph.${row.phase}`)))].join(' · ')}</small>
					{#if total}
						<small>{$t('knowledge.graph.support')} {edge.support.length} · {$t('knowledge.graph.against')} {edge.against.length}</small>
					{/if}
				</div>
				{@render node(edge.to)}
			</div>
			{#if active === edge && total}
				<ul>
					{#each counts as key}
						<li><strong>{$t(`knowledge.graph.${key}`)} {edge[key].length}</strong> {edge[key].join(' · ')}</li>
					{/each}
				</ul>
			{/if}
		{/each}
		<ul aria-label={$t('knowledge.graph.records')} class="records">
			{#each graph.visible as row}
				{@const a = row.item.nodes[row.from]!}
				{@const b = row.relation === 'single' ? undefined : row.item.nodes[row.to]}
				{#if !focused || focused.reviews.includes(row) || active}
					<li>
						<strong>{$t(`knowledge.graph.${row.phase}`)}</strong> {row.event} {row.scope} · {a.action}
						{#if b}
							{$t(`knowledge.graph.${row.relation}`)} {b.action}
							{#if row.phase === 'done'} · {$t(`knowledge.graph.${row.vote}`)}{/if}
						{/if}
						<small>{row.item.paths[a.source - 1]}{#if b && b.source !== a.source} · {row.item.paths[b.source - 1]}{/if}</small>
						<div class="row">
							<button type="button" {disabled} onclick={() => onInspect(row.item)}>{$t('knowledge.graph.inspect')}</button>
							<button type="button" disabled={disabled || !!draft} onclick={() => begin(row.item, row)}>{$t('knowledge.graph.edit')}</button>
							<button type="button" disabled={disabled || !!draft} onclick={() => update(row)}>{$t('knowledge.graph.remove')}</button>
						</div>
					</li>
				{/if}
			{/each}
		</ul>
	{/if}
</section>

<style>
	.graph, .review { display:grid; grid-template-columns:minmax(0,1fr); gap:10px; padding:12px; border-radius:var(--radius-m); background:var(--background-secondary); }
	.review, .link { background:var(--background-primary); }
	p, small { display:block; margin:0; color:var(--text-muted); font-size:var(--font-ui-smaller); }
	.row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
	.row:empty { display:none; }
	.fields { display:grid; gap:8px; grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr)); }
	label { display:grid; min-width:0; gap:4px; flex:1 1 180px; }
	select, input { width:100%; min-width:0; }
	button { min-width:0; height:auto; white-space:normal; overflow-wrap:anywhere; }
	button[aria-pressed="true"], button[aria-expanded="true"] { color:var(--text-accent); }
	.link { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; align-items:center; text-align:center; padding:10px; border-radius:var(--radius-s); }
	.point { display:flex; gap:6px; padding:8px; flex-wrap:wrap; }
	.dot { width:var(--size); height:var(--size); background:var(--interactive-accent); border-radius:50%; }
	.predicate { display:grid; justify-items:center; gap:6px; }
	.line { --weight:1px; width:100%; position:relative; border-top:var(--weight) solid var(--text-accent); }
	.line.dashed { border-top-style:dashed; }
	.arrow::after { content:''; position:absolute; right:0; top:calc(-5px - var(--weight) / 2); border:5px solid transparent; border-right:none; border-left:7px solid var(--text-accent); }
	ul { margin:0; padding-inline-start:16px; }
	.records { max-height:240px; overflow:auto; }
	.records li { padding-bottom:8px; }
	.records small { margin-block:4px; }
</style>
