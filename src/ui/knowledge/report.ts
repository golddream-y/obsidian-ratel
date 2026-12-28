/**
 * @file src/ui/knowledge/report.ts
 * @description 从同一份本地统计和复核结果生成会话摘要与独立离线报告
 * @module ui/knowledge/report
 * @depends core/knowledge-rounds, core/knowledge-session, i18n
 */
import { get } from 'svelte/store';
import type { Fact } from '../../core/knowledge-proposals';
import { probeSeed } from '../../core/knowledge-probe';
import type { ReviewBatch, RoundResult } from '../../core/knowledge-rounds';
import type { Overview } from '../../core/knowledge-session';
import { langStore, tNow } from '../../i18n';
import type { Citation, Finding } from './report-map';
import { mapStyles, renderReportMap } from './report-diagram';
import { escape } from './report-text';
import { signalText } from './signal-text';

const MAX_TOPICS = 8;
const SHORT_CLAIM = 120;
const stageOrder = { probe: 0, synthesis: 1, extract: 2 } as const;
const modeKeys = { 记录: 'knowledge.record', 预期: 'knowledge.forecast', 否定: 'knowledge.denied', 未知: 'knowledge.unknown' } as const;
function balance(finding: Finding): string {
	return tNow('miningReport.counts', {
		support: new Set(finding.support.map(c => c.path)).size,
		against: new Set(finding.against.map(c => c.path)).size,
	});
}

function summarize(overview: Overview, result: RoundResult) {
	const paths = new Set(overview.files.map(file => file.path));
	// 缺少索引时 files 列的是可手工选取的笔记，不能算成已用向量覆盖。
	const indexed = overview.limited ? 0 : paths.size;
	const scope = tNow('miningReport.scope', {
		total: overview.total, indexed, duplicates: overview.duplicates,
		missing: overview.limited ? overview.total : overview.skipped,
	}) + (overview.sampledOut ? ' · '+tNow('miningReport.sampledOut',{n:overview.sampledOut}) : '');
	const topics = indexed ? overview.topics.map(topic => {
		const covered = new Set(topic.paths.filter(path => paths.has(path)));
		return { title: topic.words.join(' · '), paths: covered, count: covered.size };
	}).filter(topic => topic.count && topic.title).sort((a, b) => b.count - a.count) : [];

	const reviewed = new Set<string>();
	const initial = new Set<string>();
	const sources = new Map<string, Citation>();
	const questions = new Set<string>();
	const findings: Finding[] = [];
	// 追查会列出配对双方的路径。来源已不在范围内时，整轮不再回放。
	const batches = result.batches.filter(batch => batch.stage !== 'probe' ||
		(batch.probe && batch.excerpts.length > 1 && batch.excerpts.every(part => paths.has(part.path))))
		.sort((a, b) => stageOrder[a.stage] - stageOrder[b.stage]);
	const probe = batches.find(batch => batch.stage === 'probe');
	for (const { stage, analysis, excerpts } of batches) {
		for (const part of excerpts) if (paths.has(part.path)) {
			reviewed.add(part.path);
			if (stage !== 'probe') initial.add(part.path);
		}
		for (const question of analysis.unknowns) questions.add(question.trim());

		// 事实编号只在一轮中有效。跨组复核重新编排过原句，引用需按真实位置合并。
		const located = new Map<Fact, Citation>();
		for (const fact of analysis.facts) {
			const part = excerpts[fact.source - 1];
			if (!part || !paths.has(part.path) || !fact.quote) continue;
			const start = part.text.indexOf(fact.quote);
			if (start < 0 || start !== part.text.lastIndexOf(fact.quote)) continue;
			// 同一句中的不同动作可以指向相反的判断，只有同一事实才合并编号。
			const key = JSON.stringify([part.path, part.offset + start, fact.quote, fact.mode, fact.action]);
			// Excerpt.line 从零开始，原句可能位于片段中部。
			const line = part.line + part.text.slice(0, start).split('\n').length;
			const cite = sources.get(key) ?? { id: sources.size + 1, path: part.path, line, fact };
			sources.set(key, cite);
			located.set(fact, cite);
		}
		for (const edge of analysis.relations) {
			const related = edge.dependencies ?? [];
			// 缺了任一支持、反例或间接依据，都不能继续展示同一判断。
			if (![...edge.support, ...edge.against, ...related].every(f => located.has(f))) continue;
			const resolve = (fact: Fact) => located.get(fact)!;
			const support = edge.support.map(resolve);
			if (new Set(support.map(c => c.path)).size < 2) continue;
			findings.push({ edge, crossGroup: stage === 'synthesis', probe: stage === 'probe',
				support, against: edge.against.map(resolve), context: related.map(resolve) });
		}
	}
	// 修复:未追加或额度、响应受限时，保留首轮已核验的追问。实际追查过的问题只在追查区显示。
	if (probe?.probe) questions.delete(probe.probe.question.trim());
	else {
		const seed = probeSeed({batches});
		if (seed && paths.has(seed.anchor.path)) questions.add(seed.question.trim());
	}
	const groups = batches.filter(batch => batch.stage === 'extract').length;
	const sample = [
		result.sentNotes !== undefined ? tNow('mining.sent', {n:result.sentNotes}) : '',
		batches.length ? tNow('miningReport.sample', { groups, notes: reviewed.size }) : '',
		probe ? tNow('miningReport.additional', { first: initial.size, added: reviewed.size - initial.size }) : '',
	].filter(Boolean).join(' ');
	const status = result.stopped ? tNow(`miningReport.${result.stopped}`) : batches.length ? '' : tNow('miningReport.local');
	return { scope, sample, status, topics, indexed, findings, probe, questions: [...questions], citations: [...sources.values()] };
}

/**
 * 给原会话提供纯文本摘要，保留范围和未完成原因。模型判断只摘要，完整引文留在报告。
 * @param overview 本次本地扫描结果
 * @param result 所有已完成、可复核的轮次
 * @returns 供聊天界面以普通文本显示的短句
 */
export function miningTakeaway(overview: Overview, result: RoundResult): string {
	const { scope, sample, status, topics, indexed, findings, probe } = summarize(overview, result);
	const first = findings[0];
	const topic = topics[0];
	const line = first?.edge.claim.replace(/\s+/g, ' ').trim() ?? '';
	const excerpt = line.length > SHORT_CLAIM ? line.slice(0, SHORT_CLAIM) + '…' : line;
	const title = probe && !first?.probe ? tNow('miningReport.initial') : tNow('miningReport.hypothesis');
	const highlight = first ? `${title} · ${excerpt}  (${balance(first)})` :
		topic ? `${topic.title} · ${topic.count} / ${indexed}` : tNow('miningReport.noTopics');
	return [scope, sample, status,
		probe?.probe && tNow('miningReport.probe')+' · '+probe.probe.question,
		probe && !first?.probe && tNow('miningReport.inconclusive'), highlight,
		first?.probe && first.edge.difference && tNow('knowledge.difference')+' · '+first.edge.difference,
		first?.edge.application && tNow('mining.application')+' · '+first.edge.application,
		!first && sample && tNow('miningReport.noRelation')].filter(Boolean).join('\n');
}

function evidenceLinks(list: Citation[], label: string): string {
	if (!list.length) return '';
	const links = list.map(c => `<a href="#e${c.id}">[${c.id}]</a>`).join(' ');
	return `<span>${label} ${links}</span>`;
}

function relationship(finding: Finding, index: number): string {
	const { edge, crossGroup, support, against, context } = finding;
	const kind = tNow(`knowledge.graph.${edge.kind}`);
	const direction = edge.from && edge.to ? `${escape(edge.from.action)} → ${escape(edge.to.action)}` : '';
	return `<article id="r${index + 1}">
		<small>${tNow(finding.probe ? 'miningReport.probe' : crossGroup ? 'miningReport.synthesis' : 'miningReport.extract')} · ${kind} · ${balance(finding)}</small>
		<h3>${escape(edge.claim)}</h3>
		${direction ? `<p>${direction}</p>` : ''}
		${edge.difference ? `<p>${tNow('knowledge.difference')} · ${escape(edge.difference)}</p>` : ''}
		${edge.application ? `<p><strong>${tNow('mining.application')}</strong> · ${escape(edge.application)}</p>` : ''}
		<div class="links">${evidenceLinks(support, tNow('knowledge.graph.support'))}
			${evidenceLinks(against, tNow('miningReport.opposing'))}
			${evidenceLinks(context, tNow('miningReport.context'))}</div>
	</article>`;
}

/** 只展示通过校验的原句。相似度单独回放，不能当作支持或反例。 */
function probeReview(batch: ReviewBatch | undefined, lead: Finding | undefined): string {
	if (!batch?.probe) return '';
	const { kind, question, links } = batch.probe;
	const anchor = batch.excerpts[0]!;
	const quotes = (citations: Citation[], label: string) => citations.map(c =>
		`<p><a href="#e${c.id}">${label} · ${tNow(c.path === anchor.path ? 'mining.probe.anchor' : 'mining.probe.candidate')} [${c.id}]</a> <q>${escape(c.fact.quote)}</q></p>`).join('');
	const answer = lead?.probe ? `
		<p class="meta">${tNow('miningReport.hypothesis')} · ${balance(lead)}</p>
		<h3><a href="#r1">${escape(lead.edge.claim)}</a></h3>
		${quotes(lead.support, tNow('knowledge.graph.support'))}
		${quotes(lead.against, tNow('miningReport.opposing'))}
		${lead.edge.difference ? `<p><b>${tNow('knowledge.difference')}</b> · ${escape(lead.edge.difference)}</p>` : ''}
		${lead.edge.application ? `<p><b>${tNow('mining.application')}</b> · ${escape(lead.edge.application)}</p>` : ''}`
		: `<p>${tNow('mining.probe.anchor')} · <q>${escape(anchor.text)}</q></p>
			<p>${tNow('miningReport.inconclusive')}</p>`;
	const pairs = links.map(({from,to,similarity}) => {
		const left = batch.excerpts[from-1], right = batch.excerpts[to-1];
		if (!left || !right || !Number.isFinite(similarity)) return '';
		return `<li>${escape(left.path)} ↔ ${escape(right.path)} · ${tNow('mining.signal.similarity',{value:similarity.toFixed(4)})}</li>`;
	}).join('');
	return `<section class="probe-review">
		<small>${tNow('miningReport.probe')} · ${tNow(`mining.probe.${kind}`)}</small>
		<h2>${escape(question)}</h2>
		${answer}
		${pairs ? `<details><summary>${tNow('miningReport.pairs')}</summary>
			<p class="meta">${tNow('mining.probe.legend')}</p><ul>${pairs}</ul></details>` : ''}
	</section>`;
}

function selectionSignals(result: RoundResult): string {
	// 关键路径:只回放完成核对的原始配对。跨组轮重排过引文，不能据此重新配对。
	const pairs = result.batches.flatMap(({stage, signal, excerpts}) => {
		if (stage !== 'extract' || !signal || excerpts.length !== 2) return [];
		const {summary, rows} = signalText(signal, excerpts, tNow);
		return [`<section><strong>${escape(summary)}</strong><ul>${rows.map(row =>
			`<li><b>${escape(row.label)}</b><br>${escape(row.stats)}<br>${escape(row.time)}</li>`).join('')}</ul></section>`];
	});
	if (!pairs.length) return '';
	return `<details class="ratel-mining-signals"><summary>${tNow('mining.signal.title')}</summary>
		<p class="meta">${tNow('mining.signal.legend')}</p>${pairs.join('')}</details>`;
}

const styles = `
:root{--paper:#faf9f4;--ink:#142f2b;--muted:#506861;--accent:#006450;--line:#ccd6ce;--wash:#e2eee6}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.75 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow-wrap:anywhere}
main{width:min(92%,900px);margin:auto;padding:2rem 0 3rem}
header,footer,.links{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:.4rem 1rem}
header,footer{border-bottom:1px solid var(--ink);padding-bottom:.5rem}
header b,h1,h2{font-family:Georgia,"Songti SC",serif}
header b{font-size:1.45rem}
h1,h2,h3{line-height:1.4;margin:0}
h1{font-size:clamp(1.7rem,4vw,2.4rem);margin-top:1.6rem}
h2{font-size:1.4rem;margin:2rem 0 .45rem;border-bottom:1px solid var(--ink);padding-bottom:.6rem}
h3{font-size:1.13rem;margin-top:.3rem}
p,blockquote{margin:.45rem 0}
small,footer,.meta,.links{font-size:.875rem;color:var(--muted)}
.topic{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr) auto;gap:1rem;align-items:center;padding:.4rem 0;font-variant-numeric:tabular-nums}
meter{width:100%;height:1rem;accent-color:var(--accent)}
meter::-webkit-meter-bar{background:var(--wash);border:0}
meter::-webkit-meter-optimum-value{background:var(--accent)}
a{color:var(--accent);text-underline-offset:.25em}
a:hover,a:focus-visible{text-decoration-thickness:2px}
article{padding:1rem 0;border-bottom:1px solid var(--line);scroll-margin-top:1rem}
article:target{background:#fff0cd;outline:4px solid #fff0cd}
blockquote{white-space:pre-wrap}
.links{justify-content:flex-start}
.probe-review{padding:1.1rem 1.3rem;background:var(--wash);margin-top:1.3rem;border-inline-start:3px solid var(--accent)}
.probe-review h2{margin:.2rem 0 .8rem;border-color:var(--line)}
.probe-review summary{cursor:pointer;color:var(--accent);margin-top:.7rem}
.ratel-mining-signals{margin-top:1rem;font-variant-numeric:tabular-nums}
.ratel-mining-signals summary{cursor:pointer;color:var(--accent);font-weight:600}
.ratel-mining-signals section{border-top:1px solid var(--line);padding:.7rem 0}
.ratel-mining-signals ul{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr));gap:.6rem 1.3rem;margin:.3rem 0;padding:0;list-style:none}
.ratel-mining-signals li{min-width:0;font-size:.875rem;color:var(--muted)}
footer{margin-top:2rem}
@media(max-width:520px){main{width:89%;padding-top:1rem}.topic{grid-template-columns:1fr auto;gap:.1rem 1rem}meter{grid-row:2;grid-column:1/-1}}
@media print{article,.topic{break-inside:avoid}body{background:white}footer{display:none}}
`;

/**
 * 生成自包含的静态报告。主题统计覆盖去重后的可用向量，模型关系仅覆盖本次抽样。
 * @param overview 本地扫描结果，仅读取主题词和覆盖统计
 * @param result 各轮已通过原文检查的摘录与判断
 * @returns 独立 HTML 文档，仅允许页内引用跳转
 */
export function renderMiningReport(overview: Overview, result: RoundResult): string {
	const { scope, sample, status, topics, indexed, findings, questions, citations, probe } = summarize(overview, result);
	const title = tNow('miningReport.title');
	const lead = findings[0];
	const shown = topics.slice(0, MAX_TOPICS);
	const topicNote = shown.length ? tNow('miningReport.topicNote', { shown: shown.length, total: topics.length }) : tNow('miningReport.noTopics');
	return `<!doctype html>
<html lang="${get(langStore) === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${styles}${lead ? mapStyles : ''}</style></head>
<body><main id="top">
<header><b>Ratel</b><small>${sample}</small></header>
<h1>${title}</h1><p>${scope}</p>
${status ? `<p class="meta">${status}</p>` : ''}
${probeReview(probe, lead)}
${lead ? renderReportMap(findings, topics) : ''}
<h2>${tNow('miningReport.topics')}</h2><p class="meta">${topicNote}</p>
${shown.map(({ title, count }) => `<div class="topic"><span>${escape(title)}</span>
	<meter min="0" max="${indexed}" value="${count}"></meter><span>${count} / ${indexed}</span></div>`).join('')}
${selectionSignals(result)}
${sample ? `<h2>${tNow('miningReport.findings')}</h2>
	${lead ? `<p class="meta">${tNow('miningReport.limits')}</p>${findings.map(relationship).join('')}` : `<p>${tNow('miningReport.noRelation')}</p>`}` : ''}
${questions.length ? `<h2>${tNow('knowledge.unknowns')}</h2><ul>${questions.map(q => `<li>${escape(q)}</li>`).join('')}</ul>` : ''}
${citations.length ? `<h2>${tNow('miningReport.evidence')}</h2>
	${citations.map(c => `<article id="e${c.id}"><small>[${c.id}] ${escape(c.path)} · ${tNow('knowledge.line', { line: c.line })} · ${tNow(modeKeys[c.fact.mode])}</small>
	<blockquote>${escape(c.fact.quote)}</blockquote></article>`).join('')}` : ''}
<footer><a href="#top">${tNow('miningReport.top')} ↑</a></footer></main></body></html>`;
}
