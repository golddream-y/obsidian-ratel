/** 会话 run 状态；idle = 该会话尚无 run。status 只描述存活 run 的推进位，done/failed/stopped 为终态。 */
export type SessionRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

export interface QueuedMessage {
	id: string;
	text: string;
	enqueuedAt: number;
	attachments?: { fileName: string; mimeType: string; base64: string }[];
}

export interface SessionRunState {
	sessionId: string;
	runId: string | null;
	status: SessionRunStatus;
	abortController: AbortController | null;
	queue: QueuedMessage[];
	failLatch: boolean;
	updatedAt: number;
}

export const MAX_CONCURRENT_DEFAULT = 4;
export const MAX_CONCURRENT_MIN = 1;
export const MAX_CONCURRENT_MAX = 4;

/** 并发判定纯函数：running 名额未满则直接跑，否则进等待空位。 */
export function decidePlacement(runningCount: number, max: number): 'running' | 'waiting' {
	return runningCount < max ? 'running' : 'waiting';
}

export class SessionRunRegistry {
	private runs = new Map<string, SessionRunState>();
	private runSeq = 0;
	private queueSeq = 0;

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
				updatedAt: Date.now(),
			};
			this.runs.set(sessionId, s);
		}
		return s;
	}

	hasActiveRun(sessionId: string): boolean {
		const st = this.get(sessionId).status;
		return st === 'running' || st === 'waiting';
	}

	isRunTokenCurrent(sessionId: string, runId: string): boolean {
		const s = this.get(sessionId);
		return s.runId === runId && (s.status === 'running' || s.status === 'waiting');
	}

	runningCount(excludeSessionId?: string): number {
		let n = 0;
		for (const s of this.runs.values()) {
			if (s.status !== 'running') continue;
			if (excludeSessionId !== undefined && s.sessionId === excludeSessionId) continue;
			n += 1;
		}
		return n;
	}

	queuedCount(excludeSessionId?: string): number {
		let n = 0;
		for (const s of this.runs.values()) {
			if (excludeSessionId !== undefined && s.sessionId === excludeSessionId) continue;
			n += s.queue.length;
		}
		return n;
	}

	startRun(sessionId: string, placement: 'running' | 'waiting', ac: AbortController | null): string {
		const s = this.get(sessionId);
		this.runSeq += 1;
		s.runId = `r${this.runSeq}`;
		s.status = placement;
		s.abortController = ac;
		s.updatedAt = Date.now();
		return s.runId;
	}

	finishRun(sessionId: string, status: 'done' | 'failed' | 'stopped'): SessionRunState {
		const s = this.get(sessionId);
		s.status = status;
		if (status === 'failed') s.failLatch = true;
		if (status === 'stopped') {
			s.queue = [];
			s.failLatch = false;
		}
		s.abortController = null;
		s.updatedAt = Date.now();
		return s;
	}

	abort(sessionId: string): boolean {
		const s = this.get(sessionId);
		if (!this.hasActiveRun(sessionId)) return false;
		s.abortController?.abort();
		return true;
	}

	enqueue(sessionId: string, text: string, attachments?: QueuedMessage['attachments']): QueuedMessage {
		const s = this.get(sessionId);
		this.queueSeq += 1;
		const item: QueuedMessage = { id: `q${this.queueSeq}`, text, enqueuedAt: Date.now(), attachments };
		s.queue.push(item);
		s.updatedAt = Date.now();
		return item;
	}

	shiftQueue(sessionId: string): QueuedMessage | undefined {
		const s = this.get(sessionId);
		const item = s.queue.shift();
		if (item) s.updatedAt = Date.now();
		return item;
	}

	clearQueue(sessionId: string): number {
		const s = this.get(sessionId);
		const n = s.queue.length;
		s.queue = [];
		if (n > 0) s.updatedAt = Date.now();
		return n;
	}
}
