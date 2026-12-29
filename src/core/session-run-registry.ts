/**
 * @file src/core/session-run-registry.ts
 * @description 会话 run 注册表：存活 run 推进位、并发计数与排队消息语义
 * @module core/session-run-registry
 */

import type { KnowledgeCitation } from './knowledge-launch';
import type { SessionIndexEntry } from '../ports/persistence';

/** 会话 run 状态；idle = 该会话尚无 run。status 只描述存活 run 的推进位，done/failed/stopped 为终态。 */
export type SessionRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

export interface QueuedMessage {
	id: string;
	text: string;
	enqueuedAt: number;
	citations?: KnowledgeCitation[];
	needsReview?: boolean;
	attachments?: { fileName: string; mimeType: string; base64: string; estimatedTokens?: number }[];
}

export interface SessionRunState {
	sessionId: string;
	runId: string | null;
	status: SessionRunStatus;
	abortController: AbortController | null;
	queue: QueuedMessage[];
	/** 失败锁存：failed 置位；done 不清除（同一排空周期内失败过则终局不提示完成）；stopped 清空。failed 保留队列（待继续派发），stopped 清空队列（用户取消）。 */
	failLatch: boolean;
	updatedAt: number;
	/** 非当前会话期间的在途事件；切回时按序重放后清空 */
	bufferedEvents: unknown[];
}

/** 默认并发上限。 */
export const MAX_CONCURRENT_DEFAULT = 4;
/** 并发下限。 */
export const MAX_CONCURRENT_MIN = 1;
/** 并发上限；与 DEFAULT 刻意相等（上限未放宽，见需求裁定）。 */
export const MAX_CONCURRENT_MAX = 4;

/** 并发判定纯函数：running 名额未满则直接跑，否则进等待空位。 */
export function decidePlacement(runningCount: number, max: number): 'running' | 'waiting' {
	return runningCount < max ? 'running' : 'waiting';
}

/** 发送路由唯一真相源：目标会话有活跃 run（含等待）则入队，否则开跑 */
export function routeSend(hasActiveRun: boolean): 'enqueue' | 'start' {
	return hasActiveRun ? 'enqueue' : 'start';
}

export class SessionRunRegistry {
	private runs = new Map<string, SessionRunState>();
	private runSeq = 0;
	private queueSeq = 0;
	/** 压缩中会话集合（runCompactInChat 进入/退出时登记，供派发与压缩决策按会话判定）。 */
	private compactingSessions = new Set<string>();

	/** 已登记会话数（只读，供测试断言读路径是否误创建）。 */
	get size(): number {
		return this.runs.size;
	}

	/** 内部非创建查找：只读探测路径用，不 auto-create。 */
	private find(sessionId: string): SessionRunState | undefined {
		return this.runs.get(sessionId);
	}

	/** 首条消息还在排队、待核对或刚晋升时，提供不含草稿和附件的临时索引项。 */
	pendingSession(id: string): SessionIndexEntry | undefined {
		const state = this.find(id);
		if (!state || (!state.queue.length && state.status !== 'running')) return;
		const { updatedAt } = state;
		return { id, title: '', createdAt: state.queue[0]?.enqueuedAt ?? updatedAt, updatedAt };
	}

	/** 菜单和调度共用同一份会话范围。已落盘的标题和排序优先，不修改存储返回值。 */
	withPendingSessions(saved: readonly SessionIndexEntry[]): SessionIndexEntry[] {
		const entries = [...saved];
		const known = new Set(saved.map(entry => entry.id));
		for (const id of this.runs.keys()) {
			if (known.has(id)) continue;
			const pending = this.pendingSession(id);
			if (pending) entries.push(pending);
		}
		return entries;
	}

	/** 取会话状态，不存在则创建 idle 占位；返回内部可变引用，后续 Task 的排空复位会直接写它，UI 层只读消费不得直接 push queue。 */
	get(sessionId: string): SessionRunState {
		let s = this.runs.get(sessionId);
		if (!s) {
			s = {
				sessionId,
				runId: null,
				status: 'idle',
				abortController: null,
				queue: [],
				failLatch: false,
				bufferedEvents: [],
				updatedAt: Date.now(),
			};
			this.runs.set(sessionId, s);
		}
		return s;
	}

	/** 是否有存活 run（running/waiting）；只读探测，不创建占位。 */
	hasActiveRun(sessionId: string): boolean {
		const s = this.find(sessionId);
		if (!s) return false;
		return s.status === 'running' || s.status === 'waiting';
	}

	/** runId 是否仍为当前存活 run 的令牌；只读探测，不创建占位。 */
	isRunTokenCurrent(sessionId: string, runId: string): boolean {
		const s = this.find(sessionId);
		if (!s) return false;
		return s.runId === runId && (s.status === 'running' || s.status === 'waiting');
	}

	/** 处于 running 的会话数（单位是会话数）。 */
	runningCount(excludeSessionId?: string): number {
		let n = 0;
		for (const s of this.runs.values()) {
			if (s.status !== 'running') continue;
			if (excludeSessionId !== undefined && s.sessionId === excludeSessionId) continue;
			n += 1;
		}
		return n;
	}

	/** 排队消息总条数（单位是消息条数，区别于 runningCount 的会话数）。 */
	queuedCount(excludeSessionId?: string): number {
		let n = 0;
		for (const s of this.runs.values()) {
			if (excludeSessionId !== undefined && s.sessionId === excludeSessionId) continue;
			n += s.queue.length;
		}
		return n;
	}

	/** 启动一次 run，latest-wins：直接覆盖同一会话的前一个 run，前一个 controller 不自动 abort（调用方须先 abort）。 */
	startRun(sessionId: string, placement: 'running' | 'waiting', ac: AbortController | null): string {
		const s = this.get(sessionId);
		this.runSeq += 1;
		s.runId = `r${this.runSeq}`;
		s.status = placement;
		s.abortController = ac;
		// 关键路径:新 run 开启新排空周期 — 上一周期的失败锁存不再抑制本周期终局提示。
		s.failLatch = false;
		s.updatedAt = Date.now();
		return s.runId;
	}

	/** 结束一次 run；传入 expectedRunId 且与当前 runId 不一致时为 stale finish，直接 no-op 返回（不改任何字段）。failed 置位 failLatch 并保留队列（待继续派发）；done 不清除 failLatch；stopped 清空队列与 failLatch。返回内部可变引用，后续 Task 的排空复位会直接写它，UI 层只读消费不得直接 push queue。 */
	finishRun(sessionId: string, status: 'done' | 'failed' | 'stopped', expectedRunId?: string): SessionRunState {
		const s = this.get(sessionId);
		if (expectedRunId !== undefined && s.runId !== expectedRunId) return s;
		s.status = status;
		if (status === 'failed') s.failLatch = true;
		if (status === 'stopped') {
			s.queue = [];
			s.bufferedEvents = [];
			s.failLatch = false;
		}
		s.abortController = null;
		s.updatedAt = Date.now();
		return s;
	}

	/** 中止存活 run；true = 存在活跃 run（仅有 controller 时才发 abort 信号，waiting-null-controller 同样返回 true）。只读探测先行，不创建占位。 */
	abort(sessionId: string): boolean {
		const s = this.find(sessionId);
		if (!s) return false;
		if (s.status !== 'running' && s.status !== 'waiting') return false;
		s.abortController?.abort();
		return true;
	}

	/** 排队一条消息。 */
	enqueue(sessionId: string, text: string, attachments?: QueuedMessage['attachments'], citations?: KnowledgeCitation[]): QueuedMessage {
		const s = this.get(sessionId);
		this.queueSeq += 1;
		const item: QueuedMessage = { id: `q${this.queueSeq}`, text, enqueuedAt: Date.now(), attachments, ...(citations?.length ? {citations} : {}) };
		s.queue.push(item);
		s.updatedAt = Date.now();
		return item;
	}

	/** 不把部分撤权后的残稿自动发送。失效票据不能修改后续队首。 */
	holdForReview(sessionId: string, id: string, retained: KnowledgeCitation[]): boolean {
		const item=this.peekQueue(sessionId);
		if (!item || item.id!==id || item.needsReview) return false;
		item.citations=retained.length ? retained : undefined;
		item.needsReview=true;
		if (this.get(sessionId).status==='waiting') this.finishRun(sessionId,'failed');
		return true;
	}

	/** 首次请求前才发现授权失效。原条已被认领，退到队首待核对，不占用新的输入框。 */
	restoreForReview(
		sessionId: string, text: string, attachments: QueuedMessage['attachments'], retained: KnowledgeCitation[],
	): void {
		const state = this.get(sessionId);
		state.updatedAt = Date.now();
		state.queue.unshift({
			id: `q${++this.queueSeq}`, text, attachments, enqueuedAt: state.updatedAt, needsReview: true,
			...(retained.length ? { citations: retained } : {}),
		});
	}

	/** 取出队首消息（FIFO），空则返回 undefined。 */
	shiftQueue(sessionId: string): QueuedMessage | undefined {
		const s = this.get(sessionId);
		const item = s.queue.shift();
		if (item) s.updatedAt = Date.now();
		return item;
	}

	/** 窥视队首消息（不移除，用于派发认领前的检查）。 */
	peekQueue(sessionId: string): QueuedMessage | undefined {
		return this.get(sessionId).queue[0];
	}

	/** 移除指定 id 的排队消息（派发提交点调用）；不存在返回 undefined（期间被停止/清空）。 */
	removeQueuedMessage(sessionId: string, id: string): QueuedMessage | undefined {
		const s = this.get(sessionId);
		const i = s.queue.findIndex((q) => q.id === id);
		if (i < 0) return undefined;
		const [item] = s.queue.splice(i, 1);
		s.updatedAt = Date.now();
		return item;
	}

	/** 标记会话进入压缩（供派发避让与压缩决策按会话判定）。 */
	markCompacting(sessionId: string): void {
		this.compactingSessions.add(sessionId);
	}

	/** 清除会话的压缩标记。 */
	unmarkCompacting(sessionId: string): void {
		this.compactingSessions.delete(sessionId);
	}

	/** 会话是否正在压缩；只读探测，不创建占位。 */
	hasCompacting(sessionId: string): boolean {
		return this.compactingSessions.has(sessionId);
	}

	/** 清空队列，返回清除的消息条数。 */
	clearQueue(sessionId: string): number {
		const s = this.get(sessionId);
		const n = s.queue.length;
		s.queue = [];
		if (n > 0) s.updatedAt = Date.now();
		return n;
	}

	/** 缓存一个非当前会话期间到达的在途事件；切回时按序重放。 */
	bufferEvent(sessionId: string, event: unknown): void {
		const s = this.get(sessionId);
		s.bufferedEvents.push(event);
		s.updatedAt = Date.now();
	}

	/** 取出并清空该会话的全部缓冲事件（按缓存顺序）；无缓冲时返回空数组。 */
	drainBufferedEvents(sessionId: string): unknown[] {
		const s = this.get(sessionId);
		if (s.bufferedEvents.length === 0) return [];
		const out = s.bufferedEvents;
		s.bufferedEvents = [];
		s.updatedAt = Date.now();
		return out;
	}

	/**
	 * 排空终局可提示：无活跃 run、无排队、本周期无失败。
	 * 关键路径:缓冲事件不计入判定 — 后台终局时缓冲必然非空（在途事件都被缓冲），
	 * 计入则后台 Notice 永不触发。
	 */
	shouldNotifyDrain(sessionId: string): boolean {
		const s = this.get(sessionId);
		return !this.hasActiveRun(s.sessionId) && s.queue.length === 0 && !s.failLatch;
	}

	/** 卸载/重载兜底：中断全部活跃 run，返回被中断的会话 id（同步 abort，不等待收尾）。 */
	abortAll(): string[] {
		const out: string[] = [];
		for (const s of this.runs.values()) {
			if (this.hasActiveRun(s.sessionId)) {
				s.abortController?.abort();
				// 关键路径:只发 abort 信号不改状态，hasActiveRun 仍为真 —
				// 卸载路径必须同步落到 stopped，否则在途循环的 token 守卫无法识别终局。
				this.finishRun(s.sessionId, 'stopped');
				out.push(s.sessionId);
			}
		}
		return out;
	}
}
