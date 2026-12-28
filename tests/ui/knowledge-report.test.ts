/**
 * @file tests/ui/knowledge-report.test.ts
 * @description 核对报告中的统计口径、跨组证据定位和离线边界
 * @module tests/ui/knowledge-report
 */
import { createRequire } from 'node:module';
import { afterEach, expect, it } from 'vitest';
import type { Overview } from '../../src/core/knowledge-session';
import type { RoundResult } from '../../src/core/knowledge-rounds';
import type { Fact } from '../../src/core/knowledge-proposals';
import { langStore } from '../../src/i18n';
import { miningTakeaway, renderMiningReport } from '../../src/ui/knowledge/report';

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
	JSDOM: new (html: string) => { window: Window };
};

afterEach(() => langStore.set('zh'));

const overview: Overview = {
	files: ['甲.md', '乙.md', '丙.md', '未抽样.md'].map(path => ({ path, offsets: [0] })),
	topics: [{ words: ['上线'], paths: ['甲.md', '乙.md'] }, { words: ['指标'], paths: ['丙.md', '乙.md', '甲.md'] }],
	total: 7, skipped: 2, duplicates: 1, limited: false, links: [], reused: 1,
};

function analyze(): RoundResult {
	const excerpts = [
		{ path: '甲.md', text: '发布会议\n核对预案。\n填写清单。', offset: 25, line: 10 },
		{ path: '乙.md', text: '核对材料。', offset: 0, line: 0 },
		{ path: '丙.md', text: '暂未核对。', offset: 4, line: 1 },
	];
	const facts: Fact[] = ['核对预案。', '填写清单。', '核对材料。', '暂未核对。'].map((quote, i) => ({
		source: [1, 1, 2, 3][i]!, quote, action: quote, mode: i === 3 ? '否定' : '记录',
	}));
	const relation = {
		kind: 'analogy' as const, claim: '会前核对', difference: '临时预约除外',
		support: facts.slice(0, 3), against: facts.slice(3),
	};
	return { batches: [
		{ stage: 'extract', excerpts: excerpts.slice(0, 2), analysis: {
			facts: facts.slice(0, 3), relations: [{ ...relation, claim: '第一组', against: [] }], unknowns: ['谁负责？'],
		} },
		{ stage: 'extract', excerpts: excerpts.slice(2), analysis: { facts: [], relations: [], unknowns: [] } },
		{ stage: 'synthesis', excerpts, analysis: { facts, relations: [relation], unknowns: ['谁负责？'] } },
	] };
}

function render(result: RoundResult, scope = overview) {
	return new JSDOM(renderMiningReport(scope, result)).window.document;
}

it('知识报告 - 抽样后重复引用同一文件 - 综合在前、来源分别去重且定位到原句行', () => {
	const result = analyze();
	const doc = render(result);
	const body = doc.body.textContent!;
	expect(body.indexOf('会前核对')).toBeLessThan(body.indexOf('第一组'));
	expect(body).toContain('支持 2 篇');
	expect(body).toContain('相反 1 篇');
	expect(body).toContain('临时预约除外');
	expect(body).toContain('第 12 行');
	expect(body).toContain('第 13 行');
	expect(body).toContain('否定');
	expect(body.match(/谁负责？/gu)).toHaveLength(1);
	expect(doc.querySelectorAll('blockquote')).toHaveLength(4);
	expect(body).not.toContain('未抽样.md');
	const takeaway = miningTakeaway(overview, result);
	expect(takeaway).toContain('会前核对');
	expect(takeaway).toContain('支持 2 篇');
	expect(takeaway).toContain('相反 1 篇');
	expect(takeaway).toContain('对照 3 篇');
	expect(takeaway).not.toContain('甲.md');
});

it('知识报告 - 本地数据与重叠主题 - 分母采用可用去重笔记并标明覆盖缺口', () => {
	const result = { batches: [] };
	const body = render(result).body.textContent!;
	for (const text of ['范围 7 篇', '向量分析 4 篇', '缺少可用索引 2 篇', '相同内容 1 篇', '3 / 4', '2 / 4', '仅本地']) {
		expect(body).toContain(text);
	}
	expect(body.indexOf('指标')).toBeLessThan(body.indexOf('上线'));
	expect(miningTakeaway(overview, result)).toContain('指标');
	expect(body).not.toContain('支持 0 篇');
	expect(render(result, { ...overview, limited: true, topics: [] }).body.textContent).toContain('向量分析 0 篇');
});

it('知识报告 - 已完成的选材线索 - 逐侧回查数值，跨组复用不重复或改变图权重',()=>{
	const result=analyze();
	const before=render(result);
	expect(before.querySelector('.ratel-mining-signals')).toBeNull();
	result.batches[0]!.signal={similarity:0.8517,population:4,overlap:1,sources:[
		{cluster:1,distance:0.1032,coverage:3,peripheral:0.3333,recent:1,previous:2},
		{cluster:2,distance:0.1208,coverage:2,peripheral:null,recent:0,previous:1},
	]};
	const doc=render(result);
	const signals=doc.querySelector('details.ratel-mining-signals')!;
	expect(signals).toBeTruthy();
	expect(signals.textContent).toContain('选材线索');
	expect(signals.textContent?.match(/0.8517/g)).toHaveLength(1);
	expect(signals.textContent).toContain('重叠 1 篇');
	expect(signals.textContent).not.toContain('丙.md');
	const rows=signals.querySelectorAll('li');
	expect(rows).toHaveLength(2);
	for(const hint of ['甲.md','0.1032','3 / 4','0.3333','最近 30 天 1 篇','前 30 天 2 篇']) {
		expect(rows[0]!.textContent).toContain(hint);
	}
	expect(rows[1]!.textContent).toContain('乙.md');
	expect(rows[1]!.textContent).toContain('0.1208');
	expect(rows[1]!.textContent).toContain('不足 3 篇');
	expect(doc.querySelector('.relation-map')!.outerHTML).toBe(before.querySelector('.relation-map')!.outerHTML);
});

it('知识报告 - 英文选材线索 - 转义路径且保留同簇和零偏离',()=>{
	langStore.set('en');
	const result=analyze();
	const source={cluster:1,distance:0.1032,coverage:3,peripheral:0,recent:0,previous:2};
	result.batches[0]!.signal={similarity:0.8517,population:4,overlap:null,sources:[source,source]};
	const path='<img src=x>.md';
	result.batches[0]!.excerpts[0]!.path=path;
	const files=overview.files.map(f=>f.path==='甲.md'?{...f,path}:f);
	const doc=render(result,{...overview,files});
	const text=doc.querySelector('.ratel-mining-signals')?.textContent;
	expect(doc.querySelector('img')).toBeNull();
	expect(text).toContain(path);
	expect(text).toContain('Same cluster');
	expect(text).toContain('0.0000');
	expect(text).not.toMatch(/簇|偏离|mining\.|null|undefined|\{\w+\}/);
});

it('知识报告 - 完成部分提取后预算耗尽 - 已有证据保留且不能声称已完成综合', () => {
	const { batches } = analyze();
	const result: RoundResult = { batches: batches.slice(0, 1), stopped: 'budget' };
	for (const text of [render(result).body.textContent!, miningTakeaway(overview, result)]) {
		expect(text).toContain('预算');
		expect(text).toContain('第一组');
		expect(text).not.toContain('跨组综合');
	}
});

it('知识报告 - 引用位置不成立 - 相关结论不进入报告和对话', () => {
	const result = analyze();
	result.batches[2]!.excerpts[2]!.text = '不同的句子。';
	expect(render(result).body.textContent).not.toContain('会前核对');
	expect(miningTakeaway(overview, result)).not.toContain('会前核对');
});

it('知识报告 - 模型、原文与路径带有标签和伪链接 - 文本保真、页面只能跳转内部锚点', () => {
	const result = analyze();
	const payload = '</title><script>alert(1)</script><img src="https://example.org" onerror="x">&';
	const batch = result.batches[2]!;
	batch.analysis.relations[0]!.claim = payload;
	batch.analysis.unknowns.push(payload);
	batch.analysis.facts[3]!.quote = payload;
	batch.excerpts[2]!.text = payload;
	const path = payload + '.md';
	batch.excerpts[2]!.path = path;
	const files = overview.files.map(file => file.path === '丙.md' ? { ...file, path } : file);
	const doc = render(result, { ...overview, files, topics: [{ words: [payload], paths: ['甲.md', '乙.md'] }] });
	expect(doc.body.textContent).toContain(payload);
	expect(doc.body.textContent).toContain(path);
	expect(doc.querySelector('script,iframe,object,embed,form,[src],[onerror],link,base,svg:not(.map-line),svg :not(path),[onload],[onclick]')).toBeNull();
	for (const svg of Array.from(doc.querySelectorAll('svg'))) {
		expect(svg.children).toHaveLength(1);
		expect(svg.querySelector('path')?.getAttribute('d')).toMatch(/^[MC0-9., -]+$/);
		expect(svg.textContent?.trim()).toBe('');
	}
	expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toContain("default-src 'none'");
	expect(doc.querySelectorAll('a[href]').length).toBeGreaterThan(3);
	for (const link of Array.from(doc.querySelectorAll('a[href]'))) {
		const href = link.getAttribute('href')!;
		expect(href).toMatch(/^#[\w-]+$/);
		expect(doc.getElementById(href.slice(1))).not.toBeNull();
	}
});

it('知识报告 - 综合阶段只回传核实后的原句 - 使用原始行号且不会重复记作新的依据', () => {
	const result = analyze();
	const batch = result.batches[2]!;
	const single = { path: '甲.md', text: '核对预案。', offset: 30, line: 11 };
	batch.excerpts = [single, ...batch.excerpts.slice(1)];
	batch.analysis.facts = batch.analysis.facts.filter(f => f.quote !== '填写清单。');
	batch.analysis.relations[0]!.support = batch.analysis.facts.slice(0, 2);
	const doc = render(result);
	expect(doc.body.textContent).toContain('会前核对');
	expect(doc.body.textContent?.match(/第 12 行/gu)).toHaveLength(1);
	expect(doc.querySelectorAll('blockquote')).toHaveLength(4);
});

it('知识报告 - 英文空结果 - 标明分析不足并避免分母为零', () => {
	langStore.set('en');
	const doc = render({ batches: [], stopped: 'insufficient' }, { ...overview, files: [], total: 0, skipped: 0, duplicates: 0, topics: [] });
	expect(doc.documentElement.lang).toBe('en');
	expect(doc.body.textContent).toContain('Insufficient');
	expect(doc.body.textContent).not.toMatch(/NaN|Infinity|\{\w+\}|miningReport\./);
});

it('报告 - 第二组选材已发出但响应无效 - 送检篇数与完成组数分开',()=>{
	const partial:RoundResult={batches:analyze().batches.slice(0,1),sentNotes:4,stopped:'invalid'};
	for (const text of [miningTakeaway(overview,partial),render(partial).body.textContent!]) {
		expect(text).toContain('已送检 4 篇');
		expect(text).toContain('完成 1 组');
	}
});
it('报告 - 有出处的行动建议 - 单独列出并转义',()=>{
	const result=analyze();
	result.batches[2]!.analysis.relations[0]!.application='排期前检查 <img src=x>。';
	const doc=render(result);
	expect(doc.body.textContent).toContain('排期前检查 <img src=x>。');
	expect(doc.querySelector('img')).toBeNull();
});

it('大库抽样 - 另列未抽中的来源 - 不合并到缺索引或副本',()=>{
	const scope={...overview,total:10007,sampledOut:10000};
	expect(render({batches:[]},scope).body.textContent).toContain('受本地容量限制未抽取 10000 篇');
	expect(miningTakeaway(scope,{batches:[]})).toContain('受本地容量限制未抽取 10000 篇');
});

it('关系图 - 每个判断独立选择来源 - 可切换、核对原句与反例，不增加模型请求',()=>{
	const doc=render(analyze());
	const maps=doc.querySelectorAll('.relation-map');
	expect(maps).toHaveLength(2);
	expect(doc.querySelectorAll('.map-choice:checked')).toHaveLength(1);
	const map=maps[0]!;
	expect(map.querySelectorAll('.map-node:checked')).toHaveLength(1);
	expect(map.querySelector('.against .node-proof')?.textContent).toContain('暂未核对。');
	expect(map.querySelector('.against svg path')).not.toBeNull();
	expect(maps[1]!.querySelector('.against')).toBeNull();
	const other=map.querySelector<HTMLLabelElement>('.against label')!;
	other.click();
	expect(map.querySelector('.against .map-node:checked')).not.toBeNull();
	const ids=Array.from(doc.querySelectorAll('[id]'),e=>e.id);
	expect(new Set(ids).size).toBe(ids.length);
	for (const a of Array.from(map.querySelectorAll('.node-proof a'))) {
		const ref=doc.querySelector(a.getAttribute('href')!);
		expect(a.closest('.node-proof')!.textContent).toContain(ref?.querySelector('blockquote')?.textContent);
	}
	expect(render({batches:[]}).querySelector('.relation-map')).toBeNull();
});

it('关系图 - 英文报告 - 主题覆盖和证据票数独立，歧义来源不暴露目录',()=>{
	langStore.set('en');
	const doc=render(analyze(),{...overview,topics:[{words:['共用'],paths:['甲.md','乙.md','未抽样.md']}]});
	const map=doc.querySelector('.relation-map')!;
	expect(map.querySelectorAll('.branch')).toHaveLength(2);
	expect(map.querySelector('.support .node-disc')?.textContent).toContain('3');
	expect(map.querySelector('.support label')?.textContent).toContain('2');
	expect(map.querySelector('.against .node-disc')?.textContent).not.toContain('3');
	expect(map.querySelector('.support .node-proof')?.querySelectorAll('a')).toHaveLength(3);
	expect(map.textContent).not.toMatch(/miningReport\.|mapGraph\.|支持|反例|查看原文/);
});

it('关系图 - 同一句中的两个动作立场相反 - 保留各自的事实、来源和票数',()=>{
	const result=analyze();
	const batch=result.batches[2]!;
	const quote='上线前核验，上线后取消。';
	const a:Fact={source:1,action:'核验',quote,mode:'记录'};
	const b:Fact={source:2,action:'核验',quote:'排期前核验。',mode:'记录'};
	const c:Fact={...a,action:'取消'};
	batch.excerpts[0]!.text=quote;
	batch.excerpts[1]!.text=b.quote;
	batch.analysis.facts=[a,b,c];
	batch.analysis.relations[0]!.support=[a,b];
	batch.analysis.relations[0]!.against=[c];
	const graph=render(result).querySelector('.relation-map')!;
	expect(graph.querySelector('.against .node-proof')?.textContent).toContain(quote);
	expect(graph.querySelector('.against mark')?.textContent).toBe('取消');
	expect(graph.querySelector('.support mark')?.textContent).toBe('核验');
});

function probed():RoundResult {
	const result=analyze();
	const first=result.batches[0]!;
	const anchor={...first.excerpts[0]!,line:11,offset:30,text:'核对预案。'};
	const added={path:'未抽样.md',line:1,offset:5,text:'核对回滚方案。\n紧急修复免核验。'};
	const facts:Fact[]=[first.analysis.facts[0]!,
		{source:2,action:'核对',mode:'记录',quote:'核对回滚方案。'},
		{source:2,action:'免核验',mode:'否定',quote:'紧急修复免核验。'},
	];
	result.batches.push({
		stage:'probe',probe:{kind:'boundary',question:'紧急修复也要核验吗？<script>',links:[{from:1,to:2,similarity:0.8213}]},
		excerpts:[anchor,added],analysis:{facts,unknowns:['谁负责？'],relations:[{
			claim:'审批条件取决于修复类型',kind:'analogy',support:facts.slice(0,2),against:facts.slice(2),
			difference:'紧急情况除外',application:'先判断紧急程度',
		}]},
	});
	return result;
}

it('知识报告 - 补查了新证据 - 追问、原句和适用边界在前，首轮材料保留且复用不重复计票',()=>{
	const result=probed();
	const doc=render(result);
	const text=doc.body.textContent!;
	for(const hint of ['紧急修复也要核验吗？<script>','追查','新增 1 篇','审批条件取决于修复类型','先判断紧急程度','对照 4 篇']) {
		expect(text).toContain(hint);
		expect(miningTakeaway(overview,result)).toContain(hint);
	}
	const head=doc.querySelector('.probe-review')!;
	for(const hint of ['紧急情况除外','紧急修复免核验。','核对预案。','核对回滚方案。','0.8213','支持 2 篇','相反 1 篇','首轮原句','新增片段']) {
		expect(head.textContent).toContain(hint);
	}
	expect(doc.querySelector('script')).toBeNull();
	expect(text.indexOf('审批条件取决于修复类型')).toBeLessThan(text.indexOf('会前核对'));
	expect(doc.querySelector('.relation-map')?.textContent).toContain('追查');
	expect(doc.querySelectorAll('article[id^=e] blockquote')).toHaveLength(6);
	expect(text.match(/谁负责？/gu)).toHaveLength(1);
	for (const link of Array.from(doc.querySelectorAll('a'))) {
		const href=link.getAttribute('href')!;
		expect(href.startsWith('#')).toBe(true);
		expect(doc.querySelectorAll(href)).toHaveLength(1);
	}
});

it('知识报告 - 追查未建立关系 - 保留首轮并明确新证据不足，未授权相似分不展示',()=>{
	const result=probed();
	const last=result.batches.at(-1)!;
	last.analysis.relations=[];
	last.probe={...last.probe!,links:[]};
	for (const text of [render(result).body.textContent!, miningTakeaway(overview,result)]) {
		expect(text).toContain('追查未形成新的跨笔记判断');
		expect(text).toContain('会前核对');
		expect(text).not.toContain('0.8213');
	}
	expect(render(result).querySelector('.probe-review')?.textContent).toContain('核对预案。');
	langStore.set('en');
	expect(render(result).body.textContent).not.toMatch(/追查|新增|mining\.|undefined|\{\w+\}/);
});

it('知识报告 - 追查来源在范围外 - 不回放其路径或相似度，也不再报告该判断',()=>{
	const result=probed();
	const scope={...overview,files:overview.files.slice(0,3)};
	const text=render(result,scope).body.textContent!;
	for (const value of ['未抽样.md','0.8213','审批条件取决于修复类型','紧急修复免核验。']) expect(text).not.toContain(value);
	expect(text).toContain('会前核对');
});

it('知识报告 - 未追加、额度不足或回应失败 - 未解问题保留首轮优先级最高的有效追问',()=>{
	const result=analyze();
	const first=result.batches[0]!, cross=result.batches[2]!;
	first.excerpts[0]!.start=25;
	first.analysis.probe={fact:first.analysis.facts[0]!,kind:'boundary',question:'较早的组内问题'};
	cross.analysis.probe={fact:cross.analysis.facts[0]!,kind:'transfer',question:'有无其他做法？<script>'};
	for(const stopped of [undefined,'insufficient','budget','invalid'] as const) {
		const doc=render({...result,stopped});
		expect(doc.querySelector('script')).toBeNull();
		expect(doc.querySelector('ul')?.textContent).toContain('有无其他做法？<script>');
		expect(doc.body.textContent).not.toContain('较早的组内问题');
	}
	cross.analysis.probe.fact={...cross.analysis.facts[0]!};
	expect(render(result).body.textContent).toContain('较早的组内问题');
	expect(render(result).body.textContent).not.toContain('有无其他做法？');
});

it('知识报告 - 已经追查的同一问题 - 在追查结果中出现一次，不重复列入未解问题',()=>{
	const result=probed();
	const first=result.batches[0]!;
	first.excerpts[0]!.start=25;
	const question=result.batches.at(-1)!.probe!.question;
	first.analysis.probe={fact:first.analysis.facts[0]!,kind:'boundary',question};
	first.analysis.unknowns.push(question);
	const doc=render(result);
	expect(doc.body.textContent?.split(question)).toHaveLength(2);
	expect(doc.querySelector('.probe-review')?.textContent).toContain(question);
});
