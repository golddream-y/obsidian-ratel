/**
 * @file src/ui/knowledge/atlas-features.ts
 * @description 将关键词命中、原文涉及的领域和两期修改分布分开呈现
 * @module ui/knowledge/atlas-features
 * @depends ui/knowledge/atlas-view, i18n
 */
import { tNow } from '../../i18n';
import { escape } from './report-text';
import { share, type AtlasView } from './atlas-view';

/** 时间窗按实际毫秒边界打印，整日可省略午夜。 */
export function utc(time: number) {
	return new Date(time).toISOString().replace('T', ' ').replace(/ 00:00:00\.000Z$|Z$/u, '');
}

function keywords({ terms, refs }: AtlasView) {
	const rows = terms.map(t => {
		const names = t.confirmed.map(d => `<a href="#${d.key}"><i class="dot" style="--hue:${d.color}"></i> ${escape(d.name)}</a>`);
		return `<div class="mr" id="${t.key}"><b>${escape(t.word)}</b><span>${t.coverage}</span><div class="term-list">${names.length || tNow('atlas.pending')} ${names.join(' ')}${refs(t.support)}</div></div>`;
	});
	return `<section class="feature"><h3>${tNow('atlas.terms')}</h3>
	${rows.length ? `<div class="matrix"><div class="mr mh"><span>${tNow('atlas.term')}</span><span>${tNow('atlas.matches')}</span>
	<span>${tNow('atlas.confirmed')}</span></div>${rows.join('')}</div><p class="explain">${tNow('atlas.termHelp')}</p>` :
	`<p>${tNow('atlas.noTerms')}</p>`}</section>`;
}

/** 聊天与趋势表使用相同的修改占比，避免按绝对篇数比较不同分母。 */
export function changes(view: AtlasView) {
	const { previous, recent, start, end } = view.report.census.windows;
	const { scope } = view.report;
	const filtered = (scope?.since ?? start) > start || (scope?.until ?? end) < end;
	const comparable = !filtered && previous > 0 && recent > 0;
	// 与显示比例使用相同精度，变化值按两期各自分母求百分点差。
	const values = view.domains.map(d => ({
		d, delta: comparable ? (Math.round(1000 * d.recent / recent) - Math.round(1000 * d.previous / previous)) / 10 : 0,
	}));
	const peak = [...values].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
	const summary = filtered ? '' : !comparable ? tNow('atlas.insufficient') : peak?.delta ?
		peak.d.name + ' ' + tNow('atlas.delta', { before: share(peak.d.previous, previous), after: share(peak.d.recent, recent) }) :
		tNow('atlas.steady');
	return { summary, comparable, values, peak, warning: filtered ? tNow('atlas.filtered') : '' };
}

function trends(view: AtlasView) {
	const { start, split, end, previous, recent } = view.report.census.windows;
	const { summary, comparable, values, warning, peak } = changes(view);
	const domain = peak?.delta && !peak.d.unclassified && !warning ? peak.d : undefined;
	const related = domain && view.links.find(link => link.left === domain || link.right === domain);
	const context = domain ? '<p class="trend-context">' + escape(domain.name) + ' · ' +
		(related ? tNow('atlas.relatedCase') + ' <a href="#case' + related.n + '">' + escape(related.phenomenon) + ' ↘</a>'
			: tNow('atlas.gap')) + '</p>' : '';
	const cell = (n: number, base: number) => `<span>${n} · ${escape(share(n, base))}<i style="width:${base ? 100 * n / base : 0}%"></i></span>`;
	const rows = values.map(({ d, delta }) => {
		const sign = delta < 0 ? '−' : delta > 0 ? '+' : '';
		return `<a class="time-row" href="#${d.key}" style="--hue:${d.color}"><b>${escape(d.name)}</b>
		${cell(d.previous, previous)}${cell(d.recent, recent)}<em>${comparable ? sign + Math.abs(delta) : '—'}</em></a>`;
	});
	return `<section class="feature"><h3>${tNow('atlas.trends')}</h3><p>${escape(summary)} ${warning}</p>
	<div class="timeline"><div class="months"><span>${tNow('atlas.primary')}</span>
	<span>${tNow('atlas.previous')} · ${previous}</span><span>${tNow('atlas.recent')} · ${recent}</span><span>${tNow('atlas.change')}</span></div>
	${rows.join('')}
	<p class="explain">${tNow('atlas.period')}<br>${tNow('atlas.previous')} · ${utc(start)} → ${utc(split)}<br>${tNow('atlas.recent')} · ${utc(split)} → ${utc(end)}</p>
	</div>${context}<p class="explain">${tNow('atlas.trendHelp')}</p></section>`;
}

/** 关键词与趋势的分母不同，分别附上本地可复查的统计口径。 */
export function features(view: AtlasView) {
	return `<div class="twocol">${keywords(view)}${trends(view)}</div>`;
}
