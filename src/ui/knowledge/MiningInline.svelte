<script lang="ts">
	/**
	 * @file src/ui/knowledge/MiningInline.svelte
	 * @description 当前会话内的本地报告、分组预览和按任务授权。报告只以隔离静态文档显示。
	 * @module ui/knowledge/MiningInline
	 */
	import { onMount } from 'svelte';
	import type { Excerpt } from '../../core/knowledge-evidence';
	import type { BudgetLimits, BudgetPreview } from '../../core/knowledge-budget';
	import type { KnowledgeTask, MiningPreview, ProbePreview } from '../../core/knowledge-task';
	import type { RoundResult } from '../../core/knowledge-rounds';
	import type { KnowledgeCitation } from '../../core/knowledge-launch';
	import { t } from '../../i18n';
	import AnalysisBudget from './AnalysisBudget.svelte';
	import { miningTakeaway,renderMiningReport } from './report';
	import { signalText } from './signal-text';

	// 旧版选材实验仅供对照测试，不能通过聊天宿主创建独立任务。
	type Job={ task:KnowledgeTask; identity:string; close():void };
	type Snapshot={html:string; summary:string};
	let {start,focus,finish,dismiss,reveal,attach,saved}:{
		start:(question:string,invalidated:()=>void)=>Promise<Job>;
		focus:string;
		finish:(snapshot:Snapshot)=>void;
		dismiss:()=>void;
		reveal:(part:Excerpt)=>Promise<void>;
		attach:(block:Omit<KnowledgeCitation,'sessionId'>)=>void;
		saved?:Snapshot;
	}=$props();

	let plan=$state.raw<MiningPreview>();
	let job=$state.raw<Job>();
	let report=$state.raw<Snapshot>();
	let busy=$state<'scan'|'model'|'probe'>();
	let followup=$state.raw<ProbePreview>();
	let extra=$state<number[]>([]);
	let includePairs=$state(false);
	let firstReady=$state(false);
	let firstUsage:{body:string;requests:number}|undefined;
	let problem=$state<'failed'|'invalid'>();
	let folder=$state(''), since=$state(''), until=$state(''), question=$state('');
	let selected=$state<number[]>([]);
	let includeSignals=$state(true);
	let limits=$state<BudgetLimits>({});
	let expanded=$state(false),done=$state(0),total=$state(0);
	let revision=0;
	let approvedScope=$state('');
	const draftScope=$derived(JSON.stringify([folder,since,until,question]));
	const dirty=$derived(approvedScope!==draftScope);
	const withSignals=$derived(includeSignals && !!plan?.signals?.length);
	const quote=$derived(job?.task.quote(selected[0]??-1,{...limits},withSignals));
	const estimate=$derived(plan && job?.task.estimate([...selected],{...limits},withSignals));
	const count=$derived(selected.length+(selected.length>1?1:0));
	const canIncludePairs=$derived(withSignals && followup?.withSignals && !!followup.links.length);
	const sendPairs=$derived(!!canIncludePairs && includePairs);
	const nextQuote=$derived(followup && extra.length ? job?.task.probeQuote([...extra],sendPairs) : undefined);
	// 预览编号固定。取消某篇后，与它有关的配对都不再列入授权。
	const pairs=$derived(sendPairs ? followup?.links.filter(link=>
		(link.from===1 || extra.includes(link.from-2)) && (link.to===1 || extra.includes(link.to-2))) : []);

	function reset() {
		revision++;
		job?.close();
		job=undefined;
		plan=undefined;
		followup=undefined;
		firstReady=false;
		firstUsage=undefined;
		extra=[];
		report=undefined;
		busy=undefined;
		expanded=false;
		problem=undefined;
		done=total=0;
	}

	function fail(id:number,invalid=false) {
		if (id!==revision) return;
		reset();
		problem=invalid?'invalid':'failed';
	}

	async function scan() {
		reset();
		const id=revision;
		busy='scan';
		approvedScope=draftScope;
		try {
			const handle=await start(question.trim(),()=>fail(id,true));
			if (id!==revision) {handle.close();return;}
			job=handle;
			const end=until ? new Date(until+'T00:00:00') : undefined;
			if (end) end.setDate(end.getDate()+1);
			const preview=await handle.task.prepare({
				folder:folder.trim(),since:since?new Date(since+'T00:00:00').getTime():undefined,until:end?.getTime(),
			},(n,m)=>{if (id===revision) {done=n;total=m;}});
			if (id!==revision) return;
			plan=preview;
			selected=preview.groups.map((_,i)=>i);
			report={html:renderMiningReport(preview.overview,{batches:[]}),summary:miningTakeaway(preview.overview,{batches:[]})};
			busy=undefined;
		} catch {fail(id);}
	}

	function usageText(usage:BudgetPreview) {
		return $t('mining.count',{
			n:usage.requests,input:usage.input,output:usage.output,
		});
	}

	function snapshot(handle:Job,preview:MiningPreview,result:RoundResult):Snapshot {
		const usage=handle.task.quote(selected[0]!,limits,withSignals);
		const body=miningTakeaway(preview.overview,result);
		if (!firstReady) firstUsage={body,requests:usage?.requests??0};
		const summary=body+(usage?'\n'+usageText(usage):'');
		return {summary,html:renderMiningReport(preview.overview,result)};
	}

	function keepFirst(value:Snapshot):Snapshot {
		if (busy!=='probe' || !job || !firstUsage) return value;
		// 修复:关闭任务会清除可报价的材料。先核对最新预留，避免漏计已派发请求或把派发前取消算成已发送。
		const usage=job.task.quote(selected[0]!,limits,withSignals);
		if (!usage || usage.requests<=firstUsage.requests) return value;
		return {html:value.html,summary:[firstUsage.body,usageText(usage),$t('mining.probe.cancelled')].join('\n')};
	}

	function complete(value:Snapshot) {
		reset();
		report=value;
		finish(value);
	}

	function close() {
		if (firstReady && report) complete(keepFirst(report));
		else {reset();dismiss();}
	}

	async function analyze() {
		if (!plan || firstReady || dirty || busy || !job || !selected.length || !quote?.allowed) return;
		const id=revision;
		const handle=job;
		const preview=plan;
		const authorizedSignals=withSignals;
		busy='model';
		done=0;
		total=count;
		try {
			const result=await handle.task.analyze([...selected],{...limits},(n,m)=>{
				if (id===revision) {done=n;total=m;}
			},authorizedSignals);
			if (id!==revision) return;
			report=snapshot(handle,preview,result);
			firstReady=true;
			expanded=false;
			// 这里只在本地选材，下一次派发必须等用户看到新片段和报价再确认。
			const next=await handle.task.prepareProbe?.();
			if (id!==revision) return;
			if (!next?.candidates.length) {complete(report);return;}
			followup=next;
			extra=next.candidates.slice(0,3).map((_,i)=>i);
			includePairs=authorizedSignals && next.withSignals;
			busy=undefined;
		} catch {fail(id,true);}
	}

	async function probe() {
		if (!followup || !plan || !job || busy || dirty || !nextQuote?.allowed) return;
		const id=revision;
		const handle=job;
		const preview=plan;
		// 关键路径: 同一帧重复点击也只能发起一次。任务内部仍会复查权限、原文和额度。
		busy='probe';
		try {
			const result=await handle.task.probe([...extra],sendPairs);
			if (id!==revision) return;
			complete(snapshot(handle,preview,result));
		} catch {fail(id,true);}
	}

	async function useSource(part:Excerpt,insert:boolean) {
		if (!job) return;
		const id=revision;
		const handle=job;
		try {
			await handle.task.check();
			if (id!==revision) return;
			if (insert) attach({identity:handle.identity,sources:[{path:part.path,version:handle.task.version(part.path)}],
				markdown:part.path+' · L'+(part.line+1)+'\n> '+part.text.replaceAll('\n','\n> ')});
			else await reveal(part);
		} catch {fail(id,true);}
	}

	function download() {
		if (!report) return;
		const url=URL.createObjectURL(new Blob([report.html],{type:'text/html;charset=utf-8'}));
		const a=document.createElement('a');
		a.href=url;
		a.download='ratel-'+Date.now()+'.html';
		a.click();
		window.setTimeout(()=>URL.revokeObjectURL(url),1000);
	}

	onMount(()=>{
		const abandon=dismiss;
		const save=finish;
		question=focus;
		if (saved) report=saved;
		else void scan();
		return ()=>{
			// 切回旧会话时，不能擅自以默认全库范围重启未完成的选材。
			if (firstReady && report) save(keepFirst(report));
			else if (job || busy || problem) abandon();
			reset();
		};
	});
</script>

<section class="ratel-mining" aria-label={$t('mining.title')}>
	<div class="bar">
		<strong>{$t('mining.title')}</strong>
		{#if report && (!busy || firstReady) && (!plan || !dirty)}
			<button type="button" class="clickable-icon" data-mining="preview" aria-expanded={expanded}
				onclick={()=>expanded=!expanded}>{$t(expanded?'mining.hide':'mining.preview')}</button>
			<button type="button" class="clickable-icon" title={$t('mining.saveHint')} onclick={download}>{$t('mining.save')}</button>
		{/if}
		<button type="button" class="clickable-icon" onclick={close}>{$t(busy?'common.cancel':'common.close')}</button>
	</div>
	{#if report && (!busy || firstReady) && (!plan || !dirty)}
		<p class="summary">{report.summary}</p>
		{#if expanded}
			<iframe title={$t('mining.title')} sandbox="" srcdoc={report.html}></iframe>
		{/if}
	{/if}
	{#if busy}
		{#if firstReady}
			<p role="status">{$t(busy==='probe'?'mining.probe.running':'knowledge.scanning')}</p>
		{:else}
			<p role="status">{busy==='model'?$t('mining.step',{step:Math.max(1,done),total}):$t('knowledge.scanning')}</p>
			{#if total}<progress max={total} value={done}></progress>{/if}
		{/if}
	{:else if followup}
		<div class="probe">
			<strong>{$t('mining.probe.title')} · {$t(`mining.probe.${followup.kind}`)}</strong>
			<p class="summary">{followup.question}</p>
			<p>1 · {$t('mining.probe.anchor')} · {followup.anchor.path} · L{followup.anchor.line+1}</p>
			<p class="summary">{followup.anchor.text}</p>
			{#each followup.candidates.slice(0,3) as part,i}
				<label class="check"><input type="checkbox" data-mining="candidate" value={i} bind:group={extra}/>
					{i+2} · {$t('mining.probe.candidate')} · {part.path} · L{part.line+1}</label>
				<p class="summary">{part.text}</p>
			{/each}
			{#if canIncludePairs}
				<label class="check"><input type="checkbox" data-mining="probe-signals" bind:checked={includePairs}/>
					{$t('mining.probe.signals')}</label>
				{#if pairs?.length}
					{#each pairs as pair}
						<p>{pair.from} ↔ {pair.to} · {$t('mining.signal.similarity',{value:pair.similarity.toFixed(4)})}</p>
					{/each}
					<p>{$t('mining.probe.legend')}</p>
				{/if}
			{/if}
			<p>{plan?.model} · {$t('mining.probe.note')}</p>
			{#if nextQuote}
				<p class="summary">{nextQuote.cost===undefined?$t('knowledge.budget.unknown'):$t('knowledge.budget.cost',{amount:nextQuote.cost})}
					{#if nextQuote.remaining!==undefined} · {$t('knowledge.budget.remaining',{amount:nextQuote.remaining})}
					{:else if !limits.cap?.trim()} · {$t('knowledge.budget.uncapped')}{/if}</p>
				{#if nextQuote.reason}
					<p role="status">{$t(nextQuote.reason==='exhausted'?'mining.probe.exhausted':`knowledge.budget.${nextQuote.reason}`)}</p>
				{/if}
			{:else}
				<p role="status">{$t(extra.length?'mining.invalid':'mining.probe.empty')}</p>
			{/if}
			<div class="bar">
				<button type="button" class="mod-cta" data-mining="probe" disabled={!nextQuote?.allowed}
					onclick={()=>void probe()}>{$t('mining.probe.send')}</button>
				<button type="button" data-mining="keep" onclick={close}>{$t('mining.probe.keep')}</button>
			</div>
		</div>
	{:else}
		{#if problem}<p role="status">{problem==='invalid'?$t('mining.invalid'):$t('knowledge.failed')}</p>{/if}
		{#if !saved && (plan || problem)}
			<details>
				<summary>{$t('mining.scope')}</summary>
				<label>{$t('knowledge.folder')}<input type="text" bind:value={folder}/></label>
				<label>{$t('knowledge.since')}<input type="date" bind:value={since}/></label>
				<label>{$t('knowledge.until')}<input type="date" bind:value={until}/></label>
				<label>{$t('mining.focus')}<input type="text" bind:value={question}/></label>
				<button type="button" onclick={()=>void scan()}>{$t('mining.rescan')}</button>
			</details>
		{/if}
		{#if plan}
			{#if dirty}
				<p role="status">{$t('mining.changed')}</p>
				<button type="button" class="mod-cta" onclick={()=>void scan()}>{$t('mining.rescan')}</button>
			{:else if plan.overview.limited}
				<p>{$t('mining.noIndex')}</p>
			{:else if !plan.groups.length}
				<p>{$t('mining.noPair')}</p>
			{:else}
				<details open>
					<summary>{$t(plan.model?'mining.groups':'mining.localGroups',{selected:selected.length,total:plan.groups.length})}</summary>
					{#if plan.model}
						<p class="summary">{$t('mining.prompt')}<br/>{plan.questions}</p>
					{:else if plan.signals?.length}
						<p>{$t('mining.signal.local')}</p>
					{/if}
					{#each plan.groups as group,i}
						{@const signal=plan.signals?.[i]}
						{@const names=group.map(p=>p.path.split('/').pop()).join(' ↔ ')}
						{#if plan.model}
							<label class="check"><input type="checkbox" value={i} bind:group={selected}/>{names}</label>
						{:else}
							<p class="summary">{names}</p>
						{/if}
						{#if signal && (!plan.model || (withSignals && selected.includes(i)))}
							{@const clues=signalText(signal,group,$t)}
							<details class="ratel-mining-signals">
								<summary>{clues.summary}</summary>
								{#each clues.rows as row}
									<p><b>{row.label}</b><br/>{row.stats}<br/>{row.time}</p>
								{/each}
							</details>
						{/if}
						{#each group as part}
							<p class="summary">{part.text}</p>
							<div class="bar">
								<button type="button" title={part.path} onclick={()=>void useSource(part,false)}>{$t('knowledge.open')} · L{part.line+1}</button>
								<button type="button" onclick={()=>void useSource(part,true)}>{$t('knowledge.insert')}</button>
							</div>
						{/each}
					{/each}
				</details>
				{#if plan.model}
					{#if plan.signals?.length}
						<label class="check"><input type="checkbox" data-mining="signals" bind:checked={includeSignals}/>
							{$t('mining.signal.include')}</label>
						{#if withSignals}
							<p>{$t('mining.signal.privacy')}</p>
							<p>{$t('mining.signal.legend')}</p>
						{/if}
					{/if}
					<p>{plan.model} · {$t('mining.note')}</p>
					{#if quote}
						{#if withSignals && quote.reason==='size'}
							<p role="status">{$t('mining.signal.size')}</p>
						{:else}
							<AnalysisBudget bind:limits {quote}/>
							{#if estimate!==undefined && count>1}
								<p>{$t('mining.fullCost',{n:count,amount:estimate})}</p>
							{/if}
						{/if}
						<p>{$t('mining.limit')}</p>
						<button type="button" class="mod-cta" data-mining="analyze" disabled={!quote.allowed}
							onclick={()=>void analyze()}>{$t('mining.send',{n:count})}</button>
					{/if}
				{:else}
					<p>{$t('mining.noModel')}</p>
				{/if}
			{/if}
		{/if}
	{/if}
</section>

<style>
	.ratel-mining {max-height:44vh;overflow:auto;overflow-wrap:anywhere;min-width:0;flex:none;padding:var(--size-4-2) var(--size-4-3);border-block-start:1px solid var(--background-modifier-border);font-size:var(--font-ui-small);color:var(--text-normal);}
	.bar {display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
	.probe {border-top:1px solid var(--background-modifier-border);margin-top:var(--size-4-3);padding-top:var(--size-4-3);}
	strong {margin-inline-end:auto;}
	p {margin-block:6px;line-height:1.5;color:var(--text-muted);}
	p.summary {white-space:pre-wrap;color:var(--text-normal);}
	details {margin-block:8px;}
	.ratel-mining-signals {font-variant-numeric:tabular-nums;padding-inline-start:var(--size-4-2);border-inline-start:2px solid var(--background-modifier-border);}
	summary {cursor:pointer;color:var(--text-accent);}
	label {display:grid;gap:4px;margin-block:8px;}
	label.check {display:flex;align-items:center;padding-top:8px;border-top:1px solid var(--background-modifier-border);}
	input:not([type="checkbox"]),progress,iframe {width:100%;min-width:0;}
	iframe {height:32vh;border:0;}
</style>
