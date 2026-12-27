/**
 * @file tests/ui/analysis-budget.test.ts
 * @description 在隔离文档验证折叠时仍能看到金额、未知占用及暂停原因
 * @module tests/ui/analysis-budget
 */
import { createRequire } from 'node:module';
import { runInContext, type Context } from 'node:vm';
import { build } from 'esbuild';
import esbuildSvelte from 'esbuild-svelte';
import { beforeAll, expect, it } from 'vitest';
import { KnowledgeBudget, type BudgetLimits, type BudgetPreview } from '../../src/core/knowledge-budget';

const {JSDOM} = createRequire(import.meta.url)('jsdom') as {
	JSDOM: new (html: string, options: {runScripts: string}) => {window: Window; getInternalVMContext(): Context};
};

let bundle: string;
beforeAll(async () => {
	const result = await build({
		stdin: {
			resolveDir: process.cwd(),
			contents: "export {default as Budget} from './src/ui/knowledge/AnalysisBudget.svelte'; export {mount,tick} from 'svelte'; export {setLang} from './src/i18n';",
		},
		plugins: [esbuildSvelte({compilerOptions: {css: 'injected'}})],
		conditions: ['browser', 'default'], write: false, bundle: true, format: 'iife', globalName: 'budgetTest',
	});
	bundle = result.outputFiles[0]!.text;
});

function fixture(quote: BudgetPreview, limits: BudgetLimits = {}, disabled = false) {
	const dom = new JSDOM('<!doctype html><body></body>', {runScripts: 'outside-only'});
	const {document} = dom.window;
	const ui = runInContext(bundle + '\nbudgetTest', dom.getInternalVMContext()) as {
		mount(component: unknown, options: {target: HTMLElement; props: object}): void;
		Budget: unknown; tick(): Promise<void>; setLang(lang: 'zh' | 'en'): void;
	};
	ui.mount(ui.Budget, {target: document.body, props: {quote, limits, disabled}});
	const details = document.querySelector('details')!;
	return {ui, document, details, summary: details.querySelector('summary')!, fields: Array.from(details.querySelectorAll('input'))};
}

it('费用预览 - 未设置金额上限 - 收起时可见费用未知和限制范围，输入保留原精度', async () => {
	const limits: BudgetLimits = {};
	const {document, details, summary, fields, ui} = fixture(new KnowledgeBudget().preview(4000, 1200), limits);
	expect(details.open).toBe(false);
	expect(summary.textContent).toContain('费用未知');
	expect(summary.textContent).toContain('仅限制用量');
	expect(fields).toHaveLength(3);
	fields[2]!.value = '0.000001';
	fields[2]!.dispatchEvent(new document.defaultView!.Event('input', {bubbles: true}));
	await ui.tick();
	expect(limits.cap).toBe('0.000001');
	ui.setLang('en');
	await ui.tick();
	expect(summary.textContent).toContain('Cost unknown');
	expect(fields[2]!.value).toBe('0.000001');
});

it('费用预览 - 先前请求缺少用量 - 显示预留与余额并在忙时锁定输入', () => {
	const limits = {inputPrice: '5', outputPrice: '20', cap: '0.05'};
	const budget = new KnowledgeBudget();
	budget.reserve(4000, 1200, limits)!.settle();
	const {document, summary, fields} = fixture(budget.preview(4000, 1200, limits), limits, true);
	expect(summary.textContent).toContain('0.044');
	expect(summary.textContent).toContain('0.006');
	expect(document.body.textContent).toContain('用量未知');
	expect(document.body.textContent).toContain('余额不足');
	expect(fields.every(field => field.disabled)).toBe(true);
});
