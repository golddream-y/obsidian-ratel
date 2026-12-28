/**
 * @file tests/ui/knowledge-report-map.test.ts
 * @description 检查知识关系图的证据归属、覆盖和篇数口径
 * @module tests/ui/knowledge-report-map
 */
import { expect, it } from 'vitest';
import { reportNodes, type Citation, type Finding } from '../../src/ui/knowledge/report-map';

function cite(id: number, path: string, quote = '核对清单。'): Citation {
	return { id, path, line: id, fact: { source: id, quote, action: '核对', mode: '记录' } };
}
function finding(support: Citation[], against: Citation[] = [], context: Citation[] = []): Finding {
	const edge = { kind: 'analogy' as const, claim: '核对', difference: '',
		support: support.map(c => c.fact), against: against.map(c => c.fact) };
	return { edge, crossGroup: true, support, against, context };
}
const topic = (title: string, ...paths: string[]) => ({ title, paths: new Set(paths) });

it('图谱权重 - 引用重复且有相反证据 - 分侧去重并独立计算覆盖和篇数', () => {
	const a = cite(1, '甲.md'), b = cite(2, '甲.md'), c = cite(3, '乙.md'), d = cite(4, '丙.md');
	const nodes = reportNodes(finding([a, a, b, c], [d, a], [cite(5, '丁.md')]), [
		topic('上线', '甲.md', '乙.md', '丙.md', '丁.md'),
	]);
	expect(nodes).toEqual([
		{ label: '上线', side: 'support', count: 2, coverage: 4, citations: [a, b, c] },
		{ label: '上线', side: 'against', count: 1, coverage: 4, citations: [d] },
	]);
});

it('图谱归属 - 一篇笔记属于多个主题 - 只采用原句中明确命中的主题', () => {
	const a = cite(1, '甲.md', '核对预案是否支持回滚。');
	const b = cite(2, '甲.md');
	const candidates = [topic('会议', a.path), topic('上线 · 回滚', a.path, '乙.md')];
	expect(reportNodes(finding([a, b]), candidates)).toEqual([
		{ label: '上线 · 回滚', side: 'support', count: 1, coverage: 2, citations: [a, b] },
	]);
});

it('图谱归属 - 命中多个主题或无主题 - 仅显示文件名并分开同名来源', () => {
	const a = cite(1, '甲/核验.md', '上线前核对回滚清单。'), b = cite(2, '乙/核验.md');
	const nodes = reportNodes(finding([a, b]), [topic('上线', a.path), topic('回滚', a.path)]);
	expect(nodes.map(n => [n.label, n.coverage, n.count, n.citations[0]!.id])).toEqual([
		['核验', null, 1, 1], ['核验', null, 1, 2],
	]);
});

it('图谱排序 - 不同簇同名 - 保持分离并按篇数和覆盖排序，同权保留原顺序', () => {
	const notes = ['甲', '乙', '丙', '丁', '戊'].map((name, i) => cite(i + 1, name));
	const nodes = reportNodes(finding(notes), [
		topic('上线', '甲'), topic('上线', '乙', '己', '庚'), topic('验收', '丙', '丁'), topic('开业', '戊'),
	]);
	expect(nodes.map(n => [n.label, n.count, n.coverage, n.citations[0]!.id])).toEqual([
		['验收', 2, 2, 3], ['上线', 1, 3, 2], ['上线', 1, 1, 1], ['开业', 1, 1, 5],
	]);
});

it('主题归属 - 英文短词 - 只认完整单词并保留中文相邻的英文缩写',()=>{
	const a=cite(1,'支付.md','Payment failed during checkout.');
	const b=cite(2,'培训.md','团队使用AI工具。');
	const nodes=reportNodes(finding([a,b]),[topic('AI',a.path,b.path),topic('Billing',a.path,b.path)]);
	expect(nodes.map(n=>[n.label,n.coverage])).toEqual([['AI',2],['支付',null]]);
});
