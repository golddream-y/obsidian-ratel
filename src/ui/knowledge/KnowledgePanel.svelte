<script lang="ts">
	/**
	 * @file src/ui/knowledge/KnowledgePanel.svelte
	 * @description 主动浏览知识主题、核对证据与复用的弹窗面板
	 * @module ui/knowledge/KnowledgePanel
	 */
	import { onMount } from 'svelte';
	import type { PracticeReview } from '../../core/knowledge-graph';
	import KnowledgeGraph from './KnowledgeGraph.svelte';
	import AnalysisBudget from './AnalysisBudget.svelte';
	import type { BudgetLimits } from '../../core/knowledge-budget';
	import { t, type StringKey } from '../../i18n';
	import { relatedToSource } from '../../core/knowledge-neighbors';
	import type { Overview } from '../../core/knowledge-session';
	import { MAX_CORRECTION_LENGTH } from '../../core/knowledge-review';
	import type { MiningLink, MiningTopic } from '../../core/knowledge-mining';
	import type { KnowledgeActions, Comparison, ReviewedFact, ReviewedRelation, FactReview, Discovery, KnowledgeItem } from './actions';

	interface ReviewState { review?: FactReview; draft?: string; reverse?: boolean }
	type Endpoint = Pick<ReviewedFact, 'source' | 'action'>;

	let { actions }: { actions: KnowledgeActions } = $props();
	const tabs = ['topics', 'connections', 'model', 'sources'] as const;
	const manualTabs = ['model', 'sources'] as const;
	const modeLabel = {
		记录: 'knowledge.record', 预期: 'knowledge.forecast',
		否定: 'knowledge.denied', 未知: 'knowledge.unknown',
	} satisfies Record<ReviewedFact['mode'], StringKey>;
	const references = [
		['roleIds', 'knowledge.role'], ['conditionIds', 'knowledge.condition'], ['resultIds', 'knowledge.result'],
	] as const;
	const groupSize = 8;

	let folder = $state('');
	let since = $state('');
	let until = $state('');
	let persist = $state(false);
	let overview = $state.raw<Overview>();
	let tab = $state<(typeof tabs)[number]>('topics');
	let page = $state(0);
	let filter = $state('');
	let anchor = $state('');
	let group = $state.raw<MiningTopic>();
	let selected = $state<string[]>([]);
	let sample = $state.raw<{links: MiningLink[]; count: number}>();
	let comparison = $state.raw<Comparison>();
	let limits = $state<BudgetLimits>({});
	let pricedModel = '';
	const quote = $derived.by(() => {
		// 报价依赖已结算用量，操作结束后要重新取值。
		void busy;
		return comparison?.model ? actions.previewBudget?.(limits) : undefined;
	});
	let decision = $state('');
	let relations = $state.raw<ReturnType<typeof relationRow>[]>([]);
	let facts = $state.raw<ReturnType<typeof factRow>[]>();
	let discoveries = $state.raw<ReturnType<typeof discoveryRow>[]>([]);
	let unknowns = $state.raw<string[]>([]);
	let knowledge = $state.raw<KnowledgeItem[]>();
	let concept = $state('');
	let preview = $state(false);
	let saveTarget = $state<string>();
	let reviews = $state.raw<PracticeReview[]>([]);
	let confirmForget = $state(false);
	let busy = $state<'scan' | 'analyze' | 'action' | null>(null);
	let paused = $state(false);
	let progress = $state({done: 0, total: 0});
	let message = $state<StringKey>();
	let failed = $state(false);
	let version = 0;

	const invalidDates = $derived(Boolean(since && until && since > until));
	const all = $derived(overview?.files.map(f => f.path) ?? []);
	const ungrouped = $derived.by(() => {
		const known = new Set(overview?.topics.flatMap(topic => topic.paths));
		return all.filter(path => !known.has(path));
	});
	const paths = $derived((group?.paths ?? all).filter(path => path.toLowerCase().includes(filter.toLowerCase())));
	const links = $derived.by(() => {
		// 抽样在前，确保同一对来源保留命中原句的位置及其对应路径顺序。
		const pairs = new Map<string, {link: MiningLink; reasons: Set<MiningLink['kind']>}>();
		for (const link of [...(sample?.links ?? []), ...(overview?.links ?? [])]) {
			const key = JSON.stringify([link.a, link.b].sort());
			const existing = pairs.get(key);
			if (existing) existing.reasons.add(link.kind);
			else pairs.set(key, {link, reasons: new Set([link.kind])});
		}
		return relatedToSource([...pairs.values()],anchor);
	});
	const highlights = $derived.by(() => {
		// 首组中优先展示不同选材理由，避免前几项全部来自同一类近邻。
		const batch = links.slice(0, groupSize);
		const varied = batch.filter((row, i) => batch.findIndex(other => other.link.kind === row.link.kind) === i);
		return [...new Set([...varied, ...batch])].slice(0, 3);
	});
	const neighbors = $derived(knowledge?.filter(item => !concept || item.nodes.some(node => node.action === concept)) ?? []);
	const total = $derived(tab === 'topics' ? overview?.topics.length ?? 0 : tab === 'sources' ? paths.length :
		tab === 'model' ? neighbors.length : links.length);
	const pageSize = $derived(tab === 'connections' ? groupSize : 12);
	const offset = $derived(page * pageSize);
	const markdown = $derived.by(() => {
		if (!comparison?.excerpts.length) return '';
		const refs = new Set<string>();
		for (const part of comparison.excerpts) {
			// 关键路径:只拼入安全的本库链接和用户选定的整组判断，原文和模型回复不作为 Markdown 执行。
			if (/[\p{Cc}\p{Cf}#!|\\:<>]|\[|\]/u.test(part.path) || /(^|\/)\.\.?(\/|$)/.test(part.path)) return '';
			refs.add('- [[' + part.path.replace(/\.md$/i, '') + ']] · ' + $t('knowledge.line', {line: part.line + 1}));
		}
		return ['# ' + $t('knowledge.short'), decision.trim(), [...refs].join('\n')].filter(Boolean).join('\n\n');
	});

	function notify(key?: StringKey, error = false): void {
		message = key;
		failed = error;
	}

	function clearAnalysis(): void {
		facts = undefined;
		discoveries = [];
		unknowns = [];
	}

	function leaveComparison(): void {
		comparison = undefined;
		relations = [];
		clearAnalysis();
		decision = '';
		preview = false;
		confirmForget = false;
		notify();
		if (tab === 'model' && !knowledge) loadKnowledge();
	}

	function switchTab(next: typeof tab, topic?: MiningTopic): void {
		tab = next;
		page = 0;
		filter = '';
		anchor = '';
		group = topic;
		selected = [];
		reviews = [];
		knowledge = undefined;
		concept = '';
		notify();
		if (tab === 'model') loadKnowledge();
	}

	function reset(keepScope = false): void {
		// 用户改变分析范围或权限失效后，不把上一范围的落盘许可沿用到新范围。
		if (!keepScope) persist = false;
		version++;
		busy = null;
		paused = false;
		overview = undefined;
		sample = undefined;
		switchTab('topics');
		leaveComparison();
	}

	onMount(() => {
		const unsubscribe = actions.onInvalidated(() => {
			reset();
			notify('knowledge.outdated', true);
		});
		return () => { version++; unsubscribe(); };
	});

	// 关键路径:撤权或用户中止后，后台任务即使稍后成功也不能重新展示过期资料。
	async function run<T>(work: () => Promise<T>, done: (value: T) => void, kind: NonNullable<typeof busy> = 'action'): Promise<void> {
		if (busy) return;
		const request = ++version;
		busy = kind;
		notify();
		try {
			const result = await work();
			if (version === request) done(result);
		} catch {
			if (version === request) notify(kind === 'analyze' ? 'knowledge.analyzeFailed' : 'knowledge.failed', true);
		} finally {
			if (version === request) busy = null;
		}
	}

	function scan(): void {
		if (busy || invalidDates) return;
		reset(true);
		progress = { done: 0, total: 0 };
		const end = until ? new Date(until + 'T00:00:00') : undefined;
		// 时间范围按本地自然日计算，截止日包含全天。
		if (end) end.setDate(end.getDate() + 1);
		void run(() => {
			const current = version;
			return actions.scan({
				folder: folder.trim(), since: since ? new Date(since + 'T00:00:00').getTime() : undefined,
				until: end?.getTime(),
				...(persist ? {persist:true} : {}),
			}, (done, total) => { if (version === current) progress = { done, total }; });
		}, data => {
			overview = data;
			switchTab(data.limited ? 'sources' : 'topics');
		}, 'scan');
	}

	function showComparison(data: Comparison): void {
		if (!data.excerpts.length) { notify('knowledge.noPassages', true); return; }
		if (pricedModel !== data.model) limits = {cap:limits.cap};
		pricedModel = data.model;
		comparison = data;
		decision = data.decision;
		refreshRelations();
	}

	function compare(items: string[], offsets?: number[]): void {
		// 修复:联系可能命中非首段，路径与命中位置必须成对、按原顺序交给宿主。
		void run(() => offsets ? actions.compare([...items], [...offsets]) : actions.compare([...items]), showComparison);
	}

	function focusConcept(action: string): void {
		page = 0;
		concept = action;
	}

	function loadKnowledge(remove?: KnowledgeItem): void {
		// 关键路径:手动模式可能读取原文核验版本，只有用户进入知识模型才发起。
		void run(async () => {
			if (remove) {
				const request = version;
				await actions.removeKnowledge(remove);
				if (version !== request) return [];
				// 删除成功后，重新读取失败也不能继续显示旧条目。
				reviews = [];
				knowledge = undefined;
				focusConcept('');
			}
			return actions.knowledge();
		}, rows => {
			knowledge = rows;
			if (!neighbors.length || page * pageSize >= neighbors.length) focusConcept('');
		});
	}

	function analyze(): void {
		if (busy) return;
		clearAnalysis();
		void run(() => quote ? actions.analyze({...limits}) : actions.analyze(), data => {
			facts = data.map(factRow);
			unknowns = actions.unknowns();
			refreshDiscoveries();
		}, 'analyze');
	}

	function refreshDiscoveries(): void {
		const previous = new Map(discoveries.map(row => [row.proposal, row]));
		discoveries = actions.discoveries().map(proposal => previous.get(proposal) ?? discoveryRow(proposal));
	}

	function reviewedEvidence(): void {
		// 关系或依据改动后，撤下回查时的摘要，返回知识模型时重新核验。
		reviews = [];
		knowledge = undefined;
		if (comparison?.retained) comparison = {...comparison, retained: undefined};
		refreshDiscoveries();
	}

	function discoveryRow(proposal: Discovery) {
		const state = $state<ReviewState>({review: proposal.stale ? undefined : proposal.review});
		const correction = state.review?.kind === 'corrected' ? state.review : undefined;
		// 纠正只影响显示和复用，保存时仍须交回宿主签发的原对象。
		const presented = correction ? {
			...proposal, claim:correction.text, difference:'',
			from:correction.reverse ? proposal.to : proposal.from, to:correction.reverse ? proposal.from : proposal.to,
		} : proposal;
		const evidence = [...proposal.support, ...proposal.against, ...(proposal.dependencies ?? [])];
		const witnesses = evidence.map(fact => {
			// 模型可按任意顺序给出依据，用已解析的事实对象判方向，用本次编号找角色和条件。
			const labels: StringKey[] = [proposal.support.includes(fact) ? 'knowledge.support' :
				proposal.against.includes(fact) ? 'knowledge.against' : 'knowledge.context'];
			if (presented.from === fact) labels.push('knowledge.from');
			if (presented.to === fact) labels.push('knowledge.to');
			const id = fact.id;
			for (const [key, label] of references) {
				if (id && evidence.some(other => other[key]?.includes(id))) labels.push(label);
			}
			return {fact, labels};
		});
		function save(review: FactReview | null): void {
			void run(() => actions.reviewDiscovery(proposal, review), reviewedEvidence);
		}
		return {proposal, presented, witnesses, state, save};
	}

	function direction(kind: Discovery['kind'], from: Endpoint, to: Endpoint, numbered = false): string {
		const label = (point: Endpoint) => numbered ? $t('knowledge.sourceNumber', {n:point.source}) + ' · ' + point.action : point.action;
		// 翻译表通过字符串替换插值，原文中的美元符号不参与替换。
		const target = label(to).replaceAll('$', () => '$$');
		return label(from) + ' ' + $t(`knowledge.${kind}`, {target});
	}

	function refreshRelations(): void {
		// 关键路径:宿主会替换复核过或已失效的关系对象。只保留其他行正在编辑的草稿。
		const previous = new Map(relations.map(row => [row.relation, row]));
		relations = actions.relations().map(relation => previous.get(relation) ?? relationRow(relation));
	}

	function relationRow(relation: ReviewedRelation) {
		const state = $state<ReviewState>({review: relation.stale ? undefined : relation.review});
		function save(review: FactReview | null): void {
			void run(() => actions.reviewRelation(relation, review), refreshRelations);
		}
		return { relation, state, save };
	}

	function relationSource(point: ReviewedRelation['left'], excerpts: Comparison['excerpts']) {
		const action = $t(`knowledge.${point.family}`);
		const milestone = $t(`knowledge.${point.milestone}`);
		const order = $t('knowledge.order', point.order === 'before'
			? {first: action, second: milestone} : {first: milestone, second: action});
		return {n: excerpts.findIndex(part => part.path === point.path) + 1, order, quote: point.quote};
	}

	function relationDetails(relation: ReviewedRelation, excerpts: Comparison['excerpts']) {
		// 原句与复用说明统一按页面编号排列。复用只取固定词表中的动作与顺序。
		const a = relationSource(relation.left, excerpts);
		const b = relationSource(relation.right, excerpts);
		const [first, second] = a.n < b.n ? [a, b] : [b, a];
		const summary = relation.kind === 'practice' ? $t('knowledge.sameOrder', {order: first.order})
			: $t('knowledge.differentOrder', {left: first.order, right: second.order});
		return {points: [first, second], summary};
	}

	function factRow(fact: ReviewedFact) {
		// 关键路径:宿主按对象身份校验摘录。只代理界面状态，保留原对象并在写入成功后更新判断。
		const state = $state<ReviewState>({review: fact.review});
		function save(review: FactReview | null): void {
			void run(() => actions.reviewFact(fact, review), remaining => {
				state.review = review ?? remaining ?? undefined;
				state.draft = undefined;
				refreshRelations();
				reviewedEvidence();
			});
		}
		return { fact, state, save };
	}

	function appendDecision(text: string): void {
		decision = [decision, text].filter(Boolean).join('\n\n');
		notify('knowledge.appended');
	}

	function plainClaim(text: string): string {
		// 关键路径:移除模型提供的链接目标和嵌入语法，其余 Markdown 标点转义为普通文字。
		return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()
			.replace(/!?\[\[([^|[\]]+\|)?([^|[\]]+)\]\]/g, '$2')
			.replace(/!?\[([^[\]]*)\]\([^)]*\)/g, '$1')
			.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g,
				char => char === '<' ? '&lt;' : char === '>' ? '&gt;' : '\\' + char);
	}

	function focusCorrection(field: HTMLTextAreaElement): void {
		field.focus();
	}

	function select(path: string, checked: boolean): void {
		// 修复:分页后先前的复选框已卸载，不能从当前页面的表单反推所有选择。
		if (!checked) selected = selected.filter(item => item !== path);
		else if (selected.length < 3 && !selected.includes(path)) selected = [...selected, path];
	}

	function clearAll(): void {
		void run(() => actions.forget(), () => {
			confirmForget = false;
			relations = [];
			clearAnalysis();
			reviews = [];
			knowledge = [];
			focusConcept('');
			decision = '';
			notify('knowledge.forgotten');
		});
	}

	function clearCache(): void {
		if (!actions.clearCache || busy) return;
		// 清除后即使在本窗口重跑，也要重新取得缓存许可。
		reset();
		void run(() => actions.clearCache!(), () => notify('knowledge.cacheCleared'));
	}
</script>

{#snippet compareButton(items: string[], offsets?: number[])}
	<button type="button" disabled={!items.length || !!busy} onclick={() => compare(items, offsets)}>{$t('knowledge.compare')}</button>
{/snippet}

{#snippet candidate(pair: typeof links[number])}
	{@const {link, reasons} = pair}
	<div class="ratel-km-row ratel-km-item">
		<div class="ratel-km-stat">
			<span class="ratel-km-label">{Array.from(reasons, kind => $t(`knowledge.${kind}`)).join(' · ')}</span>
			<div>{link.a} ↔ {link.b}</div>
		</div>
		{@render compareButton([link.a,link.b], link.offsets)}
	</div>
{/snippet}

{#snippet assertion(item: Discovery | KnowledgeItem)}
	{@const from = 'nodes' in item ? item.nodes.find(node => node.direction === 'from') : item.from}
	{@const to = 'nodes' in item ? item.nodes.find(node => node.direction === 'to') : item.to}
	<div class="ratel-km-label">
		{#if from && to}
			{direction(item.kind, from, to)}
		{:else}
			{$t(item.kind === 'contrast' ? 'knowledge.comparison' : 'knowledge.analogy')}
		{/if}
	</div>
	<strong class="ratel-km-text">{item.claim}</strong>
	{#if item.difference}<p class="ratel-km-text">{$t('knowledge.difference')} · {item.difference}</p>{/if}
{/snippet}

{#snippet savedRelation(item: KnowledgeItem, browsing: boolean)}
	<div class="ratel-km-fact ratel-km-item">
		<div>{$t(item.corrected ? 'knowledge.corrected' : 'knowledge.confirmed')}</div>
		{@render assertion(item)}
		{#each item.nodes as node}
			<div class="ratel-km-row">
				{#if browsing}
					<button type="button" disabled={!!busy} aria-pressed={concept === node.action}
						onclick={() => focusConcept(concept === node.action ? '' : node.action)}>{node.action}</button>
				{:else}
					<strong>{node.action}</strong>
				{/if}
				<span>
					{$t(`knowledge.${node.side}`)} · {#if node.direction}{$t(`knowledge.${node.direction}`)} · {/if}
					{$t('knowledge.sourceNumber', {n:node.source})} · {item.paths[node.source-1]}
				</span>
			</div>
		{/each}
		<div class="ratel-km-row">
			{#if browsing}
				<button type="button" disabled={!!busy} onclick={() => run(() => actions.inspect(item), showComparison)}>{$t('knowledge.inspect')}</button>
				<button type="button" disabled={!!busy} onclick={() => loadKnowledge(item)}>{$t('knowledge.remove')}</button>
			{:else}
				<button type="button" disabled={!!busy} onclick={() => appendDecision(plainClaim(item.claim))}>{$t('knowledge.appendCorrection')}</button>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet reviewControls(state: ReviewState, save: (review: FactReview | null) => void, summary?: string, proposal?: Discovery)}
	{@const review = state.review}
	{#if state.draft !== undefined}
		{@const text = state.draft.trim()}
		{@const tooLong = text.length > MAX_CORRECTION_LENGTH}
		<label class="ratel-km-note" class:ratel-km-error={tooLong}>
			<span>
				{$t('knowledge.correctionPrompt', {limit:MAX_CORRECTION_LENGTH})}
				{#if tooLong}{text.length} / {MAX_CORRECTION_LENGTH}{/if}
			</span>
			<textarea rows="2" use:focusCorrection bind:value={state.draft} aria-invalid={tooLong} disabled={!!busy}></textarea>
		</label>
		{#if proposal?.from && proposal.to}
			<label class="ratel-km-source">
				<input type="checkbox" disabled={!!busy} bind:checked={state.reverse} />
				<span>{$t('knowledge.reverse')} · {state.reverse
					? direction(proposal.kind, proposal.to, proposal.from, true)
					: direction(proposal.kind, proposal.from, proposal.to, true)}</span>
			</label>
		{/if}
		<div class="ratel-km-row">
			<button type="button" disabled={!!busy || !text || tooLong}
				onclick={() => save({kind:'corrected',text,...(state.reverse ? {reverse:true} : {})})}>
				{$t('knowledge.saveCorrection')}
			</button>
			<button type="button" disabled={!!busy} onclick={() => {state.draft=undefined; notify();}}>{$t('common.cancel')}</button>
		</div>
	{:else if review}
		{@const text = review.kind === 'corrected' ? review.text : review.kind === 'confirmed' ? summary : undefined}
		<div class="ratel-km-row">
			<div class="ratel-km-stat" role="status">
				<strong>{$t(`knowledge.${review.kind}`)}</strong>
				{#if text && !proposal}<div class="ratel-km-text">{text}</div>{/if}
			</div>
			{#if text}
				<button type="button" disabled={!!busy} onclick={() => appendDecision(proposal ? plainClaim(text) : text)}>{$t('knowledge.appendCorrection')}</button>
			{/if}
			{#if review.kind === 'corrected'}
				<button type="button" disabled={!!busy} onclick={() => {state.draft=review.text; state.reverse=!!review.reverse;}}>{$t('knowledge.editCorrection')}</button>
			{/if}
			<button type="button" disabled={!!busy} onclick={() => save(null)}>{$t('knowledge.undoReview')}</button>
		</div>
	{:else}
		<div class="ratel-km-row">
			<button type="button" disabled={!!busy} onclick={() => save({kind:'confirmed'})}>{$t('knowledge.confirmFact')}</button>
			<button type="button" disabled={!!busy} onclick={() => save({kind:'rejected'})}>{$t('knowledge.rejectFact')}</button>
			<button type="button" disabled={!!busy} onclick={() => {state.draft=''; state.reverse=false;}}>{$t('knowledge.correctFact')}</button>
		</div>
	{/if}
{/snippet}

<div class="ratel-km">
	{#if !overview}
		<p>{$t('knowledge.intro')}</p>
		<div class="ratel-km-scope">
			<label>{$t('knowledge.folder')}<input disabled={!!busy} type="text" bind:value={folder} placeholder={$t('knowledge.all')} /></label>
			<label>{$t('knowledge.since')}<input disabled={!!busy} type="date" bind:value={since} /></label>
			<label>{$t('knowledge.until')}<input disabled={!!busy} type="date" bind:value={until} /></label>
		</div>
		{#if invalidDates}<p class="ratel-km-error">{$t('knowledge.dates')}</p>{/if}
		{#if actions.clearCache}
			<label class="ratel-km-source ratel-km-cache">
				<input type="checkbox" disabled={!!busy} bind:checked={persist} />
				<span><strong>{$t('knowledge.persist')}</strong><span>{$t('knowledge.persistHint')}</span></span>
			</label>
		{/if}
		{#if busy === 'scan'}
			<div class="ratel-km-row">
				<span role="status">{paused ? $t('knowledge.paused') : progress.total ? $t('knowledge.progress', progress) : $t('knowledge.scanning')}</span>
				<button type="button" onclick={() => { paused = !paused; actions.pause(paused); }}>{paused ? $t('knowledge.resume') : $t('knowledge.pause')}</button>
				<button type="button" onclick={() => { reset(); actions.cancel(); notify('knowledge.stopped'); }}>{$t('common.cancel')}</button>
			</div>
			{#if progress.total}<progress value={progress.done} max={progress.total}></progress>{/if}
		{:else}
			<div class="ratel-km-row">
				<span>{$t('knowledge.local')}</span>
				<button type="button" class="ratel-km-primary" disabled={invalidDates || !!busy} onclick={scan}>{$t('knowledge.start')}</button>
			</div>
		{/if}
	{:else if !comparison}
		<div class="ratel-km-row">
			<div class="ratel-km-stat">
				{#if overview.limited}
					{$t('knowledge.limited', {total: overview.total})}
				{:else}
					<strong>{$t('knowledge.coverage', {total: overview.total, count: all.length, blocks: overview.files.reduce((n, file) => n + file.offsets.length, 0)})}</strong>
					<p>{$t('knowledge.skipped', {reused: overview.reused, duplicates: overview.duplicates, skipped: overview.skipped})}</p>
				{/if}
			</div>
			<button type="button" disabled={!!busy} onclick={() => reset()}>{$t('knowledge.change')}</button>
			<button type="button" disabled={!!busy} onclick={scan}>{$t('knowledge.again')}</button>
		</div>
		{#if all.length}
			{#if overview.limited}<p>{$t('knowledge.modelAccess')}</p>{/if}
			<nav>
				{#each overview.limited ? manualTabs : tabs as name}
					<button type="button" aria-pressed={tab === name} disabled={!!busy} onclick={() => switchTab(name)}>{$t(`knowledge.${name}`)}</button>
				{/each}
			</nav>
			{#if tab === 'topics'}
				{#if !page && highlights.length}
					<strong>{$t('knowledge.highlights')}</strong>
					{#each highlights as pair}{@render candidate(pair)}{/each}
				{/if}
				<strong>{$t('knowledge.topicList')}</strong>
				{#each overview.topics.slice(offset,offset+pageSize) as topic}
					<div class="ratel-km-row ratel-km-item">
						<div class="ratel-km-stat">
							<strong>{topic.words.join(' · ')}</strong>
							<p>{topic.paths.slice(0, 2).join(' · ')}</p>
						</div>
						<button type="button" disabled={!!busy} onclick={() => switchTab('sources', topic)}>{$t('knowledge.count', {n: topic.paths.length})}</button>
						{@render compareButton(topic.paths.slice(0,2))}
					</div>
				{:else}
					<p>{$t('knowledge.noTopics')}</p>
				{/each}
				{#if ungrouped.length}
					<button type="button" disabled={!!busy} onclick={() => switchTab('sources', {paths:ungrouped,words:[]})}>
						{$t('knowledge.other')} · {$t('knowledge.count', {n:ungrouped.length})}
					</button>
				{/if}
			{:else if tab === 'connections'}
				{#if anchor}
					<div class="ratel-km-row"><strong>{anchor}</strong>
						<button type="button" disabled={!!busy} onclick={()=>switchTab('connections')}>{$t('knowledge.clearAnchor')}</button>
					</div>
				{:else}
					<p>{$t('knowledge.linkSample', {n: overview.links.length})}</p>
				{/if}
				<div class="ratel-km-row ratel-km-callout">
					<div class="ratel-km-stat">
						{$t('knowledge.sampleHint')}
						{#if sample}<p>{$t('knowledge.sampled',{count:sample.count,n:sample.links.length})}</p>{/if}
					</div>
					<button type="button" disabled={!!busy} onclick={() => run(() => actions.sample(), data => {sample = data; page = 0;})}>{$t('knowledge.sample')}</button>
				</div>
				{#each links.slice(offset,offset+pageSize) as pair}
					{@render candidate(pair)}
				{:else}
					<p>{$t('knowledge.noLinks')}</p>
				{/each}
			{:else if tab === 'model'}
				{#if knowledge?.length}
					<KnowledgeGraph items={knowledge} bind:reviews {concept}
						onInspect={item=>run(()=>actions.inspect(item),showComparison)} disabled={!!busy} />
					<p>{$t('knowledge.modelHint')}</p>
					{#if concept}
						<div class="ratel-km-row">
							<strong>{concept}</strong>
							<button type="button" disabled={!!busy} onclick={() => focusConcept('')}>{$t('knowledge.allInTopic')}</button>
						</div>
					{/if}
					{#each neighbors.slice(offset,offset+pageSize) as item (item)}
						{@render savedRelation(item, true)}
					{/each}
				{:else if knowledge}
					<p>{$t('knowledge.modelEmpty')}</p>
					<div class="ratel-km-row">
						{#if !overview.limited}
							<button type="button" disabled={!!busy} onclick={() => switchTab('connections')}>{$t('knowledge.chooseDiscovery')}</button>
						{/if}
						<button type="button" disabled={!!busy} onclick={() => switchTab('sources')}>{$t('knowledge.chooseSource')}</button>
					</div>
				{/if}
			{:else}
				{#if group}
					<div class="ratel-km-row">
						<strong>{group.words.join(' · ') || $t('knowledge.other')}</strong>
						<button type="button" disabled={!!busy} onclick={() => switchTab('sources')}>{$t('knowledge.allInTopic')}</button>
					</div>
				{/if}
				<div class="ratel-km-row">
					<span>{$t('knowledge.selection')} · {$t('knowledge.selected',{n:selected.length})}</span>
					{#if selected.length}<button type="button" disabled={!!busy} onclick={() => {selected=[];}}>{$t('knowledge.clear')}</button>{/if}
					{#if selected.length===1 && links.some(({link})=>link.a===selected[0] || link.b===selected[0])}
						<button type="button" disabled={!!busy} onclick={()=>{
							const path=selected[0]!;
							switchTab('connections');
							anchor=path;
						}}>{$t('knowledge.bySource')}</button>
					{/if}
					{@render compareButton(selected)}
				</div>
				<input type="search" aria-label={$t('knowledge.filter')} placeholder={$t('knowledge.filter')} bind:value={filter} oninput={() => {page=0;}} />
				{#each paths.slice(offset,offset+pageSize) as path}
					<label class="ratel-km-source">
						<input type="checkbox" disabled={!!busy || (selected.length >= 3 && !selected.includes(path))}
							checked={selected.includes(path)} onchange={event => select(path, event.currentTarget.checked)} />
						{path}
					</label>
				{/each}
			{/if}
			{#if total > pageSize}
				<div class="ratel-km-row ratel-km-pages">
					<button type="button" disabled={page === 0 || !!busy} onclick={() => page--}>{$t('knowledge.previous')}</button>
					{page+1} / {Math.ceil(total/pageSize)}
					<button type="button" disabled={offset+pageSize >= total || !!busy} onclick={() => page++}>
						{$t(tab === 'connections' ? 'knowledge.nextGroup' : 'knowledge.next')}
					</button>
				</div>
			{/if}
		{:else}
			<p>{$t('knowledge.empty')}</p>
		{/if}
	{:else}
		<div class="ratel-km-row">
			<button type="button" disabled={!!busy} onclick={leaveComparison}>← {$t('knowledge.back')}</button>
		</div>
		{#if preview}
			<p>{$t('knowledge.previewHint')}</p>
			{#if saveTarget}<p>{$t('knowledge.target',{name:saveTarget})}</p>{/if}
			<pre>{markdown}</pre>
			<div class="ratel-km-row">
				<button type="button" disabled={!!busy} onclick={() => {preview=false; notify();}}>{$t('knowledge.edit')}</button>
				{#if actions.insert}
					<button type="button" disabled={!!busy} onclick={() => run(() => actions.insert!(markdown), () => notify('knowledge.inserted'))}>{$t('knowledge.insert')}</button>
				{/if}
				<button type="button" class="ratel-km-primary" disabled={!!busy || (!!actions.previewSave && !saveTarget)}
					onclick={() => run(() => saveTarget ? actions.save(markdown,saveTarget) : actions.save(markdown), () => {saveTarget=undefined;notify('knowledge.saved');})}>{$t('knowledge.save')}</button>
			</div>
		{:else}
			{#if comparison.retained}{@render savedRelation(comparison.retained, false)}{/if}
			<div class="ratel-km-excerpts">
				{#each comparison.excerpts as part, i}
					<article>
						<strong>{i + 1}. {part.path}</strong>
						<div class="ratel-km-text">{part.text}</div>
						<button type="button" disabled={!!busy} onclick={() => run(() => actions.open(part), () => notify())}>
							{$t('knowledge.open')} · {$t('knowledge.line', {line: part.line + 1})}
						</button>
					</article>
				{/each}
			</div>
			{#if relations.length}
				<p>{$t('knowledge.relationsHint')}</p>
				{#each relations as {relation, state, save}, i (relation)}
					{@const label = $t('knowledge.relation', {n:i+1})}
					{@const details = relationDetails(relation, comparison.excerpts)}
					<div class="ratel-km-fact ratel-km-item" role="group" aria-label={label}>
						<div class="ratel-km-label" class:ratel-km-rejected={state.review?.kind === 'rejected'}>
							{label} · {$t(`knowledge.${relation.kind}`)}
						</div>
						<div class="ratel-km-excerpts">
							{#each details.points as {n, order, quote}}
								<div>
									<strong>{$t('knowledge.sourceOrder', {n, order})}</strong>
									<p class="ratel-km-quote">{quote}</p>
								</div>
							{/each}
						</div>
						{#if relation.stale}<p role="status">{$t('knowledge.staleRelation')}</p>{/if}
						{@render reviewControls(state, save, details.summary)}
					</div>
				{/each}
			{/if}
			<div class="ratel-km-row ratel-km-callout">
				<div class="ratel-km-stat">
					<strong>{$t('knowledge.analysis')}</strong>
					{#if comparison.questions}
						<p class="ratel-km-text">{comparison.questions}</p>
					{/if}
					{#if !comparison.model}
						<p>{$t('knowledge.noModel')}</p>
					{:else if comparison.estimated > 4000 || comparison.outputLimit === 0}
						<p>{$t('knowledge.tooLarge')}</p>
					{:else}
						<p>{$t('knowledge.destination',{model:comparison.model,count:comparison.excerpts.length,estimated:comparison.estimated})}</p>
						{#if comparison.outputLimit}
							<p>{$t('knowledge.outputLimit',{n:comparison.outputLimit})}</p>
						{/if}
						{#if quote}
							<AnalysisBudget bind:limits {quote} disabled={!!busy} />
						{/if}
					{/if}
				</div>
				{#if comparison.model && comparison.estimated <= 4000 && comparison.outputLimit !== 0}
					<button type="button" disabled={!!busy || quote?.allowed===false} onclick={analyze}>{$t('knowledge.send')}</button>
				{/if}
			</div>
			{#if facts}
				{#if discoveries.length}
					<p>{$t('knowledge.discoveryHint')}</p>
				{:else}
					<p>{$t('knowledge.noDiscovery')}</p>
				{/if}
				{#each discoveries as {proposal, presented, witnesses, state, save}, i (proposal)}
					{@const label = $t(state.review?.kind === 'corrected' ? 'knowledge.correctedDiscovery' : 'knowledge.discovery', {n:i+1})}
					<div class="ratel-km-fact ratel-km-callout" role="group" aria-label={label}>
						<div class:ratel-km-rejected={state.review?.kind === 'rejected'}>
							{label}{#if !state.review} · {$t('knowledge.pending')}{/if}
						</div>
						{@render assertion(presented)}
						<div class="ratel-km-excerpts">
							{#each witnesses as {fact, labels}}
								{@const part = comparison.excerpts[fact.source-1]}
								<div>
									<strong>{$t('knowledge.sourceNumber', {n:fact.source})} · {part?.path}</strong>
									<div class="ratel-km-label">{labels.map(key => $t(key)).join(' · ')} · {$t(modeLabel[fact.mode])} · {fact.action}</div>
									<p class="ratel-km-quote">{fact.quote}</p>
									{#if part}
										<button type="button" disabled={!!busy} onclick={() => run(() => actions.open(part), () => notify())}>
											{$t('knowledge.open')} · {fact.source}
										</button>
									{/if}
								</div>
							{/each}
						</div>
						{#if proposal.stale}<p role="status">{$t('knowledge.staleRelation')}</p>{/if}
						{@render reviewControls(state, save, proposal.claim, proposal)}
					</div>
				{/each}
				{#if unknowns.length}
					<div>
						<strong>{$t('knowledge.unknowns')}</strong>
						{#each unknowns as question}<p>{question}</p>{/each}
					</div>
				{/if}
				<p>{facts.length ? $t('knowledge.review') : $t('knowledge.none')}</p>
				{#each facts as {fact, state, save}, i (fact)}
					{@const source = comparison.excerpts[fact.source-1]}
					{@const review = state.review}
					{@const label = $t('knowledge.modelFact', {n:i+1})}
					<div class="ratel-km-fact ratel-km-item" role="group" aria-label={label}>
						<div class="ratel-km-row">
							<div class="ratel-km-stat">
								<span class="ratel-km-label">{label} · {$t(modeLabel[fact.mode])}</span>
								<span class:ratel-km-rejected={review?.kind === 'rejected'}>{fact.action}</span>
								<p class="ratel-km-quote">{fact.quote}</p>
							</div>
							{#if source}
								<button type="button" disabled={!!busy} onclick={() => run(() => actions.open(source), () => notify())}>
									{$t('knowledge.open')} · {fact.source}
								</button>
							{/if}
						</div>
						{@render reviewControls(state, save)}
					</div>
				{/each}
			{/if}
			{#if comparison.legacyDecision}
				<details>
					<summary>{$t('knowledge.legacyDecision')}</summary>
					<div class="ratel-km-text">{comparison.legacyDecision}</div>
				</details>
			{/if}
			<label class="ratel-km-note">
				<strong>{$t('knowledge.decision')}</strong>
				<textarea rows="3" bind:value={decision} disabled={!!busy} placeholder={$t('knowledge.prompt')}></textarea>
			</label>
			<div class="ratel-km-row">
				<button type="button" disabled={!!busy || !decision.trim()} onclick={() => run(() => actions.remember(decision.trim()), () => notify('knowledge.remembered'))}>
					{$t('knowledge.remember')}
				</button>
				<button type="button" disabled={!!busy} onclick={() => run(() => actions.remember(''), () => {decision='';notify('knowledge.decisionCleared');})}>
					{$t('knowledge.clearDecision')}
				</button>
				<button type="button" class="ratel-km-primary" disabled={!!busy || !markdown} onclick={() => {saveTarget=actions.previewSave?.();preview=true;notify();}}>{$t('knowledge.preview')}</button>
			</div>
			{#if !markdown}<p>{$t('knowledge.unsafe')}</p>{/if}
		{/if}
	{/if}
	{#if busy && busy !== 'scan'}<span role="status">{$t('knowledge.busy')}</span>{/if}
	{#if message}<p role="status" class:ratel-km-error={failed}>{$t(message)}</p>{/if}
	{#if !comparison}
		<div class="ratel-km-row ratel-km-reset">
			{#if confirmForget}
				<button type="button" disabled={!!busy} onclick={() => {confirmForget=false;}}>{$t('common.cancel')}</button>
				<button type="button" class="ratel-km-error" disabled={!!busy} onclick={clearAll}>{$t('knowledge.forgetConfirm')}</button>
			{:else}
				{#if actions.clearCache}
					<button type="button" disabled={!!busy} onclick={clearCache}>{$t('knowledge.clearCache')}</button>
				{/if}
				<button type="button" disabled={!!busy} onclick={() => {confirmForget=true;}}>{$t('knowledge.forget')}</button>
			{/if}
		</div>
	{/if}
</div>

<style>
	:global(.modal.ratel-knowledge-modal) { width: min(840px, 94vw); }
	.ratel-km {
		display: grid;
		grid-template-columns: minmax(0,1fr);
		gap: 12px;
		color: var(--text-normal);
		font-size: var(--font-ui-small);
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.ratel-km p, .ratel-km pre { margin: 0; }
	.ratel-km p, .ratel-km-pages, .ratel-km-row > span { color: var(--text-muted); }
	.ratel-km strong { color: var(--text-normal); font-weight: var(--font-semibold); }
	.ratel-km button { white-space: normal; height: auto; min-height: var(--input-height); text-align: start; }
	.ratel-km .ratel-km-primary { color: var(--text-on-accent); background: var(--interactive-accent); }
	.ratel-km .ratel-km-primary:hover { background: var(--interactive-accent-hover); }
	.ratel-km .ratel-km-error { color: var(--text-error); }
	.ratel-km-scope, .ratel-km-excerpts { display: grid; gap:12px; grid-template-columns: repeat(auto-fit,minmax(min(100%,160px),1fr)); }
	.ratel-km-scope label, .ratel-km-note { display:grid; min-width:0; gap:6px; }
	.ratel-km input:not([type="checkbox"]), .ratel-km textarea { min-width:0; width:100%; }
	.ratel-km textarea { resize:vertical; min-height:80px; font:inherit; }
	.ratel-km-row, .ratel-km nav, .ratel-km-source { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
	.ratel-km-row > span, .ratel-km-stat { flex:1 1 200px; min-width:0; }
	.ratel-km-item { padding-bottom:10px; border-bottom:1px solid var(--background-modifier-border); }
	.ratel-km-fact { display:grid; gap:8px; grid-template-columns:minmax(0,1fr); }
	.ratel-km-quote { padding-inline-start:8px; border-inline-start:2px solid var(--background-modifier-border); white-space:pre-wrap; }
	.ratel-km-rejected { color:var(--text-muted); text-decoration:line-through; }
	.ratel-km nav { padding-block:4px; border-bottom:1px solid var(--background-modifier-border); }
	.ratel-km button[aria-pressed="true"] { color: var(--text-accent); background: var(--background-secondary); font-weight:var(--font-semibold); }
	.ratel-km-label { font-size:var(--font-ui-smaller); color:var(--text-accent); }
	.ratel-km-source { cursor:pointer; flex-wrap:nowrap; }
	.ratel-km-source input { flex-shrink:0; }
	.ratel-km-cache { align-items:baseline; }
	.ratel-km-cache span span { display:block; color:var(--text-muted); }
	.ratel-km progress { width:100%; }
	.ratel-km-pages { justify-content:center; }
	.ratel-km-excerpts { grid-template-columns: repeat(auto-fit,minmax(min(100%,220px),1fr)); }
	.ratel-km article, .ratel-km-callout, .ratel-km pre {
		min-width:0;
		padding:12px;
		border-radius:8px;
		border:1px solid var(--background-modifier-border);
		background:var(--background-secondary);
	}
	.ratel-km article { display:flex; flex-direction:column; align-items:start; gap:10px; }
	.ratel-km-text { flex:1; font-family:var(--font-text); }
	.ratel-km-text, .ratel-km pre { white-space:pre-wrap; overflow-wrap:anywhere; max-width:100%; }
	.ratel-km-reset { justify-content:flex-end; }
	.ratel-km-reset button { color: var(--text-muted); font-size:var(--font-ui-smaller); }
</style>
