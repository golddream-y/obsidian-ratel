/**
 * @file src/core/knowledge-rounds.ts
 * @description 在一次已授权的材料范围内分组抽取事实，再用可定位的原句跨组复核
 * @module core/knowledge-rounds
 * @depends core/knowledge-budget, core/knowledge-evidence, core/knowledge-proposals, core/knowledge-signal-prompt
 */
import type { ChatDelta, LLMClient } from '../ports/llm';
import type { BudgetLimits, KnowledgeBudget } from './knowledge-budget';
import { analysisOutputLimit, analyzeProposals, probeSnapshot, requestSize, type Excerpt, type ProbeInput } from './knowledge-evidence';
import type { Analysis } from './knowledge-proposals';
import { signalQuestions, snapshotSignals } from './knowledge-signal-prompt';
import { isPairSignal, type PairSignal } from './knowledge-signals';

/** 每批的 source 从 1 起，仅引用本批 excerpts，跨组批次不借用其他批次的编号。 */
export interface ReviewBatch {
	excerpts: Excerpt[];
	analysis: Analysis;
	stage: 'extract' | 'synthesis' | 'probe';
	/** 仅成功的提取轮保留本组实际发送的统计，综合轮不虚构新的配对。 */
	signal?: PairSignal;
	/** 第一句为已核实的依据，其余来源经本次追查单独授权。 */
	probe?: ProbeInput;
}
export type ProbeMeta = NonNullable<ReviewBatch['probe']>;

export interface RoundResult {
	batches: ReviewBatch[];
	/** 实际尝试派发的笔记篇数，包括响应失败的组。跨组引用原句不重复计数。 */
	sentNotes?: number;
	stopped?: 'budget' | 'invalid' | 'insufficient';
}

interface DispatchOptions {
	client: Pick<LLMClient, 'chat'>;
	context: number;
	questions: string;
	signal: AbortSignal;
	limits: BudgetLimits;
	budget: KnowledgeBudget;
	/** 每次发送与返回时复查本批的原文、授权和路由，失效必须抛错。 */
	check: (excerpts: Excerpt[]) => Promise<void>;
}

interface RoundOptions extends DispatchOptions {
	groups: Excerpt[][];
	signals?: readonly PairSignal[];
	progress?: (step: number, total: number) => void;
}

// 首轮至多四组。单次复核沿用原有端口的六段上限和单次超时。
const MAX_GROUPS = 4;
const MAX_QUOTES = 6;
const TIMEOUT_MS = 60_000;

function extractQuestions(questions: string, pair?: PairSignal): string {
	return pair ? signalQuestions(questions, [pair]) : questions;
}

/** 预检与派发共用统计、问题和原句。非法统计按超限拒绝报价，防止非有限值被序列化成空值。 */
export function reviewRoundSize(excerpts: Excerpt[], questions: string, signal?: PairSignal): number {
	if (signal !== undefined && !isPairSignal(signal)) return Infinity;
	return requestSize(excerpts, extractQuestions(questions, signal));
}

interface Selected {
	group: number;
	source: number;
	part: Excerpt;
}

/** 只重用本地分配的组号与授权统计，前轮输出的解释、结论、问题均不拼入指令。 */
function synthesisQuestions(questions: string, selected: Selected[], signals?: readonly PairSignal[]): string {
	const groups = selected.map(s => s.group + 1).join(',');
	const prompt = questions + '\n跨组复核。各来源的组号依次为 ' + groups
		+ '。只提出跨组关系，核查同一事件的转述、适用条件、反例及失效的判断。证据不足就留空。';
	return signalQuestions(prompt, signals, selected);
}

function groupCount(selected: Selected[]): number {
	return new Set(selected.map(s => s.group)).size;
}

type SynthesisPrompt = (selected: Selected[]) => string;

function selectQuotes(batches: ReviewBatch[], prompt: SynthesisPrompt, context: number): Selected[] {
	const pools = batches.map(({analysis, excerpts}, group) => {
		const against = new Set(analysis.relations.flatMap(edge => edge.against));
		return analysis.facts.map(fact => {
			const origin = excerpts[fact.source - 1]!;
			// 关键路径:只截取已经由引文校验器唯一定位的完整原句，不用模型给出的行号。
			const index = origin.text.indexOf(fact.quote);
			const part: Excerpt = {
				...origin, text: fact.quote, offset: origin.offset + index,
				line: origin.line + origin.text.slice(0, index).split('\n').length - 1,
			};
			const priority = against.has(fact) ? 0 : fact.mode === '记录' ? 1 : 2;
			const bytes = new TextEncoder().encode(JSON.stringify(part.text)).byteLength;
			return { group, source: fact.source, part, priority, bytes };
		}).sort((a, b) => a.priority - b.priority);
	});
	const preferred = packQuotes(pools, prompt, context);
	const coverage = groupCount(preferred);
	if (coverage === pools.length) return preferred;
	// 长引文可能把另一组整个挤出预算。只在覆盖面增加时才采用紧凑方案。
	for (const pool of pools) pool.sort((a, b) => a.bytes - b.bytes);
	const compact = packQuotes(pools, prompt, context);
	return groupCount(compact) > coverage ? compact : preferred;
}

function packQuotes(pools: Selected[][], prompt: SynthesisPrompt, context: number): Selected[] {
	const selected: Selected[] = [];
	// 先轮流取每组最有依据的一句，再取第二来源，避免前面一组占满六个位置。
	for (let pass = 0; pass < 2; pass++) {
		for (const pool of pools) {
			for (const {group, source, part} of pool) {
				if (selected.some(s => s.part.path === part.path || s.part.text.trim() === part.text.trim())) continue;
				const candidate = {group, source, part};
				const proposed = [...selected, candidate];
				const size = requestSize(proposed.map(s => s.part), prompt(proposed));
				// 超限时尝试其他完整引文，绝不把前半句作为完整依据。
				if (!analysisOutputLimit(size, context)) continue;
				selected.push(candidate);
				if (selected.length === MAX_QUOTES) return selected;
				break;
			}
		}
	}
	return selected;
}

function crossGroupOnly(analysis: Analysis, groupOf: (source: number) => number): Analysis {
	const relations = analysis.relations.filter(edge => {
		// 有向关系必须由两个端点跨组。同组结论附上其他组的反例或旁证也不算跨组。
		const points = edge.from && edge.to ? [edge.from, edge.to] : edge.support;
		return new Set(points.map(f => groupOf(f.source))).size >= 2;
	});
	return { ...analysis, relations };
}

// 所有轮次使用同一条发送路径。只有额度预留失败时未派发，响应异常仍计入已发送篇数。
async function sendRound(options: DispatchOptions, excerpts: Excerpt[], probe?: ProbeMeta): Promise<Analysis | 'invalid' | 'budget'> {
	const {signal, client, context, questions, budget, limits, check} = options;
	const size = requestSize(excerpts, questions, probe);
	// 复验只读取本组快照，避免外部修改已报价内容或引用位置。
	const recheck = () => check(excerpts.map(part => ({...part})));
	signal.throwIfAborted();
	await recheck();
	signal.throwIfAborted();
	const reservation = budget.reserve(size, analysisOutputLimit(size, context), limits);
	if (!reservation) return 'budget';

	let usage: ChatDelta['usage'];
	let analysis: Analysis | undefined;
	const controller = new AbortController();
	const abort = () => controller.abort();
	const timers = typeof window === 'undefined' ? {setTimeout, clearTimeout} : window;
	const timer = timers.setTimeout(abort, TIMEOUT_MS);
	signal.addEventListener('abort', abort, {once:true});
	try {
		// 适配器若迟迟不结束流，仍按时退出。未知用量保留整笔预留，不追加请求。
		const interrupted = new Promise<undefined>(resolve => {
			controller.signal.addEventListener('abort', () => resolve(undefined), {once:true});
		});
		analysis = await Promise.race([
			interrupted,
			analyzeProposals(client, excerpts, controller.signal, context, questions, value => { usage = value; }, probe),
		]);
	} catch {
		// 不传播含笔记片段或服务商错误正文的异常。
		analysis = undefined;
	} finally {
		timers.clearTimeout(timer);
		signal.removeEventListener('abort', abort);
		reservation.settle(usage);
	}
	signal.throwIfAborted();
	await recheck();
	signal.throwIfAborted();
	if (!analysis || controller.signal.aborted) return 'invalid';
	return analysis;
}

/** 使用追查请求实际发送的追问、原句和统计报价。无效输入不申请预算。 */
export function probeRoundSize(excerpts: Excerpt[], questions: string, meta: ProbeMeta): number {
	return requestSize(excerpts, questions, meta);
}

/**
 * 只核对一条已确认的追问。首次原句用作第一个来源，后续材料单独授权且只计新增篇数。
 * @returns 仅本次派发的批次与用量。追查不再发起追问。
 * @throws 用户取消或授权失效时由调用方丢弃整个任务。
 */
export async function runProbeRound(options: DispatchOptions & {excerpts: Excerpt[]; meta: ProbeMeta}): Promise<RoundResult> {
	options.signal.throwIfAborted();
	const excerpts = options.excerpts.map(part => ({...part}));
	const probe = probeSnapshot(excerpts, options.meta);
	if (!probe) return {batches:[], sentNotes:0, stopped:'invalid'};
	const reply = await sendRound({...options, limits:{...options.limits}}, excerpts, probe);
	const sentNotes = reply === 'budget' ? 0 : excerpts.length - 1;
	if (typeof reply === 'string') return {batches:[], sentNotes, stopped:reply};
	// 新来源同属一组，彼此互证不能代替与种子原句的直接对照。
	const {facts, relations, unknowns} = crossGroupOnly(reply, source => source === 1 ? 0 : 1);
	return {batches:[{excerpts, probe, stage:'probe', analysis:{facts,relations,unknowns}}], sentNotes};
}

/**
 * 串行处理已预览的对照组，最多再派发一轮综合。每次请求都用同一个预算账本。
 * @param options 已核准的成对片段、提问、受限模型和任务授权检查。
 * @returns 可回查的分批结果，费用不足、无法核验或无跨组材料时说明停止原因。
 * @throws 用户取消或授权失效时丢弃整个任务，不返回任何已抽取原文。
 */
export async function runKnowledgeRounds(options: RoundOptions): Promise<RoundResult> {
	const {client, context, questions, signal, check, budget, progress} = options;
	signal.throwIfAborted();
	const batches: ReviewBatch[] = [];
	let sentNotes = 0;
	const finish = (stopped?: RoundResult['stopped']): RoundResult =>
		stopped ? {batches, sentNotes, stopped} : {batches, sentNotes};
	if (!options.groups.length) return finish('insufficient');
	if (options.groups.length > MAX_GROUPS || options.groups.some(g => g.length !== 2)) {
		return finish('invalid');
	}
	// 关键路径:异步复查之前锁定材料及费率，外部更新不能增加授权范围。
	const limits = {...options.limits};
	const groups = options.groups.map(g => g.map(part => ({...part})));
	const signals = options.signals === undefined ? undefined : snapshotSignals(options.signals, groups.length);
	if (options.signals !== undefined && !signals) return finish('invalid');
	const synthesize = (selected: Selected[]) => synthesisQuestions(questions, selected, signals);
	const parts = groups.flat();
	if (new Set(parts.map(p => p.path)).size !== parts.length || parts.some(p => !p.text.trim())) {
		return finish('invalid');
	}
	const total = groups.length + (groups.length > 1 ? 1 : 0);

	async function dispatch(excerpts: Excerpt[], selected?: Selected[]): Promise<RoundResult['stopped']> {
		const pair = selected ? undefined : signals?.[batches.length];
		const prompt = selected ? synthesize(selected) : extractQuestions(questions, pair);
		signal.throwIfAborted();
		progress?.(batches.length + 1, total);
		const reply = await sendRound({client, context, signal, budget, limits, check, questions:prompt}, excerpts);
		if (reply === 'budget') return reply;
		if (!selected) sentNotes += excerpts.length;
		if (reply === 'invalid') return reply;
		const analysis = selected ? crossGroupOnly(reply, source => selected[source - 1]!.group) : reply;
		batches.push({excerpts, analysis, stage:selected ? 'synthesis' : 'extract', ...(pair && {signal: pair})});
		return undefined;
	}

	for (const excerpts of groups) {
		const stopped = await dispatch(excerpts);
		if (stopped) return finish(stopped);
	}
	const selected = selectQuotes(batches, synthesize, context);
	if (groupCount(selected) < 2) return finish('insufficient');
	const stopped = await dispatch(selected.map(s => s.part), selected);
	return finish(stopped);
}
