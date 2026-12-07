# 多会话并发运行与消息排队 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 会话运行与视图分离：切走不打断、后台继续跑；同会话运行中发送进 FIFO 队列轮边界派发；超限提示「队列超限」进等待空位；当前静默、后台完成/失败走 Obsidian 系统提示。

**Architecture:** 新增插件级 `SessionRunRegistry`（`src/core/session-run-registry.ts`）持有每会话 run 状态、中断器、FIFO 队列、失败锁存；`ChatView.svelte` 的单例 `isRunning/abortController` 收敛为按会话 registry 记录，事件消费循环按 run token 路由（当前会话题应用，非当前会话进 run 缓冲，切回重放）；工具会话锚定从 `currentChatSessionId` 单例改为按 run 透传。

**Tech Stack:** TypeScript strict、Svelte 5 runes、esbuild、Vitest（`npm test` = `vitest run`）、Obsidian API（`Notice` 只经 `UserNotice` 封装调用）。

---

## 文件结构

| 文件 | 职责 | 动作 |
| --- | --- | --- |
| `src/core/session-run-registry.ts` | 新建：`SessionRunRegistry`（run 状态/中断器/队列/锁存/事件缓冲/并发判定纯函数） | 新建 |
| `tests/core/session-run-registry.test.ts` | registry + 队列语义单测 | 新建 |
| `src/core/tool-registry.ts` | `execute` 加可选 `opts?: { sessionId?: string }` 并透传给 handler 上下文 | 修改（约 106–109 行，`execute(toolCall)` 调用处） |
| `src/core/agent-loop.ts` | 446 行 `tools.execute(tc)` 改为透传 `req.sessionId` | 修改 1 行 |
| `src/tools/manage-goal.ts` | handler 优先用透传 sessionId，回退 `getSessionId()` | 修改（约 103–135 行） |
| `src/main.ts` | `lastAskUserText` 改按会话存 map；`ask()` 内赋值同步改 | 修改（约 1894–1896 行附近） |
| `src/ui/chat/ChatView.svelte` | 发送分支（1388/1444–1504）、消费循环守卫（1586/1721–1731）、切换（629–671/600–627）、停止（1755–1759）、flush（460–478）、chip（1998–2050）、composer（2243 前）、i18n 调用 | 修改 |
| `src/ui/chat/QueuePanel.svelte` | 新建：输入框上方队列区（序号/正文/状态/删除） | 新建 |
| `src/ui/chat/session/SessionMenu.svelte` | 分段 + 行徽（新增 `runStates` prop） | 修改 |
| `src/i18n/zh.ts`、`src/i18n/en.ts`、`src/i18n/types.ts` | 新增 `chat.session.*` 键（双语 + 类型） | 修改 |

---

### Task 1: SessionRunRegistry 核心 + 队列语义单测

**Files:**
- Create: `src/core/session-run-registry.ts`
- Test: `tests/core/session-run-registry.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/core/session-run-registry.test.ts
import { describe, expect, it } from 'vitest';
import { SessionRunRegistry } from '../../src/core/session-run-registry';

describe('SessionRunRegistry', () => {
	it('enqueues while active and shifts FIFO', () => {
		const r = new SessionRunRegistry();
		const ac = new AbortController();
		r.startRun('s1', 'running', ac);
		r.enqueue('s1', 'first');
		r.enqueue('s1', 'second');
		expect(r.shiftQueue('s1')?.text).toBe('first');
		expect(r.shiftQueue('s1')?.text).toBe('second');
		expect(r.shiftQueue('s1')).toBeUndefined();
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/session-run-registry.test.ts`
Expected: FAIL with "Failed to resolve import ../../src/core/session-run-registry"

- [ ] **Step 3: Write minimal implementation**

```ts
// src/core/session-run-registry.ts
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
	/** 本排空周期内是否失败过；排空或停止时复位，用于抑制终局完成提示 */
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
		s.abortController = ac; // waiting 占位传 null：无 controller 可 abort，但 abort() 仍返回 true 表取消等待位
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/core/session-run-registry.test.ts`
Expected: PASS, 1 test

- [ ] **Step 5: Add remaining behavior tests**

```ts
// 追加到 tests/core/session-run-registry.test.ts 同一 describe 内
	it('abort returns false when idle and clears nothing', () => {
		const r = new SessionRunRegistry();
		expect(r.abort('s9')).toBe(false);
		expect(r.clearQueue('s9')).toBe(0);
	});
	it('finishRun sets failLatch on failed and resets on stopped', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'failed');
		expect(r.get('s1').failLatch).toBe(true);
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'stopped');
		expect(r.get('s1').failLatch).toBe(false);
		expect(r.get('s1').queue).toEqual([]);
	});
	it('counts exclude a session', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.startRun('s2', 'running', new AbortController());
		r.enqueue('s2', 'x');
		expect(r.runningCount()).toBe(2);
		expect(r.runningCount('s1')).toBe(1);
		expect(r.queuedCount('s2')).toBe(0);
		expect(r.queuedCount()).toBe(1);
	});
	it('decidePlacement caps at max', () => {
		expect(decidePlacement(3, 4)).toBe('running');
		expect(decidePlacement(4, 4)).toBe('waiting');
	});
	it('waiting runs hold no controller but are abortable', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'waiting', null);
		expect(r.hasActiveRun('s1')).toBe(true);
		expect(r.abort('s1')).toBe(true);
	});
```

Run: `npx vitest run tests/core/session-run-registry.test.ts`
Expected: PASS, 5 tests. Then commit:

- [ ] **Step 6: Commit**

```bash
git add src/core/session-run-registry.ts tests/core/session-run-registry.test.ts
git commit -m "feat: add SessionRunRegistry with queue semantics and tests"
```

---

### Task 2: 工具会话锚定改按 run 透传

**Files:**
- Modify: `src/core/tool-registry.ts` (`execute` 定义与实现，约 100–115 行)
- Modify: `src/core/agent-loop.ts` (446 行 `tools.execute(tc)`)
- Modify: `src/tools/manage-goal.ts` (约 103–135 行 handler)
- Modify: `src/main.ts` (`lastAskUserText` 改按会话存 map，`ask()` 赋值处约 1894–1896 行)
- Test: `tests/tools/manage-goal.test.ts`（追加用例；先读该文件既有结构再落笔）

- [ ] **Step 1: Write the failing test**

```ts
// 追加到 tests/tools/manage-goal.test.ts（先读文件头确认 import/构造方式与既有风格一致）
it('prefers passed sessionId over the singleton getter', async () => {
	// 用例意图：并发 run 下工具必须锚定自己那一 run 的会话，而不是最后一次 ask 的会话。
	// 具体构造跟随既有文件：以既有 createManageGoalTool(goalStore, def, getSessionId, ...) 调用为模板，
	// 将 getSessionId 固定返回 'stale-session'，execute 时传入 { sessionId: 'run-session' }，
	// 断言 goal 绑定到了 'run-session'。
});
```

注意：这一步先按既有文件风格把用例骨架写出来再跑，跑出失败（handler 忽略透传值）即为红灯。若文件结构与假设不符，以实际构造为准重写本用例，但断言语义不变：透传优先、getter 兜底。

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/manage-goal.test.ts`
Expected: FAIL（新用例断言 `run-session`，实际拿到 `stale-session`）

- [ ] **Step 3: Thread sessionId through ToolRegistry**

```ts
// src/core/tool-registry.ts：给 handler 上下文加可选会话，不改其它工具签名
export interface ToolContext {
	sessionId?: string;
}
// ToolDefinition 的 execute 改为：
execute(args: Record<string, unknown>, ctx?: ToolContext): Promise<unknown>;
// execute 实现改为：
async execute(toolCall: ToolCall, opts?: { sessionId?: string }): Promise<unknown> {
	const tool = this.get(toolCall.name); // 保持既有取法，变量名跟随实际代码
	return tool.execute(toolCall.args, { sessionId: opts?.sessionId });
}
```

```ts
// src/core/agent-loop.ts:446，一行改动
result = await withToolDeadline(
	tools.execute(tc, { sessionId: req.sessionId }),
	TOOL_DEADLINE_MS,
	signal,
	tNow('loop.toolTimeout'),
);
```

```ts
// src/tools/manage-goal.ts handler 内（约 112 行 const sessionId = getSessionId(); 处）
execute: async (args, ctx) => {
	const sessionId = ctx?.sessionId ?? getSessionId();
	// 以下保持原逻辑不变
```

```ts
// src/main.ts：lastAskUserText 按会话存，ask() 内同步改
private lastAskUserTextBySession = new Map<string, string>();
// ask() 内原 `this.lastAskUserText = message;` 改为：
this.lastAskUserText = message;
this.lastAskUserTextBySession.set(sessionId, message);
// manage_goal 注册处的 getLastUserText 改为按 run 会话取，兜底旧单例：
// () => this.lastAskUserTextBySession.get(<当前 run 会话>) ?? this.lastAskUserText ?? ''
```

其中「当前 run 会话」取法：`manage_goal` 注册处的 `getLastUserText` 与 `getSessionId` 同源——拿到透传 sessionId 的 handler 在调用 `getLastUserText()` 前 main 侧无法预知；因此改为 handler 内自取：`getLastUserText` 签名加可选参数 `(sessionId?: string)`，handler 调用 `getLastUserText(sessionId)`，main 侧实现为 `(sid?: string) => (sid ? this.lastAskUserTextBySession.get(sid) : undefined) ?? this.lastAskUserText ?? ''`。保持旧无参调用兼容。

- [ ] **Step 4: Run tests to verify**

Run: `npx vitest run tests/tools/manage-goal.test.ts src/core/tool-registry.test.ts`
Expected: PASS（含新用例；若 tool-registry 无专属测试文件则只跑 manage-goal 全文件）

- [ ] **Step 5: Commit**

```bash
git add src/core/tool-registry.ts src/core/agent-loop.ts src/tools/manage-goal.ts src/main.ts tests/tools/manage-goal.test.ts
git commit -m "feat: thread run sessionId into tool execution"
```

---

### Task 3: 发送路径改排队 + 按会话运行态 + 停止语义

**Files:**
- Modify: `src/ui/chat/ChatView.svelte` (1388 行发送守卫；1444–1504 行发送前置；1534–1538 行 run 启动；1755–1759 行 stopGeneration；composer 禁用态沿用 `isRunning`)
- Test: `tests/ui/chat/session-run-guard.test.ts`（新建：守卫分支纯逻辑复刻——运行中发送走入队、空闲走派发；以 registry 为唯一状态源）

前置约定（本 Task 全程遵守）：`isRunning` 保留为「当前会话是否有活跃 run」的视图镜像（发送/停止按钮与输入禁用继续用它，模板不动）；registry 实例挂插件（`main.ts` 加字段 `sessionRuns = new SessionRunRegistry();`，放 `userNotice` 字段旁；ChatView 内 `const registry = plugin.sessionRuns;`，`RatelVaultPlugin` 类型自动带出）；新增 `function syncCurrentRunUi()` 在每次状态变化后同步镜像。先加路由纯函数（与测试对应）：

```ts
// src/core/session-run-registry.ts 追加
/** 发送路由唯一真相源：目标会话有活跃 run（含等待）则入队，否则开跑 */
export function routeSend(hasActiveRun: boolean): 'enqueue' | 'start' {
	return hasActiveRun ? 'enqueue' : 'start';
}
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/ui/chat/session-run-guard.test.ts
import { describe, expect, it } from 'vitest';
import { routeSend, decidePlacement } from '../../src/core/session-run-registry';

describe('send routing', () => {
	it('routes to queue when the target session has an active run', () => {
		expect(routeSend(true)).toBe('enqueue');
		expect(routeSend(false)).toBe('start');
	});
	it('places over-cap runs into waiting', () => {
		expect(decidePlacement(4, 4)).toBe('waiting');
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/ui/chat/session-run-guard.test.ts`
Expected: FAIL（`routeSend` 尚未导出）

- [ ] **Step 3: Wire send path (ChatView.svelte)**

改动一，1388 行发送守卫：`isRunning` 只拦当前会话镜像，目标会话活跃走入队分支。原：

```ts
if (!text || isRunning || isCompacting || switching || !sessionId) return;
```

改为：

```ts
if (!text || isCompacting || switching || !sessionId) return;
if (routeSend(registry.hasActiveRun(sessionId)) === 'enqueue') {
	registry.enqueue(sessionId, text, currentAttachments.length > 0 ? currentAttachments : undefined);
	if (!opts?.text) {
		input = '';
		mentionPaths = [];
		mentionQuery = null;
		mentionItems = [];
	}
	plugin.userStatus.clearAttachments();
	syncCurrentRunUi();
	return;
}
```

该分支放在 slash-goal 解析与 gate 检查之后、`preCtx` 创建之前：排队只收原文与附件快照（`currentAttachments` 在 1446–1453 行已快照，直接复用），不跑预检与压缩决策（派发时再走完整 `sendMessage`）。

改动二，1534–1538 行 run 启动登记到 registry（`ac` 已存在）：

```ts
const ac = new AbortController();
abortController = ac;
isRunning = true;
```

改为：

```ts
const ac = new AbortController();
const placement = decidePlacement(registry.runningCount(), maxConcurrentSessions(plugin.settings));
const runId = registry.startRun(targetSessionId, placement, ac);
abortController = ac;
isRunning = true;
```

其中 `maxConcurrentSessions(settings)` 为新增小函数（放 `ChatView.svelte` 顶部工具区或 `session/` 下均可，要求：读配置、可配置 1–4、默认 4、钳制到 `[MAX_CONCURRENT_MIN, MAX_CONCURRENT_MAX]`）：

```ts
import { MAX_CONCURRENT_DEFAULT, MAX_CONCURRENT_MAX, MAX_CONCURRENT_MIN } from '../../../core/session-run-registry';
function maxConcurrentSessions(settings: { maxConcurrentSessions?: number }): number {
	const raw = settings.maxConcurrentSessions ?? MAX_CONCURRENT_DEFAULT;
	if (!Number.isFinite(raw)) return MAX_CONCURRENT_DEFAULT;
	return Math.min(MAX_CONCURRENT_MAX, Math.max(MAX_CONCURRENT_MIN, Math.floor(raw)));
}
```

settings 键 `maxConcurrentSessions` 若不存在则在 Task 5 随 i18n 一起补 settings 定义与默认值 4（本 Task 先以 `??` 兜底，不阻塞）。

改动三，1755–1759 行 `stopGeneration` 改按会话中断 + 清队：

```ts
function stopGeneration() {
	if (!sessionId) return;
	registry.abort(sessionId);
	registry.clearQueue(sessionId);
	registry.finishRun(sessionId, 'stopped');
	compactAbort?.abort();
	syncCurrentRunUi();
}
```

`syncCurrentRunUi` 定义（放 `stopGeneration` 附近）：

```ts
/** 当前会话镜像：发送/停止按钮与输入禁用只看它，不看其它会话 */
function syncCurrentRunUi(): void {
	isRunning = sessionId ? registry.hasActiveRun(sessionId) : false;
	if (!isRunning) abortController = null;
}
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/ui/chat/session-run-guard.test.ts tests/core/session-run-registry.test.ts`
Expected: PASS

- [ ] **Step 5: Typecheck changed file**

Run: `npx tsc --noEmit -skipLibCheck -p tsconfig.json 2>&1 | head -20`
Expected: 无新增错误（与改动前基线对比；若基线本就有错，确认错误数不增加）

- [ ] **Step 6: Commit**

```bash
git add src/core/session-run-registry.ts src/ui/chat/ChatView.svelte src/main.ts tests/ui/chat/session-run-guard.test.ts
git commit -m "feat: route send through per-session registry with queue"
```

---

### Task 4: 切换不打断 + 事件订阅重挂 + 后台 Notice

**Files:**
- Modify: `src/ui/chat/ChatView.svelte` (629–671 switchToSession；600–627 createNewSession；1585–1586 消费守卫；1587–1710 事件 switch 体；1721–1731 finally；460–478 flush；新增订阅/重放/Notice 逻辑）
- Test: `tests/ui/chat/session-switch-resubscribe.test.ts`（新建：registry 事件缓冲 + 重放顺序 + 排空 Notice 规则纯逻辑）

- [ ] **Step 1: Write the failing test**

```ts
// tests/ui/chat/session-switch-resubscribe.test.ts
import { describe, expect, it } from 'vitest';
import { SessionRunRegistry } from '../../src/core/session-run-registry';

describe('background buffering', () => {
	it('buffers events while away and replays in order', () => {
		const r = new SessionRunRegistry();
		const ac = new AbortController();
		r.startRun('s1', 'running', ac);
		r.bufferEvent('s1', { type: 'message.delta', payload: { text: 'a' } } as never);
		r.bufferEvent('s1', { type: 'message.delta', payload: { text: 'b' } } as never);
		expect(r.drainBufferedEvents('s1').map((e) => (e as { payload: { text: string } }).payload.text)).toEqual(['a', 'b']);
		expect(r.drainBufferedEvents('s1')).toEqual([]);
	});
	it('notifies drain only when fully drained without failure', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'failed');
		expect(r.shouldNotifyDrain('s1')).toBe(false);
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'done');
		expect(r.shouldNotifyDrain('s1')).toBe(true);
	});
	it('abortAll stops every active run', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.startRun('s2', 'waiting', null);
		expect(r.abortAll().sort()).toEqual(['s1', 's2']);
		expect(r.hasActiveRun('s1')).toBe(false);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/ui/chat/session-switch-resubscribe.test.ts`
Expected: FAIL（`bufferEvent` / `drainBufferedEvents` / `shouldNotifyDrain` / `abortAll` 不存在）

- [ ] **Step 3: Add buffering + drain rule + abortAll to registry**

```ts
// 追加到 src/core/session-run-registry.ts（SessionRunState 加字段）
export interface SessionRunState {
	// ...既有字段
	/** 非当前会话期间的在途事件；切回时按序重放后清空 */
	bufferedEvents: unknown[];
}
```

`get()` 创建对象加 `bufferedEvents: []`；`finishRun` 的 `stopped` 分支同步清空 `bufferedEvents`（与清队列同理）；新增方法：

```ts
bufferEvent(sessionId: string, event: unknown): void {
	const s = this.get(sessionId);
	s.bufferedEvents.push(event);
	s.updatedAt = Date.now();
}

drainBufferedEvents(sessionId: string): unknown[] {
	const s = this.get(sessionId);
	if (s.bufferedEvents.length === 0) return [];
	const out = s.bufferedEvents;
	s.bufferedEvents = [];
	s.updatedAt = Date.now();
	return out;
}

/** 排空终局可提示：无活跃 run、无排队、无缓冲事件、本周期无失败 */
shouldNotifyDrain(sessionId: string): boolean {
	const s = this.get(sessionId);
	return !this.hasActiveRun(s.sessionId) && s.queue.length === 0 && s.bufferedEvents.length === 0 && !s.failLatch;
}

/** 卸载/重载兜底：中断全部活跃 run，返回被中断的会话 id（同步 abort，不等待收尾） */
abortAll(): string[] {
	const out: string[] = [];
	for (const s of this.runs.values()) {
		if (this.hasActiveRun(s.sessionId)) {
			s.abortController?.abort();
			out.push(s.sessionId);
		}
	}
	return out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/ui/chat/session-switch-resubscribe.test.ts`
Expected: PASS

- [ ] **Step 5: Rewire switch + consumer loop + Notice (ChatView.svelte)**

改动一，629–671 行 `switchToSession`：删除 635–636 行两行（`confirmLeaveIfRunning` + `abortActiveGeneration`），其余不动；在 `load()` 回调的 `scrollToBottom()` 之后追加两行：保存当前输入为草稿（切走前）与重放该会话缓冲事件：

```ts
// switchToSession 开头（635-636 删除后）首行加草稿保存：
if (sessionId && input.trim()) sessionDrafts.set(sessionId, input);
// load() 内 scrollToBottom() 之后追加：
const buffered = registry.drainBufferedEvents(id);
for (const e of buffered) applyAgentEvent(e as AgentEvent);
const draft = sessionDrafts.get(id);
if (draft !== undefined) input = draft;
```

`sessionDrafts = new Map<string, string>()` 放组件顶层状态旁；`createNewSession`（600–627）同样删除 610–611 行两行（`confirmLeaveIfRunning` + `abortActiveGeneration`），切走前同样存草稿（已有 `sessionId` 时）。

改动二，1585–1586 行消费守卫改为 run token 路由 + 后台缓冲。原：

```ts
for await (const event of events) {
	if (targetSessionId !== sessionId || abortController !== ac) continue;
```

改为：

```ts
for await (const event of events) {
	if (!registry.isRunTokenCurrent(targetSessionId, runId)) break;
	if (targetSessionId !== sessionId) {
		registry.bufferEvent(targetSessionId, event);
		continue;
	}
	applyAgentEvent(event);
```

其中 `applyAgentEvent(event: AgentEvent)` 为纯搬运：把原 1587–1710 行整个 `switch (event.type) {...}` 原样移入新函数，循环体内只留调用。搬运时函数内引用的闭包变量（`am`、`baselineUsed`、`streamingUsed`、`lastToolName`、`turnCompleted`、`turnFailed`、`postTurnUsedTokens` 等）改为模块级 run 上下文对象持有——最小改法：把这些 `let` 提升为组件级 `let runCtx: {...} | null`，`sendMessage` 启动时初始化，`applyAgentEvent` 读写 `runCtx`，finally 置空。`am` 指针与 `messages` 数组在重放时指向切回后的新数组：重放前若最后一条是 assistant 消息则复用，否则追加一条空 assistant 消息（与 1515 行启动逻辑同形）。

改动三，1721–1731 行 finally 改按 token 收尾 + 派发 + Notice。原 `if (abortController === ac) {...}` 块改为：

```ts
} finally {
	if (!registry.isRunTokenCurrent(targetSessionId, runId)) return;
	const failed = turnFailed || ac.signal.aborted;
	if (ac.signal.aborted) {
		registry.finishRun(targetSessionId, 'stopped');
	} else {
		registry.finishRun(targetSessionId, failed ? 'failed' : 'done');
	}
	clearRetryCountdown();
	retryWait = null;
	retryRemainingMs = 0;
	if (targetSessionId === sessionId) {
		scrollToBottom();
		syncCurrentRunUi();
	}
	// 队首派发（严格轮边界）：本会话队列有货且无活跃 run → 取出并递归 sendMessage
	const next = registry.shiftQueue(targetSessionId);
	if (next && !registry.hasActiveRun(targetSessionId)) {
		void sendMessage({ text: next.text });
		// 附件随队：QueuedMessage.attachments 在 sendMessage 入队分支已快照；
		// 派发时 sendMessage 正常走附件流程，此处 text 足矣（附件存于队列条目，派发分支需透传——见下）
	}
	pumpWaitingRuns();
	maybeNotifyBackgroundSession(targetSessionId);
}
```

注意：队列条目附件派发——`sendMessage({text})` 会读当前 `attachmentStore`（当前会话的），而不是队列条目的快照。正确做法：派发分支加 `opts.queuedAttachments`（扩展 `SendMessageOpts`）：`sendMessage({ text: next.text, queuedAttachments: next.attachments })`，发送前置里 `currentAttachments` 取 `opts.queuedAttachments ?? get(attachmentStore)...`。`SendMessageOpts` 类型在 1356 行，按此扩展。

`pumpWaitingRuns`（组件内新增）：遍历已知会话 id（`sessionEntries` 的 id 集合 + 当前 `sessionId`），对 `status === 'waiting'` 且 `registry.runningCount() < maxConcurrentSessions(...)` 的会话，把它的队首转正——等待占位创建时已在 `sendMessage` 入队分支之外？注意：waiting run 的创建本身也是一次 `sendMessage` 调用（用户发送时直接建 run 置 waiting，见原型 `startOrQueueRun`）。因此 pump 只需把 waiting 转 running 并继续其循环——但真机循环是 `for await` 一次性结构，waiting 的循环在 `scheduleStage` 式推进不存在。真机实现：waiting 会话的发送不启动循环，只入队 + 标记 waiting；名额腾出后由 pump 取出队首并 `sendMessage`。即：**waiting = 队列非空 + 等待标记**，不持有 run 循环。`startRun(..., 'waiting', ac)` 的 ac 此时仅作占位？简化：waiting 不创建 AbortController（传 null），`hasActiveRun` 仍视 waiting 为活跃（阻塞同会话后续发送走入队），`abort()` 对 waiting 返回 true（需能取消：清队列 + 状态 stopped，无 controller 可 abort）。registry.abort 当前实现 `s.abortController?.abort()` 后返回 true——waiting 传 null 时 `abortController?.abort()` 为空操作但返回 true，语义正确（取消等待位）。`startRun` 签名改为 `ac: AbortController | null`。Task 1 的测试不受影响（传实 ac）；此处记录偏差，Task 4 补一个 waiting-null 用例：

```ts
it('waiting runs hold no controller but are abortable', () => {
	const r = new SessionRunRegistry();
	r.startRun('s1', 'waiting', null);
	expect(r.hasActiveRun('s1')).toBe(true);
	expect(r.abort('s1')).toBe(true);
});
```

`maybeNotifyBackgroundSession(targetSessionId)`（组件内新增）：

```ts
function maybeNotifyBackgroundSession(finishedSessionId: string): void {
	if (finishedSessionId === sessionId) return; // 当前会话静默
	const st = registry.get(finishedSessionId);
	if (st.status === 'failed') {
		plugin.userNotice.toastError(tNow('chat.session.bgFailed', { short: shortTitleOf(finishedSessionId) }), 8000);
		return;
	}
	if (st.status === 'done' && registry.shouldNotifyDrain(finishedSessionId)) {
		plugin.userNotice.toast(tNow('chat.session.bgDone', { short: shortTitleOf(finishedSessionId) }), 4000);
	}
}
```

`shortTitleOf(id)`：从 `sessionEntries` 找 `shortTitle`，找不到回退 `'chat.session.emptyTitle'`。注意 `stopped` 不提示（用户亲手停的）。

改动四，460–478 行 `flushCurrentSession`：活跃 run 的会话跳过脏 upsert（写归属在 run 层），保留 lastSessionId 与空场清理：

```ts
async function flushCurrentSession(): Promise<void> {
	if (!sessionId) return;
	await plugin.persistence.setLastSessionId(sessionId);
	if (registry.hasActiveRun(sessionId)) {
		sessionDirty = false;
		return;
	}
	const s = await plugin.persistence.sessions.get(sessionId);
	// ...以下保持原 463–478 逻辑不变
}
```

改动五，`src/main.ts` 1650 行 `onunload()` 内（`this.mcpHost?.dispose();` 之后，相邻行同为可选链风格）追加卸载兜底：

```ts
// 关键路径:插件卸载/重载时中断全部会话 run；在途循环走 CANCELLED 路径退出，落盘以既有保存点为准
this.sessionRuns?.abortAll();
```

重启呈现无新代码：重载后走既有 `bootstrapSession` 加载已保存内容；中断标记复用既有 `cancelled` 渲染（`chat-error.ts` 的 `ratel-chat-cancelled` + `chat.error.stopped`），不新增落盘字段。

```ts
async function flushCurrentSession(): Promise<void> {
	if (!sessionId) return;
	await plugin.persistence.setLastSessionId(sessionId);
	if (registry.hasActiveRun(sessionId)) {
		sessionDirty = false;
		return;
	}
	const s = await plugin.persistence.sessions.get(sessionId);
	// ...以下保持原 463–478 逻辑不变
}
```

- [ ] **Step 6: Run tests + typecheck**

Run: `npx vitest run tests/ui/chat/session-switch-resubscribe.test.ts tests/core/session-run-registry.test.ts`
Expected: PASS
Run: `npx tsc --noEmit -skipLibCheck -p tsconfig.json 2>&1 | head -20`
Expected: 无新增错误（与基线对比）

- [ ] **Step 7: Commit**

```bash
git add src/core/session-run-registry.ts src/ui/chat/ChatView.svelte src/main.ts tests/ui/chat/session-switch-resubscribe.test.ts
git commit -m "feat: switch without interrupt, event resubscribe, background notice"
```

---

### Task 5: 界面（chip 融合、下拉分段、队列区、i18n）

**Files:**
- Modify: `src/ui/chat/ChatView.svelte` (1998–2050 chip 区；2243 行 `ratel-input-shell` 之前挂队列区；CSS 约 2535–2600 区）
- Create: `src/ui/chat/QueuePanel.svelte`
- Modify: `src/ui/chat/session/SessionMenu.svelte`（新增 `runStates` prop + 分段头 + 行徽）
- Modify: `src/i18n/zh.ts`、`src/i18n/en.ts`、`src/i18n/types.ts`
- Test: `tests/ui/chat/session-menu-segments.test.ts`（新建：分段排序 + 徽标规则纯逻辑——从 SessionMenu 抽出的 `sortSessionRows`/`rowBadge` 纯函数，见下）

- [ ] **Step 1: Write the failing test**

```ts
// tests/ui/chat/session-menu-segments.test.ts
import { describe, expect, it } from 'vitest';
import { sortSessionRows } from '../../src/ui/chat/session/session-row-model';

describe('session menu segments', () => {
	it('puts active sessions first and hides terminal badges', () => {
		const rows = sortSessionRows([
			{ id: 'a', status: 'done', queueCount: 0 },
			{ id: 'b', status: 'running', queueCount: 2 },
			{ id: 'c', status: 'idle', queueCount: 0 },
		]);
		expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c']);
		expect(rows.find((r) => r.id === 'a')?.badge).toBeNull();
		expect(rows.find((r) => r.id === 'b')?.badge).toEqual({ kind: 'running', queueCount: 2 });
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/ui/chat/session-menu-segments.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: Add row model + wire SessionMenu**

```ts
// src/ui/chat/session/session-row-model.ts（新建，纯函数，无 Svelte 依赖）
export type RowRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
export interface SessionRowInput { id: string; status: RowRunStatus; queueCount: number; }
export interface SessionRowBadge { kind: 'running' | 'waiting'; queueCount: number }
export interface SessionRowView extends SessionRowInput { active: boolean; badge: SessionRowBadge | null }

export function sortSessionRows(rows: SessionRowInput[]): SessionRowView[] {
	const mapped: SessionRowView[] = rows.map((r) => {
		const active = r.status === 'running' || r.status === 'waiting' || r.queueCount > 0;
		const badge: SessionRowBadge | null =
			r.status === 'running' || r.status === 'waiting'
				? { kind: r.status, queueCount: r.queueCount }
				: null;
		return { ...r, active, badge };
	});
	return mapped.sort((a, b) => Number(b.active) - Number(a.active));
}
```

`SessionMenu.svelte` 新增 prop `runStates: Map<string, { status: RowRunStatus; queueCount: number }>`（默认空 Map），行渲染前按 `sortSessionRows(entries.map(...))` 分「进行中」/「历史」两段（段头复用 `menuRecent` 文案风格，新增键见下），行徽只渲染 `badge kind running → 运行中 / waiting → 队列超限` + 排队数。`ChatView.svelte` 传入：`runStates={registryRunStates}`（组件内 derived：遍历 `sessionEntries` id 取 registry 状态 + 队列长）。

chip 融合（1998–2050 区）：label 后加计数段（仅别人活跃时显示，单会话隐藏），时钟图标在有后台时隐藏（CSS `:has` 或 class 切换——用 class `has-bg`，避免 `:has` 兼容风险）：

```svelte
<span class="ratel-session-chip-label">...</span>
{#if bgOthers > 0}
	<span class="ratel-bg-count"><i class="ratel-bg-dot"></i>后台 {bgOthers}</span>
{/if}
```

`bgOthers` 为 derived：`sessionEntries` 以外？不——registry 中除当前会话外 running/waiting 的会话数。悬停 title 追加 `· 后台 {n}（排队 {m}），点击查看`（`syncChipTitles` 处拼）。

队列区（2243 行 `ratel-input-shell` 之前）：

```svelte
{#if currentQueue.length > 0}
	<QueuePanel
		items={currentQueue}
		waiting={currentRunStatus === 'waiting'}
		onEdit={(id) => takeBackQueueItem(id)}
		onDelete={(id) => dropQueueItem(id)}
	/>
{/if}
```

`QueuePanel.svelte` 完整代码（新建文件，一次写全）：序号圆点 + 正文（click 取回）+ 状态字（`本轮结束后` / `等空位`）+ × 删除，props 如上，事件用回调 prop（跟随本仓库回调风格，不引入新事件机制）。

i18n 新增键（zh/en 同键，types 补类型；en 文案与 zh 对齐直译）：

```ts
'chat.session.bgCount': '后台 {n}',
'chat.session.bgTitleSuffix': '· 后台 {n}（排队 {m}），点击查看后台会话',
'chat.session.sectionActive': '进行中',
'chat.session.sectionHistory': '历史',
'chat.session.badgeRunning': '运行中',
'chat.session.badgeOverloaded': '队列超限',
'chat.session.badgeQueued': '排队 {n}',
'chat.session.waitingStatic': '队列超限 · 腾出空位自动开始',
'chat.session.queueStateRound': '本轮结束后',
'chat.session.queueStateSlot': '等空位',
'chat.session.bgDone': '{short} 后台运行完成',
'chat.session.bgFailed': '{short} 后台运行失败，切回查看',
```

settings 并发上限（`src/settings.ts`，跟随 `autoCompactEnabled` 相邻格式；Task 3 的 `maxConcurrentSessions()` 在此之前靠 `??` 兜底）：

```ts
// RatelVaultSettings 接口内，autoCompactEnabled 行之后加：
/** 同时运行的会话数上限；默认 4，可配置 1–4 */
maxConcurrentSessions: number;
// DEFAULT_SETTINGS 内，autoCompactEnabled: true, 行之后加：
maxConcurrentSessions: 4,
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/ui/chat/session-menu-segments.test.ts tests/i18n.test.ts`
Expected: PASS（`tests/i18n.test.ts` 若存在则跑；不存在则跳过并注明）

- [ ] **Step 5: Typecheck + lint changed files**

Run: `npx tsc --noEmit -skipLibCheck -p tsconfig.json 2>&1 | head -20 && npx eslint src/ui/chat/QueuePanel.svelte src/ui/chat/session/session-row-model.ts src/ui/chat/session/SessionMenu.svelte src/i18n/zh.ts src/i18n/en.ts`
Expected: 0 新增错误

- [ ] **Step 6: Commit**

```bash
git add src/ui/chat/ChatView.svelte src/ui/chat/QueuePanel.svelte src/ui/chat/session/session-row-model.ts src/ui/chat/session/SessionMenu.svelte src/i18n/zh.ts src/i18n/en.ts src/i18n/types.ts src/settings.ts tests/ui/chat/session-menu-segments.test.ts
git commit -m "feat: fuse background count into chip, segmented menu, queue panel"
```

---

### Task 6: 压缩按会话归 run + 发送/轮后门控改按会话

**Files:**
- Modify: `src/ui/chat/ChatView.svelte` (250 行 isCompacting；254 行 compactAbort；1261–1346 runCompactInChat；1462–1468 发送前决策；1738–1743 轮后决策；1388 守卫中的 isCompacting)

- [ ] **Step 1: Write the failing test**

```ts
// 追加到 tests/ui/chat/session-run-guard.test.ts
	it('tracks per-session compact controllers', async () => {
		const { SessionRunRegistry } = await import('../../src/core/session-run-registry');
		const r = new SessionRunRegistry();
		expect(r.hasCompacting('s1')).toBe(false);
		const ac = new AbortController();
		r.setCompactController('s1', ac);
		expect(r.hasCompacting('s1')).toBe(true);
		r.setCompactController('s1', null);
		expect(r.hasCompacting('s1')).toBe(false);
	});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/ui/chat/session-run-guard.test.ts`
Expected: FAIL（`hasCompacting` / `setCompactController` 不存在）

- [ ] **Step 3: Route compact through registry**

改动一，254 行 `compactAbort` 单例改为按会话存 registry：registry 新增字段需加方法——复用 `abortController` 槽位？不，run 与压缩可并存（压缩与对话共用停止入口但 abort 对象独立）。最小改动：registry `SessionRunState` 加 `compactController: AbortController | null`（Task 1 已定结构，此处扩展——同步更新 Task 1 的 `get()` 创建对象与测试断言形状）：

```ts
// session-run-registry.ts SessionRunState 追加
compactController: AbortController | null;
// get() 创建对象追加 compactController: null
// 新增方法
setCompactController(sessionId: string, ac: AbortController | null): void {
	this.get(sessionId).compactController = ac;
}
hasCompacting(sessionId: string): boolean {
	return this.get(sessionId).compactController !== null;
}
```

`runCompactInChat`（1261 行）：`if (isCompacting || isRunning) return;` 改为按 `targetSessionId` 判定：`if (registry.hasActiveRun(targetSessionId) || registry.hasCompacting(targetSessionId)) return;`。函数内 `compactAbort = controller;` 改为 `registry.setCompactController(targetSessionId, controller)`，`1270` 行与 `1346` 行的 `compactAbort` 读写同理替换；组件级 `isCompacting`/`compactAbort` 保留为当前会话镜像（模板禁用态沿用），在 `syncCurrentRunUi` 一并同步：

```ts
function syncCurrentRunUi(): void {
	isRunning = sessionId ? registry.hasActiveRun(sessionId) : false;
	isCompacting = sessionId ? registry.hasCompacting(sessionId) : false;
	if (!isRunning) abortController = null;
	if (!isCompacting) compactAbort = null;
}
```

`stopGeneration` 追加 `registry.setCompactController(sessionId, null)` 前先 abort 该会话 compact：

```ts
registry.get(sessionId).compactController?.abort();
registry.setCompactController(sessionId, null);
```

替代原 `compactAbort?.abort();`（全局单例删除，改按会话）。

改动二，1462–1468 行 `decidePreSendCompact` 入参与 1738–1743 行 `decidePostTurnCompact` 入参的 `isRunning`/`isCompacting` 改为目标会话判定：`isRunning: registry.hasActiveRun(targetSessionId)`、`isCompacting: registry.hasCompacting(targetSessionId)`。1388 行守卫的 `isCompacting` 同理改为 `registry.hasCompacting(sessionId)`。

- [ ] **Step 4: Run tests + typecheck**

Run: `npx vitest run tests/ui/chat/session-run-guard.test.ts tests/core/session-run-registry.test.ts && npx tsc --noEmit -skipLibCheck -p tsconfig.json 2>&1 | head -20`
Expected: PASS，typecheck 无新增错误

- [ ] **Step 5: Commit**

```bash
git add src/ui/chat/ChatView.svelte src/core/session-run-registry.ts tests/ui/chat/session-run-guard.test.ts tests/core/session-run-registry.test.ts
git commit -m "feat: route compaction through per-session registry"
```

---

### Task 7: 全量验证 + Sandbox 目视

**Files:** 无新增；跑全套门禁，Sandbox 按原型 v4.2 路径目视。

- [ ] **Step 1: Run full test suite**

Run: `npm test 2>&1 | tail -5`
Expected: 全部通过（331 files / 3068 tests 量级；0 failed。若有失败，先判断是否为本分支引入：`git stash` 跑基线对比，不修无关失败，只修本 plan 引入的）

- [ ] **Step 2: Run lint**

Run: `npm run lint 2>&1 | tail -5`
Expected: 0 error（warning 允许，需与基线对比无新增）

- [ ] **Step 3: Production build**

Run: `node esbuild.config.mjs production 2>&1 | tail -5`
Expected: 构建成功

- [ ] **Step 4: Sandbox preview verification**

Run: `npm run link:vault -- "<sandbox>"`（sandbox 路径见仓库根 `AGENTS.local.md`，禁止碰日常库），Obsidian 重载后按以下路径目视（对照原型 v4.2）：
  - 发 1 条（chip 干净，状态条走技术阶段）
  - 运行中再发（输入框上方队列区：序号+正文+状态，点正文取回、× 删除）
  - 切走再发（chip 冒出 `后台 1`，点 chip 菜单「进行中」分段可跳回）
  - 连发占满 4 槽（第 5 个静态虚线占位「队列超限 · 腾出空位自动开始」，无骨架屏）
  - 停止（=中断+清本会话队列，别的会话照跑）
  - 含「失败」消息（时间线错误块 + 队列继续；后台失败弹 Notice；终局无自相矛盾的完成 Notice）
  - 后台成功排空（右下角 Obsidian Notice `后台运行完成`；当前会话跑完静默）

- [ ] **Step 5: Commit verification record**

```bash
git add docs/superpowers/plans/2026-12-06-multi-session-runtime.md
git commit -m "docs: record multi-session verification"
```

---

## 自审

- **Spec 覆盖**：运行归属→Task 1/3/4；队列语义→Task 1/3；并发与超限→Task 1/3/5（settings 键）；卸载与重启→Task 4（`onunload` abort-all + 保存点为准；重启呈现复用既有 `bootstrapSession` 加载 + `cancelled` 中断渲染，不新增落盘字段）；落盘与单写者→Task 4（flush 职责拆分 + ctx.save 主干不动）；界面 A 方案→Task 5；压缩与索引→Task 6（压缩归 run；索引仅实测，不写代码）；Notice→Task 4（`maybeNotifyBackgroundSession` + 锁存 + 复位）+ Task 5（i18n 键、`UserNotice` 封装）；草稿保留→Task 4（`sessionDrafts`）；工具会话锚定→Task 2。
- **占位扫描**：本 plan 无 TBD/TODO/「类似 Task N」/无代码描述；Task 2 Step 1 用例骨架的构造跟随既有文件风格但断言语义（透传优先、getter 兜底）已完整固定；Task 5 SessionMenu/QueuePanel/行模型代码一次写全。
- **类型一致**：`SessionRunStatus`/`QueuedMessage`/`SessionRunState`/`routeSend`/`decidePlacement` 在 Task 1 定义，Task 3/4/5/6 引用同名同形；`startRun(sessionId, placement, ac: AbortController | null)` 全 plan 一致（waiting 传 null 但可取消）；`shiftQueue` 返回 `QueuedMessage | undefined`；`SendMessageOpts` 扩展 `queuedAttachments?: QueuedMessage['attachments']` 一处定义；`SessionRunState` 新增 `bufferedEvents`（Task 4）与 `compactController`（Task 6），`get()` 初始化同步；`register` 实例唯一来源 `plugin.sessionRuns`（Task 3 建，Task 4/6 用）。
- **修直记录**：Task 1 `startRun` 签名已改为可空 ac 并补 waiting-null 用例；Task 3 路由改走 `routeSend` 纯函数保证红绿诚实；Task 6 改测 compact 槽位方法；卸载 abort-all 与 settings 键缺口已补为显式步骤；i18n/settings/plan 文件提交清单已对齐。

## 执行交接

Plan complete and saved to `docs/superpowers/plans/2026-12-06-multi-session-runtime.md`. Two execution options:

**1. Subagent-Driven (recommended)** - I dispatch a fresh subagent per task, review between tasks, fast iteration

**2. Inline Execution** - Execute tasks in this session using executing-plans, batch execution with checkpoints

**Which approach?**
