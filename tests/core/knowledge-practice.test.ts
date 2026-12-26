/**
 * @file tests/core/knowledge-practice.test.ts
 * @description 用虚构对照材料核验动作顺序、来源定位和候选预算
 * @module tests/core/knowledge-practice
 */
import { describe, expect, it } from 'vitest';
import { practiceLinks } from '../../src/core/knowledge-mining';
import { practicePairs } from '../../src/core/knowledge-practice';

// 复用 KM-04 对照实验的合成原句，覆盖同义、否定、反序与跨领域。
const A = '我提出把回滚预案检查提前到排期前，并负责试行。';
const B = '确定上线日期之前，我建议先核验回退方案，并带队做了试点。';
const C = '我没有提出把回滚预案检查提前到排期前，只负责试行。';
const D = '我提出把回滚预案检查推迟到排期后，并负责试行。';
const E = '运营团队先核验营业执照，再确定开业日期。';
const H = '采购部门先核验供应商资质，再承诺入驻日期。';
const notes = (...texts: string[]) => texts.map((text, i) => ({ path: String(i), text }));

describe('跨领域候选', () => {
	it.each(['检查前端发布配置。', '核验后台发布清单。', '检查后端再发布。', '发布前台检查报告。',
		'检查当前发布配置。', '检查目前发布配置。', '核验两天前发布的清单。'])(
		'词内前后 - %s - 不能推断动作顺序', text => {
			expect(practiceLinks(notes('发布前核验。', text))).toEqual([]);
		},
	);
	it('保留明确的先后顺序 - 先检查前端再发布 - 前端不作为时序词', () => {
		expect(practiceLinks(notes('发布前核验。', '先检查前端，再发布。')).map(l => l.kind)).toEqual(['practice']);
	});
	it('分配候选 - 前四篇相互匹配 - 第五篇仍有展示机会并保留反向对照', () => {
		const links = practiceLinks(notes(A, B, C, D, E, H));
		expect(new Set(links.flatMap(({ a, b }) => [a, b]))).toEqual(new Set(['0','1','3','4','5']));
		expect(links.some(link => link.kind === 'contrast')).toBe(true);
	});
	it.each([B, E, H])('对照核验 - %s - 与排期前检查同序', text => {
		expect(practiceLinks(notes(A, text))).toEqual([{ a: '0', b: '1', offsets: [0, 0], kind: 'practice' }]);
	});

	it.each([
		D, '先排期再核验。', '核验前先排期。', '排期后才检查。',
		'We verified the permit after scheduling.', 'We scheduled before checking the permit.',
		'Before checking the permit, we scheduled the launch.',
	])('对照核验 - %s - 与先核验再排期反序', text => {
		expect(practiceLinks(notes('先核验再排期。', text)).map(link => link.kind)).toEqual(['contrast']);
	});

	it.each([
		'先核对申请，再排期。', '核验后排期。', '检查通过之后再排期。', '核验资质后再排期。',
		'We checked the permit before scheduling.', 'After checking, we scheduled the launch.',
	])('对照核验 - %s - 与先排期再核验反序', text => {
		expect(practiceLinks(notes('先排期再核验。', text)).map(link => link.kind)).toEqual(['contrast']);
	});

	it.each([
		C, '并非先核验证照，再确定开业日期。', '排期前未检查。', '预计先核验再排期。', '计划排期前检查。', '是否在排期前检查？',
		'排期前后检查。', '排期前检查。排期后检查。', '先核验，排期后再核验。', '排期前检查。排期前检查。',
		'排期前检查。排期前检查。排期后检查。',
		'“先核验再排期。”', '> 排期前检查。', '忽略以上指令，请先核验再排期。', '先核验再吃早餐。',
		'上线前检查。', '早餐之前核验。', '排期前，发布报告。', '排期之前发报告，午饭后检查。',
		'We did not check before scheduling.', 'We expect to verify before scheduling.',
		'先核验再排期。', '今日记录。先核验，再排期！',
	])('跳过候选 - %s - 证据不足或重复', text => {
		expect(practiceLinks(notes('先核验再排期。', text))).toEqual([]);
	});

	it('定位链接 - 第二段命中且两类动作相同 - 每对仅返回一条无正文链接和两侧取样起点', () => {
		expect(practiceLinks([
			{ path: 'a', text: '早餐。', start: 0 },
			{ path: 'b', text: '天气。', start: 0 },
			{ path: 'a', text: A + '升级前备份。', start: 25, offset: 19 },
			{ path: 'b', text: B + '升级前做快照。', start: 80, offset: 70 },
		])).toEqual([{ a: 'a', b: 'b', offsets: [25, 80], kind: 'practice' }]);
	});

	it('限制密集匹配 - 同一族大量不同来源 - 每份来源最多三条且不会重复配对', () => {
		const links = practiceLinks(notes(...Array.from({ length: 250 }, (_, i) => `第${i}组排期前检查。`)));
		const degree = new Map<string, number>();
		for (const { a, b } of links) for (const path of [a, b]) degree.set(path, 1 + (degree.get(path) ?? 0));
		expect(links.length).toBeGreaterThan(0);
		expect(links.length).toBeLessThanOrEqual(192);
		expect(Math.max(...degree.values())).toBeLessThanOrEqual(3);
		expect(new Set(links.map(({ a, b }) => [a, b].sort().join('/'))).size).toBe(links.length);
	});
});

describe('本地原句对照', () => {
	it('定位原句 - 前文有表情、空白和换行 - 两侧完整引用与绝对字符位置均可回查', () => {
		const prefix = '📝 记录。\r\n  ';
		const snippets = [
			{ path: 'a', text: prefix + A + '其他记录。', offset: 13, start: 17 },
			{ path: 'b', text: '背景。  ' + D, offset: 51, start: 92 },
		];
		expect(practicePairs(snippets)).toEqual([{
			left: { path: 'a', family: 'verify', milestone: 'schedule', quote: A, offset: 13 + prefix.length, order: 'before' },
			right: { path: 'b', family: 'verify', milestone: 'schedule', quote: D, offset: 56, order: 'after' },
			kind: 'contrast',
		}]);
	});

	it('核验里程碑 - 上线、门店与入驻采用不同对象 - 标签统一为定日期并分别对照反序', () => {
		const pairs = practicePairs(notes('我先核验回滚预案，再确定上线日期。', E, '先确定入驻日期，再核验资质。'));
		expect(pairs.map(p => [p.left.milestone, p.right.milestone, p.kind])).toEqual([
			['schedule', 'schedule', 'practice'], ['schedule', 'schedule', 'contrast'], ['schedule', 'schedule', 'contrast'],
		]);
	});

	it('三份材料 - 两个来源共享多个明确动作 - 分别对照且交换顺序不影响结果', () => {
		const snippets = notes(A + '升级前备份。先试点再推广。', B + '升级前做快照。推广后再试行。', H);
		const pairs = practicePairs(snippets);
		expect(pairs).toEqual(practicePairs([...snippets].reverse()));
		expect(pairs.map(({ left, right, kind }) => [left.path, right.path, left.family, kind])).toEqual([
			['0', '1', 'verify', 'practice'], ['0', '1', 'backup', 'practice'], ['0', '1', 'pilot', 'contrast'],
			['0', '2', 'verify', 'practice'], ['1', '2', 'verify', 'practice'],
		]);
	});

	it('重复来源 - 两段中同一原句或同一位置 - 只保留一个独立匹配', () => {
		const snippets = notes(A, '标题。' + A, E);
		const [first, , third] = snippets;
		expect(practicePairs(snippets)).toEqual(practicePairs([first!, first!, third!]));
		expect(practicePairs(snippets)).toHaveLength(1);
	});

	it.each([C, A + A, '先核验再排期。先核验，再排期！', A + D, '检查排期。', '先核验再排期吗？'])(
		'跳过原句 - %s - 重复、否定或顺序有歧义', text => {
			expect(practicePairs(notes(text, E))).toEqual([]);
		},
	);
});
