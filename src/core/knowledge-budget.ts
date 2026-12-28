/**
 * @file src/core/knowledge-budget.ts
 * @description 在本次分析任务中对每组模型请求报价、预留和结算
 * @module core/knowledge-budget
 * @depends core/knowledge-evidence, ports/llm
 */
import type { ChatDelta } from '../ports/llm';
import { analysisOutputLimit } from './knowledge-evidence';

/** 单价和金额上限使用同一币种，原样传入，避免数字输入框将非法值自动变为空白。 */
export interface BudgetLimits {
	inputPrice?: string;
	outputPrice?: string;
	cap?: string;
}

interface Usage {
	requests: number;
	input: number;
	output: number;
	unknown: number;
}

export interface BudgetPreview extends Usage {
	allowed: boolean;
	reason?: 'size' | 'invalid' | 'missing' | 'unpriced' | 'pending' | 'exhausted' | 'overrun';
	cost?: string;
	used?: string;
	remaining?: string;
}

interface Reservation {
	settle(usage?: ChatDelta['usage']): void;
	release(): void;
}

const million = 1_000_000n;

/** 仅在全库探索中启用。手选对照仍按原来的逐次报价处理。 */
export const EXPLORE_LIMITS = {
	requests:8, tools:24, excerpts:12, chars:480,
	input:8192, output:3200, toolOutput:640, totalInput:32768, totalOutput:8000,
} as const;
interface Hold {input:number; output:number}

// 全程使用同一货币的百万分之一为整数单位。空白表示未设置，非法输入单独拒绝，尤其不能把错误上限当成无限制。
function parseAmount(value?: string): bigint | null | undefined {
	const text = value?.trim();
	if (!text) return undefined;
	if (!/^(?:\d{1,12}(?:\.\d{0,6})?|\.\d{1,6})$/.test(text)) return null;
	const [whole, fraction = ''] = text.split('.');
	return BigInt(whole || '0') * million + BigInt(fraction.padEnd(6, '0'));
}

function formatAmount(value?: bigint): string | undefined {
	if (value === undefined) return;
	if (value <= 0n) return '0';
	const fraction = (value % million).toString().padStart(6, '0').replace(/0+$/, '');
	return String(value / million) + (fraction ? '.' + fraction : '');
}

/** 对逐次向上取整的预留金额求和，任一轮缺少报价时不显示合计。 */
export function sumReviewCosts(amounts:readonly (string|undefined)[]):string|undefined {
	if (!amounts.length) return;
	let total=0n;
	for (const amount of amounts) {
		const value=parseAmount(amount);
		if (value==null) return;
		total+=value;
	}
	return formatAmount(total);
}

function positive(value: number): boolean {
	return Number.isSafeInteger(value) && value > 0;
}

/**
 * 一个任务共用一份用量记录。只接收用量和价格，不持有原文、模型配置或响应。
 * 同时只允许一组在途，发出后的失败也要结算。
 */
export class KnowledgeBudget {
	private usage: Usage = {requests: 0, input: 0, output: 0, unknown: 0};
	private spent: bigint | undefined = 0n;
	private pending = false;
	private overrun = false;

	constructor(private readonly mode:'review'|'explore'='review') {}

	private valid(input:number, output:number):boolean {
		if (!positive(input) || !positive(output)) return false;
		if (this.mode === 'review') return analysisOutputLimit(input, input + output) === output;
		return input <= EXPLORE_LIMITS.input && output <= EXPLORE_LIMITS.output && output >= 256;
	}

	private evaluate(input: number, output: number, limits: BudgetLimits, hold?:Hold) {
		const rateIn = parseAmount(limits.inputPrice);
		const rateOut = parseAmount(limits.outputPrice);
		const cap = parseAmount(limits.cap);
		// 费率在派发时固定。先合并输入和输出费用，再向上取整，不预支缓存折扣。
		const charge = (sent: number, received: number) => rateIn == null || rateOut == null ? undefined :
			(BigInt(sent) * rateIn + BigInt(received) * rateOut + million - 1n) / million;
		const valid = this.valid(input,output) && (!hold || this.valid(hold.input,hold.output));
		const cost = valid ? charge(input, output) : undefined;
		// 综合与本次请求分别向上取整。这里只判断两次能否都发，实际结算只记已派发的那笔。
		const held = valid && hold ? charge(hold.input,hold.output) : 0n;
		const remaining = cap != null && this.spent !== undefined ? cap - this.spent : undefined;
		let reason: BudgetPreview['reason'];
		if (this.overrun) reason = 'overrun';
		else if (this.pending) reason = 'pending';
		else if (!valid) reason = 'size';
		else if (cap === null || rateIn === null || rateOut === null) reason = 'invalid';
		else if (this.mode === 'explore' && (
			this.usage.requests + (hold ? 2 : 1) > EXPLORE_LIMITS.requests ||
			this.usage.input + input + (hold?.input ?? 0) > EXPLORE_LIMITS.totalInput ||
			this.usage.output + output + (hold?.output ?? 0) > EXPLORE_LIMITS.totalOutput
		)) reason = 'exhausted';
		else if (cap !== undefined) {
			if (cost === undefined || held === undefined) reason = 'missing';
			else if (remaining === undefined) reason = 'unpriced';
			else if (remaining <= 0n || cost + held > remaining) reason = 'exhausted';
		}
		const preview: BudgetPreview = {
			...this.usage, reason, allowed: !reason, cost: formatAmount(cost),
			used: formatAmount(this.spent), remaining: formatAmount(remaining),
		};
		return {preview, charge};
	}

	/** 只读报价。预计输入和输出上限必须与实际分析请求一致。 */
	preview(input: number, output: number, limits: BudgetLimits = {}, hold?:Hold): BudgetPreview {
		return this.evaluate(input, output, limits, hold).preview;
	}

	/** 同步复查并锁定本组额度。拒绝时返回空值，调用方必须中止发送。 */
	reserve(input: number, output: number, limits: BudgetLimits = {}, hold?:Hold): Reservation | undefined {
		const {preview, charge} = this.evaluate(input, output, limits, hold);
		if (!preview.allowed) return;
		const before = this.usage;
		const spent = this.spent;
		const apply = (sent: number, received: number) => {
			const amount = charge(sent, received);
			this.spent = spent === undefined || amount === undefined ? undefined : spent + amount;
			this.usage = {
				requests: before.requests + 1, unknown: before.unknown,
				input: before.input + sent, output: before.output + received,
			};
		};
		// 关键路径:先占用全额，只有持有本次凭据的调用方可结算或退回一次。
		this.pending = true;
		apply(input, output);
		let active = true;
		return {
			settle: usage => {
				if (!active) return;
				active = this.pending = false;
				// 有的适配器把缺项填成零。此时保留整笔预留，避免错误释放额度。
				if (!usage || !positive(usage.promptTokens) || !positive(usage.completionTokens)) {
					// 只返回一侧且已超额时，保留缺项的预留，同时如实记录已知超额。
					if (usage) {
						const sent=positive(usage.promptTokens) ? Math.max(input,usage.promptTokens) : input;
						const received=positive(usage.completionTokens) ? Math.max(output,usage.completionTokens) : output;
						apply(sent,received);
						this.overrun = sent > input || received > output;
					}
					this.usage.unknown++;
					return;
				}
				apply(usage.promptTokens, usage.completionTokens);
				this.overrun = usage.promptTokens > input || usage.completionTokens > output;
			},
			release: () => {
				if (!active) return;
				active = this.pending = false;
				this.usage = before;
				this.spent = spent;
			},
		};
	}
}
