// @vitest-environment jsdom
/**
 * @file tests/ui/atlas-report.test.ts
 * @description 验证全库报告的统计口径、证据回查、离线交互及摘要边界
 * @module tests/ui/atlas-report
 * @depends ui/knowledge/atlas-report, jsdom
 */
import { afterEach, expect, it } from 'vitest';
import type { AtlasReport } from '../../src/core/knowledge-atlas';
import { langStore } from '../../src/i18n';
import { atlasSummary, renderAtlas } from '../../src/ui/knowledge/atlas-report';

afterEach(() => langStore.set('zh'));

function fixture(): AtlasReport {
	const split = Date.UTC(2026, 10, 1), span = 30 * 86400000;
	return {
		census: {
			total: 135, indexed: 120, missing: 7, duplicates: 5, incomplete: 3, unclassified: 10,
			clusters: [], links: [{ a: 5, b: 8, similarity: .99, overlap: 13, jaccard: .4 }],
			windows: { start: split - span, split, end: split + span, previous: 20, recent: 40 },
		},
		domains: [
			{ id: 5, name: '设计', words: ['验收'], clusters: [5], primary: 60, coverage: 84, previous: 12, recent: 12 },
			{ id: 9, name: '交付', words: ['复现'], clusters: [9], primary: 30, coverage: 60, previous: 4, recent: 18 },
			{ id: 2, name: '运营', words: ['开业'], clusters: [2], primary: 15, coverage: 30, previous: 2, recent: 6 },
			{ id: 8, name: '自然', words: ['物候'], clusters: [8], primary: 5, coverage: 15, previous: 1, recent: 3 },
		],
		concepts: [{ word: '验收', coverage: 71, domains: [5, 9], support: ['a', 'b'] }],
		findings: [
			{ kind: 'reuse', from: 5, to: 9, phenomenon: '两次试验都复现了故障', explanation: '保留了触发条件',
				attribution: 'hypothesis', alternative: '样本恰好相似', boundary: '只观察了两个项目', next: '对照其他样本',
				support: ['a', 'b'], against: ['c'], events: 2 },
			{ kind: 'analogy', from: 9, to: 2, phenomenon: '先查清单', explanation: '材料不足',
				attribution: 'recorded', alternative: '另有规定', boundary: '审批可能延期', next: '核对审批时间',
				support: ['b', 'd'], against: [], events: 1 },
		],
		evidence: ['验收条件一', '验收复现二', '现场未复现', '开业清单', '未引用的私密片段'].map((quote, i) => ({
			id: 'abcde'[i]!, cluster: [5, 9, 2, 2, 9][i]!, group: 'g'+i, path: '原文'+i+'.md',
			line: 7, offset: 35, text: '其他行\n'+quote, quote,
		})),
		usage: { requests: 3, input: 700, output: 208, unknown: 1, tools: 4 },
	};
}

function render(report: AtlasReport) {
	return new DOMParser().parseFromString(renderAtlas(report), 'text/html');
}

it('模型正文 - 原文决定文章结构和开篇 - 正文先于图谱，聊天只保留开篇短摘要',()=>{
	const report=fixture();
	report.article='# 反复出现的断网现场\n\n一次验收，留下了**练习的种子**。\n\n## 哪些情况还要另查\n\n- 交付\n- 培训';
	const doc=render(report);
	const main=doc.querySelector('main')!;
	expect(main.querySelector('h1')?.textContent).toBe('反复出现的断网现场');
	expect(main.querySelector('strong')?.textContent).toBe('练习的种子');
	expect(main.querySelectorAll('li')).toHaveLength(2);
	expect(main.textContent!.indexOf('哪些情况还要另查')).toBeLessThan(main.textContent!.indexOf('领域图谱'));
	expect(main.querySelectorAll('h1')).toHaveLength(1);
	expect(main.querySelector('.prose')?.closest('details')).toBeNull();
	for (const selector of ['#map', '.timeline', '#case1', '#q1']) {
		expect(main.querySelector(selector)?.closest('details')?.open).toBe(false);
	}
	expect(atlasSummary(report)).toContain('一次验收，留下了练习的种子。');
	expect(atlasSummary(report)).not.toMatch(/##|\*\*|两次试验|范围 135 篇|接下来|\.md/);
	report.article='从这次故障谈起。'+'余下内容'.repeat(100);
	expect(render(report).querySelector('main p')?.textContent).toContain('从这次故障谈起');
	expect(render(report).querySelector('main h1')).toBeNull();
	expect(atlasSummary(report).length).toBeLessThanOrEqual(200);
	report.article='- **现场验收**启发了一道练习题。\n- 实际效果仍需核实。';
	expect(atlasSummary(report)).toBe('现场验收启发了一道练习题。');
});

it('正文原句 - 不画关系时独立引文仍可查 - 只有本地核验的跳转，模型提供的 HTML 和链接不可执行',()=>{
	const report=fixture();
	report.concepts=report.findings=[];
	report.evidence[0]!.id='e1';
	report.articleCitations=['e1'];
	report.article='原文留下了线索。[e1][e99]\n\n![图](https://example.org) [链接](javascript:alert(1))\n\n' +
		'<script>alert(1)</script><input onload="1"><svg onload="1"></svg>\n\n<code><img src="x"></code>';
	const doc=render(report);
	expect(doc.querySelectorAll('.quote')).toHaveLength(1);
	expect(doc.querySelector('#q1')?.textContent).toContain('验收条件一');
	expect(doc.querySelector('main .prose a[href="#q1"]')).not.toBeNull();
	expect(doc.querySelectorAll('main .prose a')).toHaveLength(1);
	expect(doc.querySelector('script,iframe,object,img,input,embed,form,[src],[onerror],link,base,[onload],[onclick]')).toBeNull();
	expect(doc.querySelector('main .prose')?.textContent).toContain('<script>');
	expect(atlasSummary(report)).not.toMatch(/\[e|alert\(|\.md|验收条件一/);
});

it('综合降级 - 本地统计和综合失败 - 优先说明原因和正文缺口，无伪造文章',()=>{
	const report=fixture();
	report.findings=report.evidence=[];
	for (const [stopped,reason] of [['local','本地统计'],['failed','分析中断']] as const) {
		report.stopped=stopped;
		expect(atlasSummary(report)).toContain(reason);
		expect(render(report).querySelector('main .prose')).toBeNull();
		expect(render(report).querySelector('main')?.textContent).toContain(reason);
	}
	expect(atlasSummary(report)).toContain('正文');
});

it('综合降级 - 已核对部分依据但没写成稿 - 摘要只交代缺口和覆盖，保留可展开的图谱和回查',()=>{
	const report=fixture();
	report.stopped='failed';
	const doc=render(report);
	expect(doc.title).toContain('统计');
	expect(doc.querySelector('.prose')).toBeNull();
	for(const text of [atlasSummary(report),doc.querySelector('.intro')!.textContent!]){
		expect(text).toContain('分析中断');
		expect(text).toContain('本次未生成报告正文');
		expect(text).toContain('统计 120 篇');
		expect(text).toContain('精读 5 篇');
		expect(text).not.toMatch(/%|连接另外|设计|交付|复现了故障|归因假设|对照其他样本/u);
	}
	expect(doc.querySelector('#map')?.closest('details')?.open).toBe(false);
	expect(doc.querySelector('#case1 a[href="#q1"]')).not.toBeNull();
	expect(doc.querySelector('#q1 blockquote')?.textContent).toContain('验收条件一');
});

it('统计范围 - 未指定目录和时间 - 空筛选对象保留全库标题', () => {
	const report = fixture();
	report.article = '核对现场记录。';
	report.scope = {};
	expect(render(report).title).toContain('知识库全景报告');
	expect(atlasSummary(report)).not.toContain('专题');
	report.scope = { folder: '项目' };
	expect(render(report).title).toContain('专题');
	expect(atlasSummary(report)).toContain('专题');
});

it('全库图谱 - 主归属和跨主题篇数不同 - 包含未归类、未精读领域和准确覆盖缺口', () => {
	const report = fixture();
	const doc = render(report);
	const rows = Array.from(doc.querySelectorAll('.rows .row'), el => el.textContent);
	expect(rows).toHaveLength(5);
	expect(rows[0]).toMatch(/设计.*60.*50%/u);
	expect(rows[4]).toMatch(/未归类.*10.*8.3%/u);
	expect(doc.querySelector('.detail')?.textContent).toContain('84');
	expect(doc.querySelector('.panel')?.textContent).toContain('未精读');
	for (const phrase of ['设计', '交付', '两次试验都复现了故障']) expect(doc.body.textContent).toContain(phrase);
	for (const text of [atlasSummary(report), doc.body.textContent!]) {
		for (const phrase of ['范围 135 篇', '统计 120 篇',
			'缺少索引 7 篇', '重复 5 篇', '未完成扫描 3 篇', '精读 5 篇']) expect(text).toContain(phrase);
	}
	expect(atlasSummary(report)).not.toMatch(/\.md|触发条件|验收条件一|<a |未引用/u);
	expect(doc.body.textContent).not.toContain('未引用的私密片段');
});

it('全库图谱 - 关系类型和权重不同 - 面积按主归属，线宽只随独立事件数，结构候选无线', () => {
	const doc = render(fixture());
	const graph = doc.querySelector('.atlas.wide')!;
	const radii = Array.from(graph.querySelectorAll('.sun'), node => Number(node.getAttribute('r'))).sort((a, b) => b-a);
	expect(radii).toHaveLength(5);
	expect((radii[0]!/radii[1]!) ** 2).toBeCloseTo(2, 2);
	const edges = graph.querySelectorAll('.thread');
	expect(edges).toHaveLength(2);
	expect(edges[0]!.getAttribute('marker-end')).toMatch(/^url\(#/u);
	expect(edges[1]!.hasAttribute('marker-end')).toBe(false);
	expect(Number(edges[0]!.getAttribute('stroke-width'))).toBeGreaterThan(Number(edges[1]!.getAttribute('stroke-width')));
	expect(doc.querySelector('.brief')?.textContent).toMatch(/交付.*2 个领域/u);
});

it('修改趋势 - 两期分母不同 - 展示各期占比、百分点变化与时间边界', () => {
	const doc = render(fixture());
	const text = doc.querySelector('.timeline')?.textContent!;
	for (const s of ['2026-10-02', '2026-11-01', '2026-12-01', '20', '40', '60%', '30%', '−30', '+25', '未归类']) {
		expect(text).toContain(s);
	}
	expect(doc.body.textContent).toMatch(/最后修改时间.*整理/u);
	expect(doc.querySelector('.matrix')?.textContent).toMatch(/验收.*71.*2/su);
});

it('证据回查 - 判断共用引文 - 原句只展示一次，归因、反例与限定条件分列并可往返', () => {
	const doc = render(fixture());
	const cases = doc.querySelectorAll('.insight');
	expect(cases).toHaveLength(2);
	for (const text of ['现象', '归因假设', '保留了触发条件', '其他可能解释', '样本恰好相似', '适用范围', '只观察了两个项目',
		'对照其他样本', '反例', '独立事件 2']) {
		expect(cases[0]!.textContent).toContain(text);
	}
	expect(cases[1]?.textContent).toContain('记录者的解释');
	expect(doc.querySelectorAll('blockquote')).toHaveLength(4);
	const shared = doc.querySelectorAll('.quote')[1]!;
	expect(shared.textContent).toContain('第 9 行');
	expect(shared.querySelectorAll('a[href^="#case"]')).toHaveLength(2);
});

it.each(['zh','en'] as const)('报告用量 - %s 未计价时仅显示用量和预留，主动计价沿用用户币种',lang=>{
	langStore.set(lang);
	const report=fixture();
	const text=()=>render(report).querySelector('.method details')!.textContent!;
	expect(text()).toMatch(/700.*208.*(用量未返回|unknown usage)/iu);
	expect(text()).not.toMatch(/费用|美元|USD|cost/iu);
	report.usage.used='0.001234';
	expect(text()).toContain('0.001234');
	expect(text()).toMatch(/币种|currency/iu);
	expect(text()).not.toMatch(/美元|USD/iu);
	report.usage.requests=0;
	report.usage.used='0';
	expect(text()).not.toMatch(/费用|cost/iu);
});

it('离线报告 - 片段与模型文字包含标签、伪链接和特殊标识 - 转义文本并只允许有效页内跳转', () => {
	const report = fixture();
	const attack = '</style><script>alert(1)</script><img src="https://example.org" onerror="1">&';
	report.domains[0]!.name = attack;
	report.domains[0]!.words = [attack];
	report.concepts![0]!.word = attack;
	report.findings[0]!.phenomenon = attack;
	report.findings[0]!.next = attack;
	report.evidence[0]!.text = report.evidence[0]!.quote = report.evidence[0]!.path = attack;
	report.evidence[2]!.id = attack;
	report.findings[0]!.against = [attack];
	report.scope = { folder: attack };
	const doc = render(report);
	expect(doc.querySelector('blockquote')?.textContent).toBe(attack);
	expect(doc.querySelector('script,iframe,object,img,embed,form,[src],[onerror],link,base,[onload],[onclick]')).toBeNull();
	expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toContain("default-src 'none'");
	const ids = Array.from(doc.querySelectorAll('[id]'), el => el.id);
	expect(new Set(ids).size).toBe(ids.length);
	for (const el of Array.from(doc.querySelectorAll('[href]'))) {
		const href = el.getAttribute('href')!;
		expect(href).toMatch(/^#[\w-]+$/u);
		expect(doc.getElementById(href.slice(1))).not.toBeNull();
	}
});

it('大库 - 64 个领域和大量统计候选 - 所有领域可选，点数有上限，精读为空不画线', () => {
	const report = fixture();
	report.domains = Array.from({ length: 64 }, (_, i) => ({
		...report.domains[0]!, id: i, name: '领域'+i, primary: 400, coverage: 400, previous: 0, recent: 0,
	}));
	report.census.indexed = report.census.total = 25600;
	report.census.unclassified = 0;
	report.findings = report.concepts = report.evidence = [];
	const doc = render(report);
	expect(doc.querySelectorAll('.rows .row')).toHaveLength(64);
	expect(doc.querySelectorAll('.atlas.wide .planet')).toHaveLength(64);
	expect(doc.querySelectorAll('.atlas.wide .note').length).toBeLessThanOrEqual(1500);
	expect(doc.querySelector('.thread')).toBeNull();
	expect(doc.querySelector('.timeline')?.textContent).toContain('领域63');
});

it('英文报告 - 一期无笔记且没有因果依据 - 不计算虚假变化，保留归因未知与停止原因', () => {
	langStore.set('en');
	const report = fixture();
	report.census.windows.previous = 0;
	report.domains.forEach(d => d.previous = 0);
	report.stopped = 'budget';
	report.findings[0]!.attribution = 'unknown';
	const doc = render(report);
	expect(doc.documentElement.lang).toBe('en');
	expect(doc.querySelector('.timeline')?.textContent).not.toContain('+');
	expect(doc.querySelector('.insight')?.textContent).toMatch(/unknown/iu);
	expect(doc.body.textContent).not.toMatch(/触发条件|归因|精读|趋势|NaN|Infinity|undefined|atlas\.\w+|\{\w+\}/u);
	expect(atlasSummary(report)).toMatch(/budget/iu);
});

it('离线导出 - 模型看过多段但仅引用其中一句 - 不嵌入候选调试字段或其他笔记内容', () => {
	const report = fixture();
	report.evidence[0]!.group = '源组原始标识';
	report.evidence[4]!.path = '未引用的私密路径.md';
	report.census.terms = [{ word: '调查', paths: ['候选全路径.md'] }];
	report.evidence[0]!.text = '第一行未授权写入报告\n验收条件一';
	for (const s of [renderAtlas(report), atlasSummary(report)]) {
		expect(s).not.toMatch(/未引用的私密路径|未引用的私密片段|源组原始标识|候选全路径|第一行未授权写入报告/u);
	}
});

it('修改趋势 - 仅有数据和图谱判断 - 附录保留两期修改占比、现象和归因状态，摘要不填充', () => {
	const report=fixture();
	const doc=render(report);
	expect(doc.querySelector('.twocol')?.textContent).toMatch(/修改.*60%.*30%/su);
	expect(doc.querySelector('.insight')?.textContent).toContain('两次试验都复现了故障');
	expect(doc.querySelector('.insight')?.textContent).toContain('归因假设');
	expect(atlasSummary(report)).not.toMatch(/%|复现了故障|归因假设/u);
});

it('证据强度 - 无法验证事件独立性 - 明确未知，不能称为没有发生', () => {
	const report = fixture();
	report.findings[0]!.events = 0;
	expect(render(report).querySelector('.insight')?.textContent).toContain('独立事件数未知');
});

it('趋势边界 - 两期各 200 篇且只有少数案例 - 增加 12 个百分点，明确局部案例的解释限制', () => {
	const report = fixture();
	report.census.windows.previous = report.census.windows.recent = 200;
	report.census.indexed = 1200;
	report.census.unclassified = 70;
	report.domains = [[360, 68, 48], [300, 56, 54], [180, 22, 46], [150, 26, 24], [140, 18, 21]].map(
		([primary, previous, recent], i) => ({
			...report.domains[i % 4]!, name: i === 2 ? '带教' : '领域' + i, id: i === 4 ? 11 : report.domains[i]!.id,
			primary: primary!, previous: previous!, recent: recent!, coverage: primary!,
		}),
	);
	const doc = render(report);
	expect(doc.querySelectorAll('.months span')[1]?.textContent).toContain('200');
	expect(doc.querySelectorAll('.months span')[2]?.textContent).toContain('200');
	expect(doc.querySelectorAll('.time-row')[2]?.textContent).toMatch(/带教\s*22 · 11%46 · 23%\+12/u);
	expect(doc.body.textContent).toContain('局部案例');
	expect(doc.querySelector('.trend-context')?.textContent).toContain('带教');
	expect(atlasSummary(report)).not.toContain('带教');
	report.scope = { since: report.census.windows.start + 300 };
	expect(render(report).querySelector('.time-row em')?.textContent).toBe('—');
	expect(render(report).querySelector('.trend-context')).toBeNull();
	for (const text of [render(report).body.textContent!, atlasSummary(report)]) expect(text).toContain('时间筛选');
});

it('多个判断 - 同一对领域有不同关系 - 邻域去重，图中仅画一条并保留其余入口', () => {
	const report = fixture();
	report.findings.push({ ...report.findings[0]!, kind: 'revision', phenomenon: '先修订过用例' });
	const doc = render(report);
	expect(doc.querySelectorAll('.atlas.wide .thread')).toHaveLength(2);
	expect(doc.querySelectorAll('.insight')).toHaveLength(3);
	expect(doc.querySelector('.key a[href="#relations"]')?.textContent).toContain('共 3 条');
	expect(doc.querySelector('.atlas.wide .planet')?.getAttribute('aria-label')).toContain('2 个领域');
});

it('修改分布变化与局部解释分开，只回链到涉及该领域的关系',()=>{
	const report=fixture();
	const trend=render(report).querySelector('.trend-context')!;
	expect(trend?.textContent).toContain('设计');
	expect(trend?.textContent).toContain('两次试验都复现了故障');
	expect(trend?.querySelector('a')?.getAttribute('href')).toBe('#case1');
	report.findings.shift();
	const missing=render(report).querySelector('.trend-context')!;
	expect(missing?.textContent).toContain('缺少');
	expect(missing?.querySelector('a')).toBeNull();
	report.census.windows.previous=0;
	expect(render(report).querySelector('.trend-context')).toBeNull();
});
