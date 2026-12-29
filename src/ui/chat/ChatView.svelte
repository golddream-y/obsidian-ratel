<script lang="ts">
	/**
	 * @file src/ui/chat/ChatView.svelte
	 * @description Chat 编排层 — 状态持有 + 事件循环 + 子组件编排(~200 行)
	 * @module ui/chat/ChatView
	 * @depends main, ./message-stream/MessageList, ../status/StatusLine, ../status/StatusDrawer,
	 *          ./input/SlashMenu, ./input/MentionMenu, ./input/MentionStrip, ./input/AttachmentStrip,
	 *          ../tokens/token-estimator
	 * 设计:Conversation-first — Header(brand+model chip) → Messages → composer(Strip→Drawer→input)
	 */
	import type RatelVaultPlugin from '../../main';
	import { get } from 'svelte/store';
	import { onMount, onDestroy, tick } from 'svelte';
	import StatusLine from '../status/StatusLine.svelte';
	import StatusDrawer from '../status/StatusDrawer.svelte';
	import SlashMenu from './input/SlashMenu.svelte';
	import MentionMenu from './input/MentionMenu.svelte';
	import MentionStrip from './input/MentionStrip.svelte';
	import AttachmentStrip from './input/AttachmentStrip.svelte';
	import MessageList from './message-stream/MessageList.svelte';
	import type { Message } from './message-stream/types';
	import { newMessageId } from './message-stream/new-message-id';
	import { createDiscoveryTurn, projectDiscoveryTurn } from './message-stream/discovery-turn';
	import { hydrateSessionMessages } from './message-stream/hydrate-session-messages';
	import type { AttachmentRef, LlmRetryWait } from '../../ports/llm';
	import { latestCiteSearchResults } from './latest-cite-search';
	import ChatNavRail from './nav/ChatNavRail.svelte';
	import {
		CHAT_NAV_TICK_CAP,
		extractUserAnchors,
		needsRail,
		thinAnchors,
		thumbRatio,
	} from './nav/chat-nav-rail';
	import SessionMenu from './session/SessionMenu.svelte';
	import QueuePanel from './QueuePanel.svelte';
	import { toPendingAttachments } from './session/queue-takeback';
	import ChatProfileMenu from './ChatProfileMenu.svelte';
	import { activateChatProfile } from './activate-chat-profile';
	import { openRatelVaultSettingsTab } from './open-ratel-settings-tab';
	import { sessionHasContent } from './session/session-content';
	import {
		SESSION_ENTER_MS,
		SESSION_EXIT_MS,
		loadingPadMs,
		prefersReducedMotion,
	} from './session/session-transition';
	import {
		deriveShortTitle,
		fallbackSessionTitle,
		generateSessionTitles,
		isFallbackDerivedTitle,
		normalizeTitlePair,
	} from './session/session-title';
	import { showSessionRenameModal } from './session/session-rename-modal';
	import type { AtlasLocations,SessionIndexEntry } from '../../ports/persistence';
	import { t, tNow, type StringKey } from '../../i18n';
	import type { ToolPermissionLevel } from '../../core/tool-permissions';
	import {
		appendText,
		appendThink,
		appendToolCall,
		attachToolResult,
		markToolFailed,
	} from './message-stream/segment-appender';
	import { composerEnterSends, filterSlashMenu, matchLeadingSkill, parseSlashGoalInput, skillInvokeTexts, slashSelectionLandsInInput, splitLeadingSlashCommand, type SlashMenuItem } from './input/slash-commands';
	import {
		extractMentions,
		formatMentionToken,
		isSafeVaultMentionPath,
		isPastedAbsoluteFsPath,
		parseActiveMentionQuery,
		parsePastedVaultLink,
	} from './input/mention-parser';
	import { suggestMentions } from './input/mention-suggest';
	import { validateAttachment, estimateImageTokens } from './input/attachment-utils';
	import { evaluateChatSendGate } from './chat-send-gate';
	import { hasChatApiKey } from '../../secrets/ratel-secrets';
	import { formatChatError } from './chat-error';
	import { compactSession } from './compact-session';
	import { estimateIdleFallback, loadSessionContextUsage } from './session-context-usage';
	import { FALLBACK_IMAGE_TOKENS } from '../../core/outbound-measure';
	import { resolveApiUsedTokens } from './context-usage-writeback';
	import { decidePostTurnCompact, decidePreSendCompact } from './compact-auto';
	import { reloadPreloadedContextAfterCompact } from '../../core/preloaded-context';
	import { CompactCircuitBreaker } from '../../core/compact-project';
	import { routeSend, decidePlacement, MAX_CONCURRENT_DEFAULT, MAX_CONCURRENT_MAX, MAX_CONCURRENT_MIN } from '../../core/session-run-registry';
	import type { QueuedMessage, SessionRunStatus } from '../../core/session-run-registry';
	import type { AgentEvent } from '../../types';
	import { SvelteMap } from 'svelte/reactivity';
	import type { KnowledgeCitation } from '../../core/knowledge-launch';
	import { FeedbackModal } from './feedback-modal';
	import { openSponsorPage } from './sponsor-links';
	import { openChatNote } from './open-chat-note';
	import { Notice, Modal } from 'obsidian';
	import { devLogger } from '../../logging/dev-logger';
	import { formatToolDisplayName } from './format-tool-display';
	import { composeContinueMessage, composeGoalConflictSteer, composeGoalCreateSteer } from '../../core/goal-runner';
	import { isGoalBudgetExhausted } from '../../core/goal-guard';
	import type { AgentGoal } from '../../core/goal-store';
	import type { RatelVaultSettings } from '../../settings';
import { pickContinueChip, shouldShowContinueChip, truncateObjective } from '../goal/pick-continue-chip';
import { pickGoalStrip, goalChromeFromStrip } from '../goal/pick-goal-strip';
import { goalRevision as goalRevisionStore } from '../goal/goal-revision';
	import { estimateTokens } from '../tokens/token-estimator';
	import { getEffectiveChatModelMaxTokens } from '../../utils/context-window';
	import { applyRatelAppearance } from '../appearance/apply-ratel-appearance';
	import { appearanceRevision } from '../appearance/appearance-store';
	import { publishSettingsSnapshot, settings$ as settingsStore } from '../settings-store';
	import { profileSelectNeedsSwitch, resolveHeaderChatModel } from '../../settings/chat-profiles';
	import TitleDissolve from '../motion/title/TitleDissolve.svelte';
	import EchoText from '../motion/title/EchoText.svelte';
	import ClickSpark from '../motion/brand/ClickSpark.svelte';
	import GlareHover from '../motion/chrome/GlareHover.svelte';
	import OrbBackdrop from '../motion/empty/OrbBackdrop.svelte';
	import { isChatMotionEnabled } from '../motion/prefs';
	import ChatMascot from '../mascot/ChatMascot.svelte';
	import { deriveMascotFace } from '../mascot/derive-face';
	import { DEFAULT_MASCOT_RATIO } from '../mascot/layout';
	import { isNearBottom, snapScrollToBottom } from './sticky-scroll';
	import { FrameCoalescer } from './frame-coalescer';
	import '../motion/chrome/border-beam.css';

	const MASCOT_ERROR_HOLD_MS = 2400;

	let { plugin }: { plugin: RatelVaultPlugin } = $props();

	// registry 实例挂在插件上，随插件装配常驻；视图生命周期内 plugin 引用稳定，直接取用（与文件内既有 plugin.* 用法一致）。
	const registry = plugin.sessionRuns;
	// Task 5 落 settings.maxConcurrentSessions；此前恒为 MAX_CONCURRENT_DEFAULT(4)。
	function maxConcurrentSessions(settings: RatelVaultSettings & { maxConcurrentSessions?: number }): number {
		const raw = settings.maxConcurrentSessions ?? MAX_CONCURRENT_DEFAULT;
		if (!Number.isFinite(raw)) return MAX_CONCURRENT_DEFAULT;
		return Math.min(MAX_CONCURRENT_MAX, Math.max(MAX_CONCURRENT_MIN, Math.floor(raw)));
	}
	/** 当前会话镜像：发送/停止按钮与输入禁用只看它，不看其它会话 */
	function syncCurrentRunUi(): void {
		isRunning = sessionId ? registry.hasActiveRun(sessionId) : false;
		isCompacting = sessionId ? registry.hasCompacting(sessionId) : false;
		const live = runCtxBySession.get(sessionId);
		// 修复:切换时同步该轮自己的步骤和停止句柄，避免误停另一个会话。
		abortController = live?.ac ?? null;
		runStep = live?.step ?? 0;
		llmRequestInFlight = live?.requestInFlight ?? false;
		goalRoundSteps = live?.goalSteps ?? 0;
		refreshQueueUi();
	}

	/**
	 * 刷新队列区与菜单行徽快照。
	 * 关键路径:registry 是普通 class，derived 跟踪不到其内部变更 —
	 * 所有 queue/run 变更处显式调用本函数（直接赋值刷新），不用 derived。
	 */
	function refreshQueueUi(): void {
		// 修复:首条消息尚未派发时没有磁盘记录，切走后仍需保留排队与待核对入口。
		const entries = registry.withPendingSessions(savedSessionEntries);
		// 尚未落盘的引用草稿也要能从菜单找回。
		const known=new Set(entries.map(e=>e.id));
		for (const id of citationDrafts.keys()) {
			if (known.has(id)) continue;
			const now = Date.now();
			entries.push({id,title:tNow('mining.title'),createdAt:now,updatedAt:now});
		}
		sessionEntries=entries;
		if (sessionId) {
			const st = registry.get(sessionId);
			currentQueue = [...st.queue];
			currentRunStatus = st.status;
		} else {
			currentQueue = [];
			currentRunStatus = 'idle';
		}
		const m = new Map<string, { status: SessionRunStatus; queueCount: number }>();
		for (const e of sessionEntries) {
			const s = registry.get(e.id);
			m.set(e.id, { status: s.status, queueCount: s.queue.length });
		}
		if (sessionId && !m.has(sessionId)) {
			const s = registry.get(sessionId);
			m.set(sessionId, { status: s.status, queueCount: s.queue.length });
		}
		registryRunStates = m;
	}

	/** 队列区：取回指定排队消息到输入框（正文 + 附件一并恢复，可编辑重发）。 */
	async function takeBackQueueItem(id: string): Promise<void> {
		if (!sessionId) return;
		const item = registry.removeQueuedMessage(sessionId, id);
		refreshQueueUi();
		if (!item) return;
		if (item.needsReview) resumeQueue(sessionId);
		if (item.citations?.length) citationDrafts.set(sessionId,[...activeCitations,...item.citations]);
		input = input ? `${input}\n${item.text}` : item.text;
		// 关键路径:排队附件快照一并恢复为待发送附件 — 只回正文会静默丢图。
		for (const draft of await toPendingAttachments(item.attachments, decodeQueuedImageDimensions)) {
			plugin.userStatus.addAttachment(draft);
		}
	}

	/**
	 * 从 base64 数据 URL 解码图片尺寸（与 handleFileSelect 的 readImageDimensions 同语义，
	 * File 版走对象 URL，排队快照只有 base64 故走 data URL）。
	 */
	function decodeQueuedImageDimensions(mimeType: string, base64: string): Promise<{ width: number; height: number }> {
		return new Promise((resolve, reject) => {
			const img = new Image();
			img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
			img.onerror = () => reject(new Error('queued attachment decode failed'));
			img.src = `data:${mimeType};base64,${base64}`;
		});
	}

	/** 队列区：删除指定排队消息。 */
	function dropQueueItem(id: string): void {
		if (!sessionId) return;
		const item=registry.removeQueuedMessage(sessionId,id);
		if (item?.needsReview) resumeQueue(sessionId);
		refreshQueueUi();
	}

	/**
	 * 单次 run 的事件消费上下文 — 随 run 创建、终局后丢弃。
	 * 关键路径:多会话后台 run 并发时各持一份（按会话 id 登记），不可共用单槽，
	 * 否则切回重放会污染另一个 run 的 am/计数。
	 */
	interface RunEventCtx {
		targetSessionId: string;
		runId: string;
		ac: AbortController;
		am: Message;
		user: Message;
		priorUsers: number;
		step: number;
		goalSteps: number;
		requestInFlight: boolean;
		replaying?: Promise<void>;
		maxTokens: number;
		baselineUsed: number;
		streamingUsed: number;
		lastToolName: string | undefined;
		turnCompleted: boolean;
		turnFailed: boolean;
		postTurnUsedTokens: number | undefined;
	}
	/** 存活 run 的消费上下文（会话 id → ctx）；sendMessage 启动时登记，finally 收尾时删除。 */
	const runCtxBySession = new Map<string, RunEventCtx>();
	/** 切走时暂存的输入草稿（会话 id → 输入框原文）；切回时恢复。 */
	const sessionDrafts = new Map<string, string>();
	/**
	 * 待重泵会话：派发时正处切换/压缩窗口而挂起的会话 id。
	 * transition/compact 收尾时逐个重泵（dispatchNextInQueue 幂等，空队/已有 run 时无动作）。
	 */
	const pendingPump = new Set<string>();

	/** 自动压缩断路器 — 模块级单例,进程内连续失败计数 */
	const compactCircuit = new CompactCircuitBreaker();

	// 订阅随视图挂载和卸载，切换会话时沿用同一份版本结果。
	let updateVersion = $state<string | null>(null);
	let updateHintDismissed = $state(false);
	const updateHintId = $props.id();
	onMount(() => plugin.updateNotice?.subscribe(version => { updateVersion = version; }));

	function openUpdateSettings(): void {
		if (!plugin.updateNotice.openSettings()) {
			plugin.userNotice.toast(tNow('chat.header.updateFallback'), 8000);
		}
	}

	// ==================== 外观热更新 ====================
	let chatRoot: HTMLElement | undefined;
	let appearanceUnsub: (() => void) | undefined;

	/** 把当前 settings 外观写到 Chat 根节点。 */
	function syncAppearance() {
		if (!chatRoot) return;
		applyRatelAppearance(chatRoot, {
			uiColorScheme: plugin.settings.uiColorScheme,
			uiAccent: plugin.settings.uiAccent,
		});
	}

	onMount(() => {
		syncAppearance();
		// 关键路径:subscribe 立即回调一次(与 onMount sync 重复无害);后续 bump 触发热更新。
		appearanceUnsub = appearanceRevision.subscribe(() => syncAppearance());
		void bootstrapSession();
		const onDocClick = (e: MouseEvent) => {
			if (!sessionMenuOpen && !profileMenuOpen) return;
			const t = e.target as Node | null;
			if (!t) return;
			// 关键路径:用 DOM 查询,避免 onMount 闭包未捕获到后声明的 \$state 绑定
			const sessionFloat = chatRoot?.querySelector('.ratel-session-menu-float');
			const profileFloat = chatRoot?.querySelector('.ratel-chat-profile-menu-float');
			if (historyBtnEl?.contains(t) || (sessionFloat instanceof Node && sessionFloat.contains(t))) {
				return;
			}
			if (modelBtnEl?.contains(t) || (profileFloat instanceof Node && profileFloat.contains(t))) {
				return;
			}
			sessionMenuOpen = false;
			profileMenuOpen = false;
		};
		document.addEventListener('click', onDocClick);
		return () => document.removeEventListener('click', onDocClick);
	});
	onDestroy(() => {
		citationDrafts.clear();
		appearanceUnsub?.();
		if (navFlashTimer) clearTimeout(navFlashTimer);
		if (errorHoldTimer) clearTimeout(errorHoldTimer);
		if (compactFailTimer !== null) {
			window.clearTimeout(compactFailTimer);
			compactFailTimer = null;
		}
		if (retryCountdownTimer != null) {
			window.clearInterval(retryCountdownTimer);
			retryCountdownTimer = null;
		}
		layoutFrame.cancel();
		void flushCurrentSession();
	});

	// ==================== 响应式状态 ====================
	let messages = $state<Message[]>([]);
	let input = $state('');

	// 关键路径:空态背景要改 Obsidian leaf 底色，用 class 代替 :has（商店 CSS lint 会警告 :has）
	$effect(() => {
		const leaf = chatRoot?.closest('.workspace-leaf-content');
		if (!leaf) return;
		leaf.classList.toggle('is-ratel-empty', emptySession);
		return () => leaf.classList.remove('is-ratel-empty');
	});
	let isRunning = $state(false);
	/** 主 LLM 请求是否已出站（收到 message.request）— 供忙态行区分「本地准备」与「在途」 */
	let llmRequestInFlight = $state(false);
	/** 本轮 assistant 的 message.start 次数，从 1 计 */
	let runStep = $state(1);
	let retryWait = $state<LlmRetryWait | null>(null);
	let retryRemainingMs = $state(0);
	let retryCountdownTimer: number | null = null;
	let goalsSnapshot = $state<AgentGoal[]>([]);
	let goalRoundSteps = $state(0);
	let errorHoldActive = $state(false);
	let errorHoldTimer: ReturnType<typeof setTimeout> | null = null;
	/** 压缩失败后自动移除占位提示的延时 — 随视图卸载清理。 */
	let compactFailTimer: number | null = null;
	let sessionId = $state('');
	const citationDrafts = new SvelteMap<string, KnowledgeCitation[]>();
	// 兼容旧会话单独保留的出处。只在消息列表开头展示，不写入对话上下文。
	let retained = $state.raw<AtlasLocations>();
	const locationTurn = $derived(retained?.refs?.length ? createDiscoveryTurn(0) : undefined);
	const displayMessages = $derived(projectDiscoveryTurn(messages, locationTurn));
	const emptySession = $derived(displayMessages.length === 0);
	let savingLocations = false;

	async function forgetLocations() {
		if (savingLocations || switching || !sessionId || !retained) return;
		const id = sessionId;
		savingLocations = true;
		try {
			const session = await plugin.persistence.sessions.get(id);
			if (!session || switching || id !== sessionId) return;
			// 关键路径: 避免在运行或压缩期间用旧会话覆盖刚写入的消息。
			if (registry.hasActiveRun(id) || registry.hasCompacting(id)) {
				new Notice(tNow('discovery.busy'));
				return;
			}
			await plugin.persistence.sessions.upsert({...session, atlasLocations: undefined, updatedAt: Date.now()});
			if (id === sessionId) retained = undefined;
			await refreshSessionIndex();
		} catch {
			new Notice(tNow('knowledge.failed'));
		} finally {
			savingLocations = false;
		}
	}

	async function openLocation(index:number) {
		const id=sessionId,saved=retained;
		if (!saved) return;
		try {
			const pos=await plugin.knowledgeLaunch.location(id,saved,index);
			if (id!==sessionId || saved!==retained || switching) return;
			if (!pos) {new Notice(tNow('knowledge.expired'));return;}
			await plugin.vault.revealDiscovery(pos.path,pos.line);
		} catch {new Notice(tNow('knowledge.expired'));}
	}

	const activeCitations = $derived(citationDrafts.get(sessionId) ?? []);

	async function remainingReferences(id: string, refs: KnowledgeCitation[]): Promise<KnowledgeCitation[]> {
		const retained: KnowledgeCitation[] = [];
		for (const ref of refs) {
			if (await plugin.knowledgeLaunch.validDraft(id, [ref]).catch(() => false)) retained.push(ref);
		}
		return retained;
	}

	/** 从排队消息撤销引用时暂停该条，避免稍后自动把用户残稿发出。 */
	async function withdrawReferences(id:string, refs:KnowledgeCitation[], queuedId?:string):Promise<void> {
		const retained = await remainingReferences(id, refs);
		if (queuedId) {
			if (!registry.holdForReview(id,queuedId,retained)) return;
			syncCurrentRunUi();
			pumpWaitingRuns();
		} else if (citationDrafts.get(id)===refs) {
			if (retained.length) citationDrafts.set(id,retained);
			else citationDrafts.delete(id);
		}
		new Notice(tNow('knowledge.expired'));
	}

	/** 用户处理挂起的草稿后，剩余消息重新竞争空闲名额。 */
	function resumeQueue(id:string):void {
		const head=registry.peekQueue(id);
		if (!head || head.needsReview || registry.hasActiveRun(id)) return;
		registry.startRun(id,'waiting',null);
		pumpWaitingRuns();
		syncCurrentRunUi();
	}

	let sessionShortTitle = $state('');
	let sessionFullTitle = $state('');
	/** 队列区：当前会话排队消息快照（registry 非响应式，变更处显式赋值刷新）。 */
	let currentQueue = $state<QueuedMessage[]>([]);
	/** 队列区：当前会话运行态快照（waiting 时状态字显示“等空位”）。 */
	let currentRunStatus = $state<SessionRunStatus>('idle');
	/** 会话菜单行徽：会话 id → 运行态 + 排队长（变更处显式重建 Map 刷新）。 */
	let registryRunStates = $state<Map<string, { status: SessionRunStatus; queueCount: number }>>(new Map());
	/** 标题落定动效令牌 — maybeGenerateTitle / 手改成功后递增 */
	let titleMotionToken = $state(0);
	/** 发完第一句：顶栏 Logo Echo 入场 */
	let echoEnterToken = $state(0);
	let savedSessionEntries: SessionIndexEntry[] = [];
	let sessionEntries = $state.raw<SessionIndexEntry[]>([]);
	let sessionMenuOpen = $state(false);
	let sessionMenuFloatEl = $state<HTMLDivElement | null>(null);
	let historyBtnEl = $state<HTMLButtonElement | null>(null);
	let profileMenuOpen = $state(false);
	let modelBtnEl = $state<HTMLButtonElement | null>(null);
	let switching = $state(false);
	let sessionLoading = $state(false);
	let sessionLoadingLabel = $state('');
	let sessionLoadingId = $state<string | null>(null);
	let messagesAnimClass = $state('');
	let sessionDirty = $state(false);
	let titleAbort: AbortController | null = null;
	let abortController: AbortController | null = null;
	let drawerExpanded = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);
	let slashMenuEl = $state<{ handleKeydown: (e: KeyboardEvent) => boolean } | null>(null);
	let mentionMenuEl = $state<{ handleKeydown: (e: KeyboardEvent) => boolean } | null>(null);
	let textareaEl = $state<HTMLTextAreaElement | null>(null);
	let inputHighlightEl = $state<HTMLDivElement | null>(null);
	let sendSparkTick = $state(0);
	let mentionPaths = $state<string[]>([]);
	let mentionQuery = $state<string | null>(null);
	let mentionItems = $state<string[]>([]);
	let messagesEl = $state<HTMLDivElement | null>(null);
	// 关键路径:sticky-to-bottom — 用户主动上滑时暂停自动滚动,流式输出不打断浏览历史
	let isUserNearBottom = $state(true);
	const SCROLL_NEAR_BOTTOM_THRESHOLD = 80;
	// 关键路径:合帧器 — 贴底写入与进度轨度量共用同一帧,流式期间每帧最多一次布局
	let bottomScrollRequest: 'follow' | 'force' | null = null;
	const layoutFrame = new FrameCoalescer(() => {
		const request = bottomScrollRequest;
		bottomScrollRequest = null;
		const el = messagesEl;
		if (!el) return;
		// 修复:内容重排触发的滚动事件可能在此帧前更新贴底状态,显式回底仍须执行。
		if (request === 'force' || (request === 'follow' && isUserNearBottom)) {
			snapScrollToBottom(el);
			isUserNearBottom = true;
		}
		updateNavMetrics(el);
	});
	// 关键路径:/compact 压缩进行中标志,控制 loading hint 显示
	let isCompacting = $state(false);
	/** 按会话的压缩取消句柄表，切回后仍能停止对应摘要。 */
	const compactControllers = new Map<string, AbortController>();

	// ==================== 对话进度轨 ====================
	let navHighlightId = $state<string | null>(null);
	/** 虚拟跳转请求 — 目标消息可能未挂载,委托 MessageList 按布局偏移定位 */
	let navJumpRequest = $state<import('./message-stream/render-unit-projector').VirtualJumpRequest | null>(null);
	let navJumpToken = 0;
	let navRatio = $state(0);
	let railVisible = $state(false);
	/** 会话内最近一次 search_vault 结果 — 跟进回合 [n] 仍可点 */
	let lastCiteSearchResults = $state<Message['searchResults'] | null>(null);
	let navFlashTimer: ReturnType<typeof setTimeout> | null = null;

	const navEnabled = $derived($settingsStore.chatNavRailEnabled !== false);
	const rawAnchors = $derived(
		extractUserAnchors(
			displayMessages.filter((m) => !!m.id) as Array<{
				id: string;
				role: string;
				segments: Message['segments'];
			}>,
		),
	);
	// 首版 visibleId 用跳转高亮 id；无高亮时 thin 仍保首尾
	const navAnchorsThinned = $derived(
		thinAnchors(rawAnchors, navHighlightId, CHAT_NAV_TICK_CAP),
	);

	// 关键路径:sticky-to-bottom — 用户主动上滑时尊重浏览历史,只在用户处于底部时自动滚动
	const scrollToBottom = () => {
		if (!isUserNearBottom) return;
		bottomScrollRequest ??= 'follow';
		layoutFrame.request();
	};

	/** 根据滚动容器度量更新轨显隐与拇指比例。 */
	function updateNavMetrics(el: HTMLDivElement) {
		railVisible = navEnabled && needsRail(el.scrollHeight, el.clientHeight);
		navRatio = thumbRatio(el.scrollTop, el.scrollHeight, el.clientHeight);
	}

	// 关键路径:onscroll 监听内层 .ratel-messages 的滚动,更新 isUserNearBottom + 进度轨
	function handleScroll(el: HTMLDivElement) {
		isUserNearBottom = isNearBottom(
			el.scrollTop,
			el.scrollHeight,
			el.clientHeight,
			SCROLL_NEAR_BOTTOM_THRESHOLD,
		);
		updateNavMetrics(el);
	}

	/** 回底：恢复 sticky 并滚到最新。 */
	function forceScrollToBottom() {
		isUserNearBottom = true;
		bottomScrollRequest = 'force';
		layoutFrame.request();
	}

	/** 拖拇指：按比例设置 scrollTop。 */
	function seekByRatio(r: number) {
		if (!messagesEl) return;
		const max = messagesEl.scrollHeight - messagesEl.clientHeight;
		if (max <= 0) return;
		messagesEl.scrollTop = Math.min(1, Math.max(0, r)) * max;
	}

	/** 点刻度：请求虚拟跳转到对应消息并短暂高亮。 */
	function jumpToMessage(id: string) {
		// 离开贴底，避免流式 scrollToBottom 把用户拽回底部
		isUserNearBottom = false;
		// 关键路径:目标消息可能被虚拟化卸载 — 由 MessageList 按布局偏移挂载后对齐
		navJumpRequest = { messageId: id, token: ++navJumpToken };
		navHighlightId = id;
		if (navFlashTimer) clearTimeout(navFlashTimer);
		navFlashTimer = setTimeout(() => {
			navHighlightId = null;
			navFlashTimer = null;
		}, 1000);
	}

	/** 拖侧吸附：写 settings 并持久化。 */
	async function setNavSide(next: 'left' | 'right') {
		plugin.settings.chatNavRailSide = next;
		await plugin.saveSettings();
	}

	/** 报错脸保持约 2.4s，到期自动清除。 */
	function triggerErrorHold() {
		errorHoldActive = true;
		if (errorHoldTimer) clearTimeout(errorHoldTimer);
		errorHoldTimer = setTimeout(() => {
			errorHoldActive = false;
			errorHoldTimer = null;
		}, MASCOT_ERROR_HOLD_MS);
	}

	function setMascotRatio(x: number, y: number) {
		plugin.settings.chatMascotX = x;
		plugin.settings.chatMascotY = y;
		void plugin.saveSettings();
	}

	function resetMascotRatio() {
		plugin.settings.chatMascotX = DEFAULT_MASCOT_RATIO.x;
		plugin.settings.chatMascotY = DEFAULT_MASCOT_RATIO.y;
		void plugin.saveSettings();
	}

	// 消息变高 / 开关变更后重算轨度量(与贴底写入共用同一合帧器)
	$effect(() => {
		void displayMessages;
		void navEnabled;
		const el = messagesEl;
		if (!el) return;
		layoutFrame.request();
	});

	/** 芯片 / 正文 `[n]` 共用打开入口 — 函数体内读 plugin,避免模板闭包捕获初值 */
	function handleOpenPath(path: string): void {
		if (plugin.reportLinks?.open(sessionId, path)) return;
		void openChatNote(plugin.app, path);
	}

	function toggleProfileMenu(): void {
		profileMenuOpen = !profileMenuOpen;
		if (!profileMenuOpen) return;
		sessionMenuOpen = false;
		const id = plugin.settings.activeChatProfileId;
		if (id && profileSelectNeedsSwitch(plugin.settings, id)) {
			// 当前套的模型和全局模型不一致时，先把这一套写回，发出去的才是顶栏上的模型。
			void activateChatProfile(plugin, id);
			return;
		}
		publishSettingsSnapshot(plugin.settings);
	}

	function openProfileMenu(): void {
		sessionMenuOpen = false;
		profileMenuOpen = true;
	}

	async function handleChatProfileSelect(id: string): Promise<void> {
		if (!profileSelectNeedsSwitch(plugin.settings, id)) {
			profileMenuOpen = false;
			return;
		}
		await activateChatProfile(plugin, id);
		profileMenuOpen = false;
	}

	function handleManageProfilesInSettings(): void {
		profileMenuOpen = false;
		openRatelVaultSettingsTab(plugin.app);
	}

	function removePendingAttachment(id: string): void {
		plugin.userStatus.removeAttachment(id);
	}

	// ==================== Session 生命周期 ====================

	function emptyTitle(): string {
		return tNow('chat.session.emptyTitle');
	}

	/** 切走前暂存输入草稿；空输入则清除旧草稿（用户已清空，下次切回不再恢复）。 */
	function saveSessionDraft(id: string): void {
		if (!id) return;
		if (input.trim()) sessionDrafts.set(id, input);
		else sessionDrafts.delete(id);
	}

	/** 切回时恢复该会话的草稿，并重建 @ 提及条。 */
	function restoreSessionDraft(id: string): void {
		const draft = sessionDrafts.get(id);
		if (draft === undefined) return;
		input = draft;
		syncMentionPathsFromInput();
	}

	/**
	 * 重放该会话在后台期间缓冲的事件。
	 * 仅当 run 仍存活时重放增量。已终局时正文已落盘，只恢复没有写入历史的错误提示。
	 */
	async function replayBufferedEvents(id: string): Promise<void> {
		const buffered = registry.drainBufferedEvents(id);
		if (buffered.length === 0) return;
		if (!registry.hasActiveRun(id)) {
			// 已终局的正文和工具结果已从磁盘恢复。预算拦截没有助手正文，只补错误提示。
			const events = buffered as AgentEvent[];
			const budget = events.find(ev => ev.type === 'error' && ev.payload.code === 'CONTEXT_BUDGET');
			if (budget?.type === 'error' && registry.get(id).status === 'failed') {
				messages.push({
					id: newMessageId(), role: 'assistant', segments: [],
					chatError: formatChatError(budget.payload.code, budget.payload.message),
				});
				// 再次切回仍可查看原因，下一轮开始时随旧缓冲清除。
				registry.bufferEvent(id, budget);
			}
			// 正常完成的后台会话可能仍是默认标题，补一次。
			if (registry.get(id).status === 'done' && !events.some(ev => ev.type === 'error') &&
				events.some(ev => ev.type === 'message.end' && ev.payload.completed && !ev.payload.localHandoff)) {
				void maybeGenerateTitle(id);
			}
			return;
		}
		const live = runCtxBySession.get(id);
		if (!live) return;
		for (const e of buffered) {
			if (!registry.isRunTokenCurrent(id, live.runId)) break;
			await applyAgentEvent(live, e as AgentEvent);
		}
	}

	/** 后台 Notice 用短标题；索引缺失时回退到“新对话”。 */
	function shortTitleOf(id: string): string {
		return sessionEntries.find((e) => e.id === id)?.shortTitle?.trim() || emptyTitle();
	}

	/** 同步 Header chip 的短/正常标题。 */
	function syncChipTitles(s: { title?: string; shortTitle?: string } | null): void {
		const empty = emptyTitle();
		if (!s) {
			// 修复: 纯分析会话没有落盘标题，保留空值让会话按钮同步显示临时标题。
			sessionShortTitle = '';
			sessionFullTitle = '';
			return;
		}
		const pair = normalizeTitlePair(
			{ title: s.title, shortTitle: s.shortTitle },
			empty,
		);
		sessionShortTitle = pair.shortTitle;
		sessionFullTitle = pair.title;
	}

	/**
	 * 后台会话计数（只数别人）：chip 融合「后台 N」与悬停详情。
	 * 关键路径:syncChipTitles 只管基准标题，计数在此拼 — 后台启停不经过 syncChipTitles，
	 * 拼进 sessionFullTitle 会过期；此处 derived 随 registryRunStates 快照自动更新。
	 */
	const bgActiveCount = $derived(
		[...registryRunStates].filter(
			([id, s]) =>
				id !== sessionId && (s.status === 'running' || s.status === 'waiting' || s.queueCount > 0),
		).length,
	);
	const bgQueuedCount = $derived(
		[...registryRunStates].reduce((n, [id, s]) => (id !== sessionId ? n + s.queueCount : n), 0),
	);
	const chipFallback = $derived($t('chat.session.emptyTitle'));
	const chipTitle = $derived(
		bgActiveCount > 0
			? `${sessionFullTitle || chipFallback}${$t('chat.session.bgTitleSuffix', { n: bgActiveCount, m: bgQueuedCount })}`
			: sessionFullTitle || chipFallback,
	);

	function resetComposerForNewSession(): void {
		mentionPaths = [];
		mentionQuery = null;
		mentionItems = [];
		input = '';
		plugin.userStatus.patchContextUsage({
			usedTokens: 0,
			maxTokens: getEffectiveChatModelMaxTokens(plugin.settings),
			source: 'estimate',
		});
		plugin.userStatus.clearAttachments();
	}

	function clearToolSessionGrants(): void {
		plugin.toolSessionGrants.clear();
	}

	async function refreshSessionIndex(): Promise<void> {
		savedSessionEntries = await plugin.persistence.listSessionIndex();
		refreshQueueUi();
	}

	/**
	 * 关侧栏 / 切换前 flush:有内容则确保 lastSessionId;空场文件删除。
	 * 正文一般已由 agent-loop upsert;此处兜底脏标题等。
	 */
	async function flushCurrentSession(): Promise<void> {
		if (!sessionId) return;
		await plugin.persistence.setLastSessionId(sessionId);
		// 关键路径:活跃 run 的会话跳过脏 upsert（写归属在 run 层），保留 lastSessionId 与空场清理。
		if (registry.hasActiveRun(sessionId)) {
			sessionDirty = false;
			return;
		}
		const s = await plugin.persistence.sessions.get(sessionId);
		if (!s) {
			sessionDirty = false;
			return;
		}
		if (!sessionHasContent(s.messages,s.atlasLocations)) {
			await plugin.persistence.sessions.delete(sessionId);
			await plugin.attachments.removeSession(sessionId);
			sessionDirty = false;
			return;
		}
		if (sessionDirty) {
			await plugin.persistence.sessions.upsert(s);
		}
		sessionDirty = false;
	}

	async function loadSessionIntoUi(id: string): Promise<void> {
		const s = await plugin.persistence.sessions.get(id);
		if (!s) {
			await startBlankSession();
			return;
		}
		sessionId = s.id;
		retained=s.atlasLocations;
		syncCurrentRunUi();
		syncChipTitles(s);
		messages = await hydrateSessionMessages(s.messages, plugin.attachments, sessionId, {
			resolveMcpServerLabel,
			markers: s.compactMarkers,
		});
		lastCiteSearchResults = latestCiteSearchResults(messages);
		// 修复:用 ContextManager 投影估算占用,避免已压历史被 UI 全量重复计入
		const maxTokens = getEffectiveChatModelMaxTokens(plugin.settings);
		const usage = await loadSessionContextUsage(
			() => plugin.createContext(),
			s.id,
			maxTokens,
			estimateIdleFallback(messages),
		);
		if (sessionId !== s.id || runCtxBySession.has(s.id)) return;
		plugin.userStatus.patchContextUsage(usage);
		await plugin.persistence.setLastSessionId(s.id);
		sessionDirty = false;
		isUserNearBottom = true;
		await tick();
		scrollToBottom();
	}

	/** 新开空白场:只占本地 sessionId,正文不落盘直到首条消息(ContextManager.load 同语义)。 */
	async function startBlankSession(id = `session-${Date.now()}`): Promise<void> {
		sessionId = id;
		retained=undefined;
		syncCurrentRunUi();
		syncChipTitles(null);
		messages = [];
		lastCiteSearchResults = null;
		await plugin.persistence.setLastSessionId(id);
		sessionDirty = false;
		clearToolSessionGrants();
		resetComposerForNewSession();
	}

	async function bootstrapSession(): Promise<void> {
		await refreshSessionIndex();
		const lastId = await plugin.persistence.getLastSessionId();
		if (lastId) {
			const s = await plugin.persistence.sessions.get(lastId);
			if (s && sessionHasContent(s.messages,s.atlasLocations)) {
				await loadSessionIntoUi(s.id);
				return;
			}
			if (s && !sessionHasContent(s.messages,s.atlasLocations)) {
				await plugin.persistence.sessions.delete(s.id);
					await plugin.attachments.removeSession(s.id);
			}
		}
		await startBlankSession();
		await refreshSessionIndex();
	}

	function sleep(ms: number): Promise<void> {
		return new Promise((r) => setTimeout(r, ms));
	}

	async function runSessionTransition(
		load: () => Promise<void>,
		loadingKey: 'chat.session.loading' | 'chat.session.loadingNew' = 'chat.session.loading',
		loadingIdForMenu: string | null = null,
	): Promise<void> {
		if (switching) return;
		switching = true;
		sessionMenuOpen = false;
		titleAbort?.abort();
		titleAbort = null;
		const reduced = prefersReducedMotion();
		const exitMs = reduced ? 0 : SESSION_EXIT_MS;
		const enterMs = reduced ? 0 : SESSION_ENTER_MS;
		try {
			messagesAnimClass = reduced ? '' : 'is-exiting';
			if (exitMs > 0) await sleep(exitMs);
			sessionLoading = true;
			sessionLoadingLabel = tNow(loadingKey);
			// 关键路径:菜单行 spinner 指向目标场;新对话则为 null
			sessionLoadingId = loadingIdForMenu;
			const t0 = Date.now();
			await load();
			const pad = loadingPadMs(Date.now() - t0);
			if (pad > 0) await sleep(pad);
			messagesAnimClass = reduced ? '' : 'is-entering';
			if (enterMs > 0) await sleep(enterMs);
			messagesAnimClass = '';
		} catch (err) {
			devLogger.error('agent', '会话切换失败', err);
			new Notice(tNow('chat.session.loadFailed'), 4000);
			messagesAnimClass = '';
		} finally {
			sessionLoading = false;
			sessionLoadingId = null;
			switching = false;
			// 关键路径:切换窗口结束，重泵挂起的派发（dispatchNextInQueue 幂等，无头/有 run 时无动作）。
			for (const sid of [...pendingPump]) {
				pendingPump.delete(sid);
				if (registry.get(sid).status !== 'waiting') dispatchNextInQueue(sid);
			}
			// 切换期间释放的并发名额也要交给等待中的临时会话。
			pumpWaitingRuns();
			await refreshSessionIndex();
		}
	}

	async function createNewSession(): Promise<void> {
		if (switching) return;
		// 已是空白场:关菜单即可,避免「点了没反应」
		const cur = sessionId ? await plugin.persistence.sessions.get(sessionId) : null;
		const diskEmpty = !cur || !sessionHasContent(cur.messages,cur.atlasLocations);
		if (emptySession && diskEmpty) {
			sessionMenuOpen = false;
			return;
		}
		// 关键路径:切换不打断后台 run — 存下当前草稿后直接切走，不 confirm、不 abort。
		saveSessionDraft(sessionId);
		await runSessionTransition(async () => {
			const curId = sessionId;
			const existing = curId ? await plugin.persistence.sessions.get(curId) : null;
			if (existing) {
				if (sessionHasContent(existing.messages,existing.atlasLocations)) {
					await plugin.persistence.sessions.upsert(existing);
					await plugin.persistence.setLastSessionId(existing.id);
				} else {
					await plugin.persistence.sessions.delete(existing.id);
					await plugin.attachments.removeSession(existing.id);
				}
			}
			clearToolSessionGrants();
			await startBlankSession();
		}, 'chat.session.loadingNew', null);
	}

	async function switchToSession(id: string): Promise<void> {
		if (id === sessionId) {
			sessionMenuOpen = false;
			return;
		}
		if (switching) return;
		// 关键路径:切换不打断后台 run — 存下当前草稿后直接切走，不 confirm、不 abort。
		saveSessionDraft(sessionId);
		await runSessionTransition(
			async () => {
				await flushCurrentSession();
				clearToolSessionGrants();
				resetComposerForNewSession();
				// 关键路径:在异步读取结束前不切换事件路由。若期间终局，重新读取已保存的完整记录。
				const live = runCtxBySession.get(id);
				const s = await plugin.persistence.sessions.get(id);
				if (!s && !live && (registry.pendingSession(id) || citationDrafts.has(id))) {
					await startBlankSession(id);
					restoreSessionDraft(id);
					return;
				}
				if (!s && !live) {
					new Notice(tNow('chat.session.loadFailed'), 4000);
					return;
				}
				const hydrated = await hydrateSessionMessages(s?.messages ?? [], plugin.attachments, id, {
					resolveMcpServerLabel,
					markers: s?.compactMarkers,
					live,
				});
				const maxTokens = getEffectiveChatModelMaxTokens(plugin.settings);
				const usage = live ? undefined : await loadSessionContextUsage(
					() => plugin.createContext(),
					id,
					maxTokens,
					estimateIdleFallback(hydrated),
				);
				if (live && live !== runCtxBySession.get(id)) {
					await loadSessionIntoUi(id);
					await replayBufferedEvents(id);
					restoreSessionDraft(id);
					return;
				}
				sessionId = id;
				retained = s?.atlasLocations;
				syncCurrentRunUi();
				syncChipTitles(s ?? null);
				messages = hydrated;
				lastCiteSearchResults = latestCiteSearchResults(messages);
				if (usage) plugin.userStatus.patchContextUsage(usage);
				sessionDirty = false;
				isUserNearBottom = true;
				if (live) {
					// 修复:后台派发时 am 尚未进入 Svelte 数组，必须接回代理，即便没有缓冲事件。
					live.am = messages[messages.length - 1]!;
					plugin.userStatus.patchContextUsage({
						usedTokens: live.postTurnUsedTokens ?? (live.baselineUsed + live.streamingUsed),
						maxTokens: live.maxTokens,
						source: live.postTurnUsedTokens == null ? 'streaming' : 'estimate',
					});
					const replay = replayBufferedEvents(id);
					// 视图负责报告回放异常。后台任务只等待回放结束，不能因视图失败而跳过清理。
					live.replaying = replay.catch(() => undefined);
					try {
						await replay;
					} finally {
						live.replaying = undefined;
					}
				} else {
					await replayBufferedEvents(id);
				}
				await plugin.persistence.setLastSessionId(id);
				await tick();
				scrollToBottom();
				restoreSessionDraft(id);
			},
			'chat.session.loading',
			id,
		);
	}

	/**
	 * 编辑指定会话标题(菜单行内 ✎);弹窗内可选手改或 AI 总结。
	 * 编辑对象不一定是当前会话,seed 以磁盘记录为准;当前会话才用芯片同源值。
	 */
	async function editSessionTitle(id: string): Promise<void> {
		sessionMenuOpen = false;
		const s = await plugin.persistence.sessions.get(id);
		if (!s) {
			new Notice(tNow('chat.session.loadFailed'), 4000);
			return;
		}
		const empty = emptyTitle();
		// 关键路径:当前会话用 Header 正在显示的标题,弹框初值与芯片严格同源
		const seed =
			id === sessionId
				? sessionFullTitle.trim() || sessionShortTitle.trim()
				: '';
		const result = await showSessionRenameModal(
			plugin.app,
			seed || s.title?.trim() || s.shortTitle?.trim() || empty,
		);
		if (!result) return;
		if (result.kind === 'retitle') {
			await retitleSessionFromMenu(id);
			return;
		}
		s.title = result.pair.title;
		s.shortTitle = result.pair.shortTitle;
		s.updatedAt = Date.now();
		await plugin.persistence.sessions.upsert(s);
		if (id === sessionId) {
			syncChipTitles(s);
			titleMotionToken += 1;
		}
		await refreshSessionIndex();
	}

	/**
	 * 强制用 LLM 重新总结标题（忽略已有 title）。
	 */
	async function retitleSessionFromMenu(id: string): Promise<void> {
		const s = await plugin.persistence.sessions.get(id);
		if (!s || !sessionHasContent(s.messages,s.atlasLocations)) {
			new Notice(tNow('chat.session.retitleEmpty'), 4000);
			return;
		}
		const empty = emptyTitle();
		const firstUser = s.messages.find((m) => m.role === 'user');
		const seed = typeof firstUser?.content === 'string' ? firstUser.content : '';
		if (!seed.trim()) {
			new Notice(tNow('chat.session.retitleEmpty'), 4000);
			return;
		}
		titleAbort?.abort();
		titleAbort = new AbortController();
		const signal = titleAbort.signal;
		try {
			const pair = await generateSessionTitles(plugin.llm, seed, signal);
			if (signal.aborted) return;
			const cur = await plugin.persistence.sessions.get(id);
			if (!cur || !sessionHasContent(cur.messages,cur.atlasLocations)) return;
			const normalized = normalizeTitlePair(pair, empty);
			cur.title = normalized.title;
			cur.shortTitle = normalized.shortTitle;
			cur.updatedAt = Date.now();
			await plugin.persistence.sessions.upsert(cur);
			if (id === sessionId) {
				syncChipTitles(cur);
				titleMotionToken += 1;
			}
			await refreshSessionIndex();
			new Notice(tNow('chat.session.retitleOk'), 2500);
		} catch (err) {
			if (signal.aborted) return;
			// 修复:原先吞错导致无法诊断;V4 thinking 吃光 max_tokens 时常见 empty content
			devLogger.error('main', '会话标题总结失败', err);
			const title = fallbackSessionTitle(seed) || empty;
			const cur = await plugin.persistence.sessions.get(id);
			if (!cur) return;
			const normalized = normalizeTitlePair(
				{ title, shortTitle: deriveShortTitle(title) || empty },
				empty,
			);
			cur.title = normalized.title;
			cur.shortTitle = normalized.shortTitle;
			cur.updatedAt = Date.now();
			await plugin.persistence.sessions.upsert(cur);
			if (id === sessionId) syncChipTitles(cur);
			await refreshSessionIndex();
			new Notice(tNow('chat.session.retitleFail'), 4000);
		}
	}

	async function deleteSessionFromMenu(id: string): Promise<void> {
		if (switching) return;
		// 目标会话的执行或摘要仍可能写入，删除后会被迟到的保存重新创建。
		if (registry.hasCompacting(id) || registry.hasActiveRun(id)) {
			plugin.userNotice.toast(tNow(registry.hasCompacting(id) ? 'chat.workbar.compacting' : 'chat.session.badgeRunning'), 2500);
			return;
		}
		await plugin.persistence.sessions.delete(id);
		citationDrafts.delete(id);
		await plugin.attachments.removeSession(id);
		if (id === sessionId) {
			await createNewSession();
		} else {
			await refreshSessionIndex();
		}
	}

	/**
	 * 首轮结束后异步双轨标题(短 + 正常)。
	 * 关键路径:只改 title/shortTitle;upsert 前再 get 一次,避免用过期 messages 覆盖正文。
	 */
	async function maybeGenerateTitle(forSessionId: string = sessionId): Promise<void> {
		const forId = forSessionId;
		let s = await plugin.persistence.sessions.get(forId);
		// 关键路径:极端时 save 与 end 仍有细小窗口,短重试
		for (let i = 0; !s?.messages.length && i < 5; i++) {
			await sleep(30);
			s = await plugin.persistence.sessions.get(forId);
		}
		if (!s || !sessionHasContent(s.messages)) return;
		const empty = emptyTitle();
		const firstUser = s.messages.find((m) => m.role === 'user');
		const seed = typeof firstUser?.content === 'string' ? firstUser.content : '';
		// 修复:upsert 用首条 user 填的占位 title 不算真标题 — 仍走 LLM,否则 Header/弹框永远停在开场白截断
		if (
			s.title &&
			s.title !== empty &&
			s.title.trim() !== '' &&
			!isFallbackDerivedTitle(s.title, seed, empty)
		) {
			// 旧场缺 shortTitle 时本地派生补齐
			if (!s.shortTitle?.trim()) {
				const short = deriveShortTitle(s.title) || empty;
				s.shortTitle = short;
				s.updatedAt = Date.now();
				await plugin.persistence.sessions.upsert(s);
				if (forId === sessionId) syncChipTitles(s);
				await refreshSessionIndex();
			}
			return;
		}
		titleAbort?.abort();
		titleAbort = new AbortController();
		const signal = titleAbort.signal;
		const applyTitles = async (title: string, shortTitle: string) => {
			if (signal.aborted || forId !== sessionId) return;
			const cur = await plugin.persistence.sessions.get(forId);
			if (!cur || !sessionHasContent(cur.messages)) return;
			const pair = normalizeTitlePair({ title, shortTitle }, empty);
			cur.title = pair.title;
			cur.shortTitle = pair.shortTitle;
			cur.updatedAt = Date.now();
			await plugin.persistence.sessions.upsert(cur);
			if (forId === sessionId) {
				syncChipTitles(cur);
				titleMotionToken += 1;
			}
			await refreshSessionIndex();
		};
		try {
			const pair = await generateSessionTitles(plugin.llm, seed, signal);
			await applyTitles(pair.title, pair.shortTitle);
		} catch (err) {
			devLogger.error('main', '首轮会话标题生成失败', err);
			const title = fallbackSessionTitle(seed) || empty;
			await applyTitles(title, deriveShortTitle(title) || empty);
		}
	}

	const statusStore = plugin.userStatus.statusBar$;
	const contextStore = plugin.userStatus.contextUsage$;
	const attachmentStore = plugin.userStatus.pendingAttachments$;

	$effect(() => {
		void $goalRevisionStore;
		void sessionId;
		void plugin.goalStore.list().then((g) => {
			goalsSnapshot = g;
		});
	});

	const sessionGoal = $derived.by(() => {
		void $goalRevisionStore;
		if (!sessionId) return null;
		const fromSnap = goalsSnapshot.find(
			(g) =>
				(g.status === 'active' || g.status === 'blocked') &&
				g.activeSessionId === sessionId,
		);
		return fromSnap ?? plugin.goalStore.getSessionGoal(sessionId);
	});

	const goalsForUi = $derived(
		sessionGoal && !goalsSnapshot.some((g) => g.id === sessionGoal.id)
			? [...goalsSnapshot, sessionGoal]
			: goalsSnapshot,
	);

	const continueChip = $derived(
		pickContinueChip({
			sessionId: sessionId ?? '',
			goals: goalsForUi,
			inputNonempty: input.trim().length > 0,
			isRunning,
		}),
	);

	const goalStrip = $derived(
		pickGoalStrip({
			sessionId: sessionId ?? '',
			goals: goalsForUi,
			isRunning,
		}),
	);

	const goalChrome = $derived(goalChromeFromStrip(goalStrip.kind));

	let keyTick = $state(0);
	const hasKey = $derived.by(() => {
		void keyTick;
		void $settingsStore;
		return hasChatApiKey(plugin.app, plugin.settings);
	});
	const gate = $derived.by(() => {
		void keyTick;
		const s = $settingsStore;
		return evaluateChatSendGate(s, $statusStore, { hasChatApiKey: hasKey });
	});
	const slashSkills = $derived.by(() => {
		void input;
		return plugin.skillRegistry
			.getAll()
			.filter((skill) => plugin.skillRegistry.isEnabled(skill.manifest.name))
			.map((skill) => ({
				name: skill.manifest.name,
				description: skill.manifest.description,
				origin: skill.source,
			}));
	});
	const slashVisible = $derived.by(() => {
		const v = input.startsWith('/') && !input.includes(' ');
		if (!v) return false;
		return filterSlashMenu(input, slashSkills).length > 0;
	});
	const inputHighlightSpans = $derived(splitLeadingSlashCommand(input, slashSkills.map((skill) => skill.name)));
	// 关键路径:/ 与 @ 互斥 — 斜杠优先;mention 补全仅在非 slash 态
	const mentionVisible = $derived(mentionQuery !== null && !slashVisible);
	const chatMotionOn = $derived(isChatMotionEnabled($settingsStore));
	const lastAssistant = $derived.by(() => {
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (m?.role === 'assistant') return m;
		}
		return null;
	});
	const mascotCancelled = $derived(lastAssistant?.cancelled === true);
	const mascotFace = $derived(
		deriveMascotFace({
			isRunning,
			cancelled: mascotCancelled,
			errorHoldActive,
			segments: lastAssistant?.segments ?? [],
			userTyping: input.trim().length > 0,
		}),
	);
	const modelName = $derived(resolveHeaderChatModel($settingsStore));
	const chatProfiles = $derived($settingsStore.chatProfiles ?? []);
	const activeChatProfileId = $derived($settingsStore.activeChatProfileId);
	const embedKind = $derived($settingsStore.embedProvider);
	const permLevel = $derived(($settingsStore.toolPermissionLevel ?? 'safe') as ToolPermissionLevel);

	// 关键路径:原 work-bar 文案合并进 StatusStrip — 优先级从上到下,同时满足只取第一个
	// 关键路径:indexing 分支不解析 indexDetail(progressing 状态是文件名,queueing 是 i18n 文字,
	// 格式不统一)。进度数字由 StatusDrawer 进度条承担,Strip 只显示笼统的"索引中..."
	const workBar = $derived.by(() => {
		const s = $statusStore;
		// 阻塞提示优先单独显示(hard gate 时 Send 仍禁用)
		if (gate.hardBlockReason) return { type: 'hard' as const, text: gate.hardBlockReason };
		// 关键路径(S-GOAL):未完成目标常显,新会话不绑 active 也要看到进行中 / 暂停
		const gs = goalStrip;
		if (gs.kind !== 'hidden' && gs.goal) {
			const obj = truncateObjective(gs.goal.objective);
			if (gs.kind === 'blocked') {
				const reason = (gs.goal.blockedReason ?? '').trim();
				return {
					type: 'goal-blocked' as const,
					text: tNow('goal.strip.blocked', {
						reason:
							reason.length > 40 ? `${reason.slice(0, 39)}…` : reason || '—',
					}),
					hard: true,
				};
			}
			if (gs.kind === 'running') {
				if (isGoalBudgetExhausted(gs.goal)) {
					return {
						type: 'goal-running' as const,
						text: tNow('goal.strip.budgetExhausted', {
							objective: obj,
							round: gs.goal.roundsDone,
							maxRounds: gs.goal.maxRounds,
						}),
						hard: false,
					};
				}
				return {
					type: 'goal-running' as const,
					text: tNow('goal.strip.running', {
						objective: obj,
						round: gs.goal.roundsDone + 1,
						maxRounds: gs.goal.maxRounds,
						step: goalRoundSteps,
						maxSteps: $settingsStore.agentMaxSteps,
					}),
					hard: false,
				};
			}
			if (gs.kind === 'active-here') {
				if (isGoalBudgetExhausted(gs.goal)) {
					return {
						type: 'goal-stopped' as const,
						text: tNow('goal.strip.budgetExhausted', {
							objective: obj,
							round: gs.goal.roundsDone,
							maxRounds: gs.goal.maxRounds,
						}),
						hard: false,
					};
				}
				return {
					type: 'goal-stopped' as const,
					text: tNow('goal.strip.stopped', { objective: obj }),
					hard: false,
				};
			}
			if (gs.kind === 'active-elsewhere') {
				return {
					type: 'goal-elsewhere' as const,
					text: tNow('goal.strip.elsewhere', { objective: obj }),
					hard: false,
				};
			}
			if (gs.kind === 'paused') {
				return {
					type: 'goal-paused' as const,
					text: tNow('goal.strip.paused', { objective: obj }),
					hard: false,
				};
			}
			if (gs.kind === 'pending') {
				return {
					type: 'goal-pending' as const,
					text:
						gs.pendingCount && gs.pendingCount >= 2
							? tNow('goal.strip.pendingMany', { count: gs.pendingCount })
							: tNow('goal.strip.pending', { objective: obj }),
					hard: false,
				};
			}
		}
		// 索引中(processing/scanning/queueing/diffing 四种状态,统一显示"索引中...")
		if (s.index === 'processing' || s.index === 'scanning' || s.index === 'queueing' || s.index === 'diffing') {
			return { type: 'indexing' as const, text: $t('chat.workbar.indexing') };
		}
		// 模型下载中(真在下模型时仍提示,即使对话中)
		if (s.model === 'downloading') {
			return { type: 'downloading' as const, text: $t('chat.workbar.downloading') };
		}
		// 对话进行中:只留 MessageList 打字指示 + Stop,避免再叠「准备模型/搜索中」
		if (isRunning) {
			return null;
		}
		// 模型初始化中(空闲时才显示,避免与对话指示抢戏)
		if (s.model === 'checking' || s.model === 'initializing') {
			return { type: 'preparing' as const, text: $t('chat.workbar.preparing') };
		}
		// 关键路径:压缩按会话归属 —— 切到别的会话后不能继续显示「压缩中」。
		if (isCompacting) {
			return { type: 'compacting' as const, text: $t('chat.workbar.compacting') };
		}
		return null;
	});
	// 关键路径:busyOverride 喂给 StatusLine,替代独立黄条 DOM
	const busyOverride = $derived(workBar ? workBar.text : null);
	// 忙态文案对应 ThinkingOrb 动词(硬 gate 无 orb)
	const busyOrbKind = $derived.by(() => {
		if (!workBar || workBar.type === 'hard' || workBar.type === 'goal-blocked') return null;
		if (workBar.type.startsWith('goal-')) {
			if (goalChrome.orb) return 'thinking' as const;
			return null;
		}
		if (workBar.type === 'indexing') return 'index' as const;
		if (workBar.type === 'compacting') return 'compact' as const;
		if (workBar.type === 'preparing' || workBar.type === 'downloading') return 'connecting' as const;
		return 'thinking' as const;
	});

	// 关键路径:chatModelMaxTokens 由设置面板预设/自定义配置,见 ADR-007。
	$effect(() => {
		plugin.userStatus.patchContextUsage({
			maxTokens: getEffectiveChatModelMaxTokens($settingsStore),
		});
	});

	// ==================== 工具函数 ====================
	function refreshKeyState() {
		plugin.rebuildLLM();
		keyTick++;
	}

	/** 转义正则特殊字符 — 用于从 input 删除 @path */
	function escapeRegExp(s: string): string {
		return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	/**
	 * 根据光标前文本刷新 mention 查询态。
	 */
	function syncMentionQueryFromCursor() {
		if (slashVisible || !textareaEl) {
			mentionQuery = null;
			return;
		}
		const before = input.slice(0, textareaEl.selectionStart);
		mentionQuery = parseActiveMentionQuery(before);
	}

	/**
	 * 插入 @mention(策略 A:只写路径字面量)。
	 * 供菜单选中与 main.ts file-menu 调用。
	 */
	export function insertMention(path: string) {
		if (!isSafeVaultMentionPath(path)) {
			new Notice(tNow('chat.mention.absoluteRejected'), 4000);
			return;
		}
		if (!mentionPaths.includes(path)) {
			mentionPaths = [...mentionPaths, path];
		}
		const token = formatMentionToken(path);
		if (textareaEl && mentionQuery !== null) {
			const start = textareaEl.selectionStart;
			const before = input.slice(0, start);
			const at = before.lastIndexOf('@');
			if (at >= 0) {
				const afterCursor = input.slice(start);
				input = before.slice(0, at) + token + afterCursor;
				requestAnimationFrame(() => {
					if (!textareaEl) return;
					const pos = at + token.length;
					textareaEl.focus();
					textareaEl.setSelectionRange(pos, pos);
				});
			} else {
				input = `${input}${token}`;
			}
		} else {
			const sep = !input || /[\s\n]$/.test(input) ? '' : ' ';
			input = `${input}${sep}${token}`;
		}
		mentionQuery = null;
		mentionItems = [];
	}

	function removeMention(path: string) {
		mentionPaths = mentionPaths.filter((p) => p !== path);
		const re = new RegExp(`@${escapeRegExp(path)}(\\s)?`, 'g');
		input = input.replace(re, '').replace(/ {2,}/g, ' ');
	}

	/**
	 * 从 textarea 文本重建 chip — 手动删掉 @path 时 strip 同步消失。
	 */
	function syncMentionPathsFromInput() {
		mentionPaths = extractMentions(input).filter(isSafeVaultMentionPath);
	}

	// 性能:debounce ≥80ms;只扫 path 列表,零 readFile
	$effect(() => {
		const q = mentionQuery;
		if (q === null || slashVisible) {
			mentionItems = [];
			return;
		}
		const timer = setTimeout(() => {
			const paths = plugin.app.vault.getMarkdownFiles().map((f) => f.path);
			mentionItems = suggestMentions(q, paths);
		}, 80);
		return () => clearTimeout(timer);
	});

	function handleAgentError(am: Message, code: string, message: string, toolName?: string) {
		if (code === 'CANCELLED') {
			am.cancelled = true;
			return;
		}
		triggerErrorHold();
		// 关键路径:工具相关错误优先附到最近一个 calling 状态的同名工具段
		if (code === 'TOOL_ERROR' || code === 'TOOL_DENIED' || code === 'INDEX_NOT_READY') {
			if (toolName) {
				markToolFailed(am, toolName, message);
				return;
			}
		}
		am.chatError = formatChatError(code, message);
	}

	// ==================== 斜杠命令 ====================
	function executeSlashCommand(item: SlashMenuItem) {
		if (slashSelectionLandsInInput(item)) {
			const filled = item.kind === 'skill' ? `/${item.name} ` : `${item.name} `;
			completeSlashIntoInput(filled);
			if (item.name === '/goal') new Notice(tNow('slash.goal.usage'), 3500);
			return;
		}
		input = '';
		switch (item.name) {
			case '/new':
				void createNewSession();
				break;
			case '/compact':
				handleCompact();
				break;
			case '/model':
				openProfileMenu();
				break;
			case '/reindex':
				plugin.indexController.reindex().catch((err) => devLogger.error('index', '/reindex 失败', err));
				break;
		}
	}

	/** Tab 补全斜杠命令名,光标落到末尾,不执行 */
	function completeSlashIntoInput(filled: string): void {
		input = filled;
		void tick().then(() => {
			if (!textareaEl) return;
			textareaEl.focus();
			const pos = filled.length;
			textareaEl.setSelectionRange(pos, pos);
		});
	}

	/** 状态抽屉「记忆管理」入口 → 打开 MemoryModal */
	function openMemory(): void {
		plugin.openMemoryModal();
	}

	/** 状态抽屉「目标」入口 → 打开 GoalManageModal */
	function openGoalManage(): void {
		plugin.openGoalManageModal();
	}

	function openExtensions(): void {
		plugin.openSkillManageModal();
	}

	/** MCP 工具展示名 — 用配置 label 替代裸 server id */
	function resolveMcpServerLabel(id: string): string {
		return plugin.settings.mcpServers.find((s) => s.id === id)?.label ?? id;
	}

	function openFeedback(): void {
		new FeedbackModal(plugin.app, plugin).open();
	}

	function openSponsor(): void {
		void openSponsorPage();
	}

	/** 从 persistence 重水合 compact 分隔(与 runCompactInChat 成功路径一致)。 */
	async function rehydrateCompactMarkersInUi(live: RunEventCtx): Promise<number | undefined> {
		const { targetSessionId } = live;
		if (targetSessionId !== sessionId) return;
		const ctx = plugin.createContext();
		await ctx.load(targetSessionId);
		const hydrated = await hydrateSessionMessages(ctx.getTranscript(), plugin.attachments, targetSessionId, {
			markers: ctx.getCompactMarkers(),
			live,
			resolveMcpServerLabel,
		});
		if (targetSessionId !== sessionId || runCtxBySession.get(targetSessionId) !== live) return;
		messages = hydrated;
		live.am = messages[messages.length - 1]!;
		lastCiteSearchResults = latestCiteSearchResults(messages);
		return ctx.tokenCount();
	}

	async function runCompactInChat(opts: { auto: boolean; controller?: AbortController }, targetSessionId = sessionId) {
		// 关键路径:防止 slash + StatusDrawer 与自动压并发;压缩门控按目标会话判定。
		// 等待位晋升时只有排队票据，尚无生成任务，仍需执行发送前压缩。
		if (registry.hasCompacting(targetSessionId) || registry.get(targetSessionId).status === 'running') return;
		if (!opts.auto && registry.hasActiveRun(targetSessionId)) return;

		registry.markCompacting(targetSessionId);
		const controller = opts.controller ?? new AbortController();
		compactControllers.set(targetSessionId, controller);
		const runningId = newMessageId();
		if (sessionId === targetSessionId) {
			isCompacting = true;
			messages = [
				...messages,
				{ id: runningId, role: 'compact', compactPhase: 'running', segments: [] },
			];
		}

		try {
			const ctx = plugin.createContext();
			const result = await compactSession(
				ctx,
				plugin.llm,
				targetSessionId,
				plugin.settings.promptOverrides,
				{ signal: controller.signal },
			);
			if (result.skipped) {
				plugin.breadcrumbs?.mark('compact.result', targetSessionId, 'skip;reason=short');
				if (sessionId === targetSessionId) {
					messages = messages.filter((m) => m.id !== runningId);
					if (!opts.auto) {
						new Notice(tNow('chat.compact.tooShort'), 2500);
					}
				}
				return;
			}
			compactCircuit.succeed(targetSessionId);
			plugin.breadcrumbs?.mark('compact.result', targetSessionId, 'ok');
			// 关键路径:切场后只写 persistence,不把旧场 hydrate 进新场 UI
			if (sessionId !== targetSessionId) return;
			await ctx.load(targetSessionId);
			const hydrated = await hydrateSessionMessages(ctx.getTranscript(), plugin.attachments, targetSessionId, {
				markers: ctx.getCompactMarkers(),
				resolveMcpServerLabel,
			});
			if (sessionId !== targetSessionId) return;
			messages = hydrated;
			lastCiteSearchResults = latestCiteSearchResults(messages);
			if (!opts.auto) {
				new Notice(tNow('chat.compacted'), 2500);
			}
			plugin.userStatus.patchContextUsage({
				usedTokens: ctx.tokenCount(),
				maxTokens: getEffectiveChatModelMaxTokens(plugin.settings),
				source: 'estimate',
			});
		} catch (err) {
			// 关键路径:用户主动停止不是故障 —— 不弹失败提示,也不计入熔断。
			if (controller.signal.aborted) {
				if (sessionId === targetSessionId) {
					messages = messages.filter((m) => m.id !== runningId);
				}
				return;
			}
			compactCircuit.fail(targetSessionId);
			const message = err instanceof Error ? err.message : String(err);
			const failReason = message.replace(/\n/g, ' ').replace(/\|/g, '_').slice(0, 80);
			plugin.breadcrumbs?.mark('compact.result', targetSessionId, `fail;reason=${failReason}`);
			if (sessionId === targetSessionId) {
				messages = messages.map((m) =>
					m.id === runningId ? { ...m, compactPhase: 'failed' as const } : m,
				);
				if (!opts.auto) {
					new Notice(tNow('chat.error.compactFailed', { message }), 5000);
				}
				if (compactFailTimer !== null) window.clearTimeout(compactFailTimer);
				compactFailTimer = window.setTimeout(() => {
					compactFailTimer = null;
					if (sessionId === targetSessionId) {
						messages = messages.filter((m) => m.id !== runningId);
					}
				}, 2500);
			}
		} finally {
			if (sessionId === targetSessionId) isCompacting = false;
			compactControllers.delete(targetSessionId);
			registry.unmarkCompacting(targetSessionId);
			if (controller.signal.aborted) pendingPump.delete(targetSessionId);
			// 关键路径:压缩窗口结束，重泵挂起的派发。
			for (const sid of [...pendingPump]) {
				pendingPump.delete(sid);
				dispatchNextInQueue(sid);
			}
		}
	}

	async function handleCompact() {
		await runCompactInChat({ auto: false });
	}

	// ==================== 发送消息(含 token 三层校准) ====================
	// llmText 只出站给模型(确认引导),气泡与 session JSON 永远用 text
	type SendMessageOpts = {
		text?: string;
		llmText?: string;
		goalRound?: boolean;
		bypassSlashGoal?: boolean;
		/** 队列派发时透传的附件（队首条目自带）；缺省时回退读当前待发送附件（前景发送原逻辑）。 */
		queuedAttachments?: QueuedMessage['attachments'];
		queuedCitations?: KnowledgeCitation[];
		/** pump/队首派发时指定目标会话；前景发送不传（默认走当前 sessionId，行为不变）。 */
		targetSessionId?: string;
		/** 派发认领票据（队首条目 id）；守卫通过后凭此移除队首，期间被停止/清空则无声结束。 */
		queuedId?: string;
		/** 晋升发送跳过重复入队，认领队首前再确认并发名额。 */
		promoted?: boolean;
	};

	/** 工具结果、推理、图片均已按本步实际出站内容投影，不能继续累加上一步的增量。 */
	function resetRequestUsage(ctx: RunEventCtx, estimatedTokens: number) {
		ctx.baselineUsed = estimatedTokens;
		ctx.streamingUsed = 0;
		plugin.userStatus.patchContextUsage({
			usedTokens: estimatedTokens, maxTokens: ctx.maxTokens, attachmentTokens: 0, source: 'streaming',
		});
	}

	/**
	 * Agent 事件消费体 — 由 sendMessage 消费循环与切回重放共用。
	 * 关键路径:纯搬运（原消费守卫内的 switch 原样迁移），调用方保证仅当前会话调用；
	 * 后台 run 的事件走 registry 缓冲，不进此函数。
	 */
	async function applyAgentEvent(ctx: RunEventCtx, event: AgentEvent): Promise<void> {
		switch (event.type) {
			case 'message.start':
				if (event.payload.role === 'assistant') runStep = ++ctx.step;
				break;
			case 'compact.applied': {
				if (event.payload.sessionId !== ctx.targetSessionId) break;
				const compactedTokens = await rehydrateCompactMarkersInUi(ctx);
				if (compactedTokens === undefined || ctx.targetSessionId !== sessionId || abortController !== ctx.ac) break;
				// 溢出后重试时，用户消息和图片引用已在投影中。
				ctx.baselineUsed = compactedTokens;
				ctx.streamingUsed = 0;
				plugin.userStatus.patchContextUsage({ usedTokens: ctx.baselineUsed, source: 'estimate' });
				scrollToBottom();
				break;
			}
			case 'message.request':
				llmRequestInFlight = ctx.requestInFlight = true;
				if (event.payload.estimatedTokens != null) {
					resetRequestUsage(ctx, event.payload.estimatedTokens);
				}
				break;
			case 'message.delta':
				llmRequestInFlight = ctx.requestInFlight = false;
				if (event.payload.reasoning) {
					appendThink(ctx.am, event.payload.reasoning);
					ctx.streamingUsed += estimateTokens(event.payload.reasoning);
				} else if (event.payload.text) {
					appendText(ctx.am, event.payload.text);
					ctx.streamingUsed += estimateTokens(event.payload.text);
				}
				// 第 2 层:流式中累计校准
				plugin.userStatus.patchContextUsage({
					usedTokens: ctx.baselineUsed + ctx.streamingUsed,
					maxTokens: ctx.maxTokens,
					source: 'streaming',
				});
				scrollToBottom();
				break;
			case 'tool.call':
				llmRequestInFlight = ctx.requestInFlight = false;
				ctx.lastToolName = event.payload.name;
				if (sessionGoal?.status === 'active') {
					goalRoundSteps = ++ctx.goalSteps;
				}
				appendToolCall(ctx.am, {
					name: event.payload.name,
					displayName: formatToolDisplayName(event.payload.name, event.payload.args, {
						resolveMcpServerLabel,
					}),
					args: event.payload.args,
					argsIssue: event.payload.argsIssue,
					status: 'calling',
					startAt: Date.now(),
				});
				scrollToBottom();
				break;
			case 'tool.result':
				attachToolResult(ctx.am, event.payload.name, event.payload.result, event.payload.argsIssue);
				scrollToBottom();
				break;
			case 'search.result':
				// 空数组表示本回合最新 search 无可用结果 — 清掉旧 chip / 精排标记
				ctx.am.searchResults = event.payload.results.length
					? event.payload.results
					: undefined;
				ctx.am.searchReranked = event.payload.results.length
					? event.payload.reranked
					: false;
				// 跟进回合可能不再 search;保留最近一次供正文 [n] 挂钩
				if (event.payload.results.length) {
					lastCiteSearchResults = event.payload.results;
				}
				scrollToBottom();
				break;
			case 'message.end': {
				llmRequestInFlight = ctx.requestInFlight = false;
				const {
					completed,
					tokens,
					promptTokens,
					completionTokens,
					stepPromptTokens,
					stepCompletionTokens,
				} = event.payload;
				ctx.postTurnUsedTokens = tokens;
				ctx.turnCompleted = completed === true && !event.payload.localHandoff;
				const apiUsed = resolveApiUsedTokens(event.payload);
				if (apiUsed != null || stepPromptTokens != null || stepCompletionTokens != null) {
					ctx.am.tokenUsage = {
						promptTokens: promptTokens ?? stepPromptTokens ?? 0,
						completionTokens: completionTokens ?? stepCompletionTokens ?? 0,
					};
				}
				plugin.userStatus.patchContextUsage({
					usedTokens: tokens,
					maxTokens: ctx.maxTokens,
					attachmentTokens: 0,
					source: 'estimate',
				});
				sessionDirty = true;
				if (ctx.turnCompleted && !ctx.turnFailed && !ctx.ac.signal.aborted) void maybeGenerateTitle();
				void refreshSessionIndex();
				break;
			}
			case 'error':
				llmRequestInFlight = ctx.requestInFlight = false;
				handleAgentError(ctx.am, event.payload.code, event.payload.message, ctx.lastToolName);
				break;
		}
	}

	/**
	 * 队首派发（唯一派发入口）：认领与提交分离，切换/压缩窗口只挂起不丢。
	 * 关键路径:此处只窥视不移除；真正的移除是 sendMessage 全部守卫通过后的认领提交点。
	 * 同一同步块内完成检查，守卫与提交点之间无交织，不存在复判丢失。
	 * 关键路径:存活判定按 run 上下文（live loop）而非 registry.hasActiveRun —
	 * park 会话的 waiting 态是 registry-active（入队路由所需），用 hasActiveRun 会永远拦住晋升；
	 * 无循环的 waiting 会话才能被 promoted 认领，有循环的由自己的 finally 排空（防双跑）。
	 */
	function dispatchNextInQueue(sid: string): void {
		if (runCtxBySession.has(sid)) return;
		const head = registry.peekQueue(sid);
		if (!head || head.needsReview) return;
		if (switching || registry.hasCompacting(sid)) {
			pendingPump.add(sid);
			return;
		}
		// 异步准备期间名额可能变化，提交时还会复查。
		void sendMessage({ text: head.text, queuedAttachments: head.attachments, queuedCitations: head.citations, targetSessionId: sid, queuedId: head.id, promoted: true });
	}

	/**
	 * 等待位派发：轮询各会话，把队首交给出闲名额。
	 * 关键路径:claimed 跨会话累计，名额按 maxConcurrentSessions 核算；晋升走唯一入口 dispatch。
	 */
	function pumpWaitingRuns(): void {
		if (switching) return;
		const max = maxConcurrentSessions(plugin.settings);
		let claimed = 0;
		const ids = new Set(registry.withPendingSessions(savedSessionEntries).map(entry => entry.id));
		if (sessionId) ids.add(sessionId);
		for (const id of ids) {
			const st = registry.get(id);
			if (st.status !== 'waiting') continue;
			// 关键路径:空队 waiting 是脏状态（循环已死），落到 stopped，别让后续发送永远入队。
			if (st.queue.length === 0) {
				registry.finishRun(id, 'stopped');
				continue;
			}
			if (registry.runningCount() + claimed >= max) return;
			// 关键路径:先占名额再派发；派发内部挂起（压缩中）时名额多计，偏保守、无丢失。
			claimed += 1;
			pendingPump.delete(id);
			dispatchNextInQueue(id);
		}
	}

	/**
	 * 后台终局 Notice：仅当终局会话不是当前查看会话时提示。
	 */
	function maybeNotifyBackgroundSession(finishedSessionId: string): void {
		if (finishedSessionId === sessionId) return;
		const st = registry.get(finishedSessionId);
		if (st.status === 'failed') {
			plugin.userNotice.toastError(tNow('chat.session.bgFailed', { short: shortTitleOf(finishedSessionId) }), 8000);
			return;
		}
		if (st.status === 'done' && registry.shouldNotifyDrain(finishedSessionId)) {
			plugin.userNotice.toast(tNow('chat.session.bgDone', { short: shortTitleOf(finishedSessionId) }), 4000);
		}
	}

	function clearRetryCountdown(): void {
		if (retryCountdownTimer != null) {
			window.clearInterval(retryCountdownTimer);
			retryCountdownTimer = null;
		}
	}

	function handleRetryWait(state: LlmRetryWait | null): void {
		clearRetryCountdown();
		retryWait = state;
		if (state == null) {
			retryRemainingMs = 0;
			return;
		}
		if (state.phase === 'backoff') {
			const deadline = Date.now() + state.delayMs;
			const tick = (): void => {
				retryRemainingMs = Math.max(0, deadline - Date.now());
			};
			tick();
			// 250ms 一跳：够平滑，又不至于每秒刷 4 次 i18n
			retryCountdownTimer = window.setInterval(tick, 250);
		} else {
			retryRemainingMs = 0;
		}
	}

	async function sendMessage(opts?: SendMessageOpts) {
		refreshKeyState();
		const targetSessionId = opts?.targetSessionId ?? sessionId;
		// 关键路径:pump/队首派发带显式 target（dispatched），跳过“目标必须等于当前视图”类守卫；
		// 前景发送不传 target，行为与原来完全一致。
		const dispatched = opts?.targetSessionId !== undefined;
		const citations=dispatched ? opts?.queuedCitations : opts?.text ? undefined : citationDrafts.get(targetSessionId);
		const draft=(opts?.text ?? input).trim();
		const text = draft || (citations?.length ? tNow('knowledge.refOnly') : '');
		if (citations?.length) {
			const valid=await plugin.knowledgeLaunch.validDraft(targetSessionId,citations);
			if (!dispatched && (targetSessionId!==sessionId || input.trim()!==draft || citations!==citationDrafts.get(targetSessionId))) return;
			if (!valid) {await withdrawReferences(targetSessionId,citations,opts?.queuedId);return;}
		}
		// 关键路径:压缩门控按目标会话判定(前景发送目标即当前视图);派发沿用挂起重泵语义。
		if (!text || switching || !sessionId || registry.hasCompacting(targetSessionId)) {
			// 关键路径:派发在提交前被目标会话压缩拦下 — 留队并挂起，compact 收尾时重泵（不丢）。前景发送保持原行为。
			if (dispatched) pendingPump.add(targetSessionId);
			return;
		}

		if (!opts?.bypassSlashGoal && !citations?.length) {
			const slashGoal = parseSlashGoalInput(text);
			if (slashGoal) {
				// 关键路径:带参数的 /goal 已脱离菜单,必须在发模型前拦下;先对话确认再落盘
				if (!opts?.text) input = '';
				if (slashGoal.timeLimitIgnored) {
					new Notice(tNow('slash.goal.timeLimitIgnored'), 4000);
				}
				if (!slashGoal.objective) {
					input = '/goal ';
					new Notice(tNow('slash.goal.usage'), 3500);
					return;
				}
				try {
					const incomplete = await plugin.goalStore.findIncomplete();
					if (incomplete) {
						await sendMessage({
							text: `/goal ${slashGoal.objective}`,
							llmText: composeGoalConflictSteer(
								incomplete.objective,
								slashGoal.objective,
							),
							bypassSlashGoal: true,
							// 关键路径:后台派发的 /goal 递归必须留在同一目标会话，不可回落到当前视图；
							// 认领票据与晋升标记一并透传，否则复用文本会重复入队、park 会重复挂起。
							...(dispatched ? { targetSessionId } : {}),
							...(opts?.queuedId ? { queuedId: opts.queuedId } : {}),
							...(opts?.promoted ? { promoted: true } : {}),
						});
						return;
					}
					await sendMessage({
						text: `/goal ${slashGoal.objective}`,
						llmText: composeGoalCreateSteer(
							slashGoal.objective,
							plugin.settings.goalMaxRounds,
						),
						bypassSlashGoal: true,
						// 关键路径:后台派发的 /goal 递归必须留在同一目标会话，不可回落到当前视图；
						// 认领票据与晋升标记一并透传，否则复用文本会重复入队、park 会重复挂起。
						...(dispatched ? { targetSessionId } : {}),
						...(opts?.queuedId ? { queuedId: opts.queuedId } : {}),
						...(opts?.promoted ? { promoted: true } : {}),
					});
					return;
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					new Notice(tNow('notice.operationFailed', { message }));
					return;
				}
			}
		}

		// 策略 A:发送文本以 textarea 为准(含 @path 字面量);extractMentions 仅开发日志,零 readFile
		const mentioned = extractMentions(text).filter(isSafeVaultMentionPath);
		if (mentioned.length > 0) {
			devLogger.info('agent', `@mention 发送路径: ${mentioned.join(', ')}`);
		}

		const currentGate = evaluateChatSendGate(plugin.settings, get(statusStore), {
			hasChatApiKey: hasChatApiKey(plugin.app, plugin.settings),
		});
		if (!currentGate.canSend) return;
		plugin.breadcrumbs?.mark('send.enqueue', targetSessionId);

		// 关键路径:派发携带队首附件；前景发送沿用待发送附件（原逻辑）。
		// 派发路径附件由队首条目显式给出（可能为空数组），不得回退读当前附件栏防偷附件。
		const currentAttachments = dispatched
			? (opts?.queuedAttachments ?? [])
			: get(attachmentStore).map((a) => ({
					fileName: a.fileName,
					mimeType: a.mimeType,
					base64: a.base64,
					estimatedTokens: a.estimatedTokens,
				}));
		// 关键路径:按目标会话判定入队（派发必须查 target，不能查当前视图）。
		// 晋升发送跳过本分支（名额已预留，直接开跑）。
		if (!opts?.promoted && routeSend(registry.hasActiveRun(targetSessionId)) === 'enqueue') {
			registry.enqueue(targetSessionId, text, currentAttachments.length > 0 ? currentAttachments : undefined, citations);
			if (citations?.length) citationDrafts.delete(targetSessionId);
			if (!opts?.text) {
				input = '';
				mentionPaths = [];
				mentionQuery = null;
				mentionItems = [];
			}
			sessionMenuOpen = false;
			sendSparkTick += 1;
			plugin.userStatus.clearAttachments();
			syncCurrentRunUi();
			return;
		}
		// R1 park:无活跃 run 但并发已满 → 入队挂起，不起 loop、不落气泡、不调 ask。
		// 晋升发送跳过本判定（名额已由 pump/终局预留）。
		if (!opts?.promoted && decidePlacement(registry.runningCount(), maxConcurrentSessions(plugin.settings)) === 'waiting') {
			registry.enqueue(targetSessionId, text, currentAttachments.length > 0 ? currentAttachments : undefined, citations);
			if (citations?.length) citationDrafts.delete(targetSessionId);
			if (!registry.hasActiveRun(targetSessionId)) {
				registry.startRun(targetSessionId, 'waiting', null);
				// 一次性超限提示：仅新进入 waiting 时弹；已在 waiting 的后续发送走上面的进队分支，不重复。
				plugin.userNotice.toast(tNow('chat.session.waitingStatic'), 4000);
			}
			if (!opts?.text) {
				input = '';
				mentionPaths = [];
				mentionQuery = null;
				mentionItems = [];
			}
			sessionMenuOpen = false;
			sendSparkTick += 1;
			if (!dispatched) plugin.userStatus.clearAttachments();
			syncCurrentRunUi();
			return;
		}

		const maxTokens = getEffectiveChatModelMaxTokens(plugin.settings);
		const attachmentTokens = currentAttachments.reduce((s, a) => s + (a.estimatedTokens ?? FALLBACK_IMAGE_TOKENS), 0);

		// 关键路径:发送前先压 — 尚未 push 本条 user,符合 spec
		let preCtx = plugin.createContext();
		await preCtx.load(targetSessionId);
		// 关键路径:派发发送在认领时已判定过切换/压缩，只拦切换与压缩；
		// 前景发送保持原三条件不变。
		if (switching || registry.hasCompacting(targetSessionId)) {
			// 关键路径:派发在认领提交前被切换/压缩拦下 — 留队并挂起，transition/compact 收尾时重泵（不丢）。
			if (dispatched) pendingPump.add(targetSessionId);
			return;
		}
		if (!dispatched && (targetSessionId !== sessionId || isRunning)) return;
		plugin.breadcrumbs?.mark('send.precheck', targetSessionId, preCtx.getTranscript().length);
		const withReferences=[text,...(citations??[]).map(c=>c.markdown)].join('\n\n');
		const preSendTokens = preCtx.tokenCount() + attachmentTokens + estimateTokens(opts?.llmText ?? withReferences);
		const preSendPercentage = maxTokens > 0 ? Math.round((preSendTokens / maxTokens) * 100) : 0;
		const willPreSendCompact = decidePreSendCompact({
			enabled: plugin.settings.autoCompactEnabled !== false,
			percentage: preSendPercentage,
			circuitOpen: compactCircuit.isOpen(targetSessionId),
			// 关键路径:派发送走目标会话的 registry 状态判定；前景调用保持原 mirror 行为。
			isRunning: dispatched ? registry.get(targetSessionId).status === 'running' : isRunning,
			isCompacting: dispatched ? registry.hasCompacting(targetSessionId) : isCompacting,
		});
		plugin.breadcrumbs?.mark(
			'compact.decide',
			targetSessionId,
			`action=${willPreSendCompact ? 'summary' : 'none'};pct=${preSendPercentage};used=${preSendTokens};max=${maxTokens};source=estimate`,
		);
		let compactPathTaken = false;
		if (willPreSendCompact) {
			plugin.breadcrumbs?.mark('send.compact', targetSessionId);
			// 发送前取消压缩也取消本次派发，输入、附件或未认领队首仍留给用户。
			const controller = new AbortController();
			await runCompactInChat({ auto: true, controller }, targetSessionId);
			if (controller.signal.aborted) return;
			compactPathTaken = true;
		}
		// 关键路径:compact 写在另一份 ContextManager 上;同 id load 是 no-op,旧 preCtx 看不到 marker
		preCtx = await reloadPreloadedContextAfterCompact(
			compactPathTaken,
			preCtx,
			() => plugin.createContext(),
			targetSessionId,
		);

		// 关键路径:派发发送在认领时已判定过切换/压缩，只拦切换与压缩；
		// 前景发送保持原三条件不变。
		if (switching || registry.hasCompacting(targetSessionId)) {
			// 关键路径:派发在认领提交前被切换/压缩拦下 — 留队并挂起，transition/compact 收尾时重泵（不丢）。
			if (dispatched) pendingPump.add(targetSessionId);
			return;
		}
		if (!dispatched && (targetSessionId !== sessionId || isRunning)) return;

		const leadingSkill = citations?.length ? null : matchLeadingSkill(text, slashSkills.map((skill) => skill.name));
		let modelMessage = opts?.llmText;
		if (leadingSkill) {
			const skill = plugin.skillRegistry.get(leadingSkill.name);
			if (skill && plugin.skillRegistry.isEnabled(leadingSkill.name)) {
				plugin.skillRegistry.activate(leadingSkill.name);
				preCtx.appendSkillInstructions(leadingSkill.name, skill.instructions);
				await preCtx.save();
				if (!leadingSkill.rest && !modelMessage) {
					modelMessage = skillInvokeTexts(leadingSkill.name).llmText;
				}
			}
		}

		// 预压缩和加载会话都可能等待。复查完成后才认领队列和写入对话。
		if (citations?.length) {
			const valid=await plugin.knowledgeLaunch.validDraft(targetSessionId,citations);
			if (!dispatched && (input.trim()!==draft || citations!==citationDrafts.get(targetSessionId))) return;
			if (!valid) {await withdrawReferences(targetSessionId,citations,opts?.queuedId);return;}
		}

		// 关键路径:派发发送在认领时已判定过切换/压缩，只拦切换与压缩；
		// 前景发送保持原三条件不变。
		if (switching || registry.hasCompacting(targetSessionId)) {
			// 关键路径:派发在认领提交前被切换/压缩拦下 — 留队并挂起，transition/compact 收尾时重泵（不丢）。
			if (dispatched) pendingPump.add(targetSessionId);
			return;
		}
		if (!dispatched && (targetSessionId !== sessionId || isRunning)) return;

		// 关键路径:派发认领提交点 — 全部守卫通过后才移除队首；
		// 期间被停止/清空则无声结束，不开跑（消息已不在队里，不重泵）。
		if (opts?.queuedId) {
			const head = registry.peekQueue(targetSessionId);
			if (!head || head.id !== opts.queuedId || head.needsReview) return;
			// 压缩或复核引用会让出执行权。名额已被占用时，保留原队首等待下一次派发。
			if (registry.runningCount() >= maxConcurrentSessions(plugin.settings)) {
				if (!registry.hasActiveRun(targetSessionId)) {
					registry.startRun(targetSessionId, 'waiting', null);
					syncCurrentRunUi();
				}
				return;
			}
			const claimed = registry.removeQueuedMessage(targetSessionId, opts.queuedId);
			if (!claimed || claimed.needsReview) return;
			// 关键路径:队首认领移除队列 — 刷新队列区/行徽（后续 startRun 会再刷一次，幂等）。
			refreshQueueUi();
		}

		if (!dispatched && citations?.length) citationDrafts.delete(targetSessionId);
		// 关键路径:用 push + 从数组中取出 Proxy 引用,触发细粒度 DOM 更新
		// 关键路径:后台派发不碰当前视图的气泡 — 用游离 assistant 占位承接事件对象；
		// 切回时重用本轮用户消息和助手消息，避免把已消费的步骤覆盖为空列表。
		const isBackgroundSend = dispatched && targetSessionId !== sessionId;
		const wasEmpty = !isBackgroundSend && emptySession;
		const userBubbleId = newMessageId();
		const user: Message = {
			id: userBubbleId,
			role: 'user',
			segments: [{ type: 'text', text }],
			attachments: currentAttachments.length > 0 ? currentAttachments : undefined,
			createdAt: Date.now(),
		};
		if (!isBackgroundSend) {
			messages.push(user);
			messages.push({ id: newMessageId(), role: 'assistant' as const, segments: [], createdAt: Date.now() });
		}
		if (wasEmpty) {
			echoEnterToken += 1;
		}
		let am: Message;
		if (!isBackgroundSend) {
			am = messages[messages.length - 1] as Message;
		} else {
			am = { id: newMessageId(), role: 'assistant' as const, segments: [], createdAt: Date.now() };
		}

		// 关键路径:入队成功后递增令牌触发火花;gate 早退与 Stop 不触发。
		sendSparkTick += 1;

		if (!opts?.text) {
			input = '';
			mentionPaths = [];
			mentionQuery = null;
			mentionItems = [];
		}
		sessionMenuOpen = false;
		// 修复:预览栏跟输入框一起清空。附件已拷进 currentAttachments 与用户气泡,
		// 不必等整轮 LLM 结束(否则发送后预览还挂着直到全文渲染完)。
		// 关键路径:派发发送消费的是队首附件，不动当前待发送附件栏。
		if (!dispatched) plugin.userStatus.clearAttachments();
		// 关键路径:先挂 abortController 再翻 isRunning，避免停钮已显示但 abort 仍为 null
		const ac = new AbortController();
		// 晋升发送已在认领队首前同步复核名额。
		const placement = opts?.promoted ? 'running' : decidePlacement(registry.runningCount(), maxConcurrentSessions(plugin.settings));
		// 关键路径:上轮后台终局已落盘，不能将其残留事件重放到队列中的下一轮。
		registry.drainBufferedEvents(targetSessionId);
		const runId = registry.startRun(targetSessionId, placement, ac);
		// 关键路径:run 启动改变运行态 — 刷新菜单行徽/chip 计数（后台派发同样刷新）。
		refreshQueueUi();
		// 关键路径:镜像只反映当前会话 — 后台派发不碰 abortController/isRunning（切回时 syncCurrentRunUi 重算）。
		if (!isBackgroundSend) {
			abortController = ac;
			isRunning = true;
		}
		if (!isBackgroundSend) {
			llmRequestInFlight = false;
			runStep = 0;
			goalRoundSteps = 0;
		}
		// 关键路径:不在此 patch model=checking — 否则 StatusStrip「思考中」
		// 与 MessageList 打字指示双重叠;model 状态只由 FeedbackController 维护。

		// 按压缩后的投影，加上即将发送的正文与附件。
		const baselineUsed = preCtx.tokenCount() + estimateTokens(modelMessage ?? withReferences) + attachmentTokens;
		// 关键路径:用量条只反映当前视图 — 后台发送不 patch 全局用量。
		if (!isBackgroundSend) {
			plugin.userStatus.patchContextUsage({
				usedTokens: baselineUsed,
				maxTokens,
				attachmentTokens: 0,
				source: 'estimate',
			});
		}

		// 关键路径:run 上下文随 run 创建 — 消费循环与切回重放共用此份，后台 run 各持一份。
		const ctx: RunEventCtx = {
			targetSessionId,
			runId,
			ac,
			am,
			user,
			priorUsers: preCtx.getTranscript().filter(m => m.role === 'user').length,
			step: 0,
			goalSteps: 0,
			requestInFlight: false,
			maxTokens,
			baselineUsed,
			streamingUsed: 0,
			lastToolName: undefined,
			turnCompleted: false,
			turnFailed: false,
			postTurnUsedTokens: undefined,
		};
		runCtxBySession.set(targetSessionId, ctx);

		// 关键路径:用户发新消息,强制滚到底(忽略之前的手动上滑) — 后台发送不拽动当前视图。
		if (!isBackgroundSend) forceScrollToBottom();

		let referencesDispatched = false;
		let requestStep = 0;
		try {
			// 关键路径(S-VISION v1.3):发送前 write-once 落盘,ask 只传 KB 级引用;
			// base64 来自入队前拷贝的 currentAttachments,不读 pending 队列(队列已清空)
			const refs: AttachmentRef[] = [];
			for (const att of currentAttachments) {
				const ref = await plugin.attachments.save(targetSessionId, att);
				refs.push({ ...ref, estimatedTokens: att.estimatedTokens ?? FALLBACK_IMAGE_TOKENS });
			}
			const events = plugin.ask(
				targetSessionId,
				text,
				ac.signal,
				refs.length > 0 ? refs : undefined,
				{
					...(opts?.goalRound ? { goalRound: true } : {}),
					...(modelMessage && modelMessage !== text ? { modelMessage } : {}),
					preloadedContext: preCtx,
					resolveReferences: citations?.length ? async()=>{
						if (!await plugin.knowledgeLaunch.validDraft(targetSessionId,citations)) return;
						if (ac.signal.aborted || !registry.isRunTokenCurrent(targetSessionId,runId)) return;
						return citations.map(c=>c.markdown).join('\n\n');
					} : undefined,
					// 复核通过后仍可能因超窗被拦下，真正派发时才消费引用草稿。
					onReferencesDispatched: citations?.length ? (estimatedTokens) => {
						referencesDispatched = true;
						const step = requestStep;
						const update = () => {
							if (!registry.isRunTokenCurrent(targetSessionId, runId)) return;
							if (targetSessionId === sessionId) resetRequestUsage(ctx, estimatedTokens);
							else registry.bufferEvent(targetSessionId, {
								type: 'message.request', payload: { step, estimatedTokens },
							} satisfies AgentEvent);
						};
						if (ctx.replaying) void ctx.replaying.then(update);
						else update();
					} : undefined,
					onRetryWait: (state) => {
						if (targetSessionId === sessionId && abortController === ac) handleRetryWait(state);
					},
				},
			);

			for await (const event of events) {
				// 关键路径:run token 路由 — stale 循环直接退出；非当前会话的事件进缓冲不断流。
				// 修复:切回时先消费积压的工具调用，再处理新结果。
				if (ctx.replaying) await ctx.replaying;
				if (!registry.isRunTokenCurrent(targetSessionId, runId)) break;
				if (event.type === 'message.request') requestStep = event.payload.step;
				// 失败属于本轮执行，不能依赖前台视图消费事件。
				if (event.type === 'error') ctx.turnFailed = true;
				if (targetSessionId !== sessionId) {
					registry.bufferEvent(targetSessionId, event);
					continue;
				}
				await applyAgentEvent(ctx, event);
			}
		} catch (err) {
			ctx.turnFailed = true;
			if (targetSessionId === sessionId && abortController === ac) {
				if (ac.signal.aborted) {
					ctx.am.cancelled = true;
				} else {
					const message = err instanceof Error ? err.message : String(err);
					handleAgentError(ctx.am, 'LLM_ERROR', message);
				}
			}
		} finally {
			if (ctx.replaying) await ctx.replaying;
			// 调用前失败时恢复原稿，已发出的轮次不回退。保留后续队列，也不改写用户新输入的内容。
			if (citations?.length && !referencesDispatched && !ac.signal.aborted &&
				registry.isRunTokenCurrent(targetSessionId, runId)) {
				const retained = await remainingReferences(targetSessionId, citations);
				if (!ac.signal.aborted && registry.isRunTokenCurrent(targetSessionId, runId)) {
					registry.restoreForReview(targetSessionId, text, currentAttachments, retained);
					if (targetSessionId === sessionId) messages = messages.filter(m => m.id !== userBubbleId);
					ctx.turnFailed = true;
				}
			}
			// 关键路径:stale 终局直接跳过（譬如 stop 后重发覆盖了 runId），不碰新 run 的上下文与队列。
			if (registry.isRunTokenCurrent(targetSessionId, runId)) {
				runCtxBySession.delete(targetSessionId);
				const failed = ctx.turnFailed || ac.signal.aborted;
				if (ac.signal.aborted) {
					registry.finishRun(targetSessionId, 'stopped');
				} else {
					// 注：plan 原文三元写反（failed 为 true 记 done），按正确语义实现。
					registry.finishRun(targetSessionId, failed ? 'failed' : 'done');
				}
				clearRetryCountdown();
				retryWait = null;
				retryRemainingMs = 0;
				if (targetSessionId === sessionId) {
					scrollToBottom();
					syncCurrentRunUi();
				}
				// 关键路径:严格轮边界 — 队首派发 + 等待位 pump + 后台 Notice。
				// 派发认领在前（窥视），真正的移除在 sendMessage 守卫后；切换/压缩窗口只挂起，
				// 由 transition/compact 收尾重泵。hadPending 在派发前取值：有接续则终局未到，不提示。
				const hadPending = registry.peekQueue(targetSessionId) !== undefined;
				dispatchNextInQueue(targetSessionId);
				pumpWaitingRuns();
				if (!hadPending) maybeNotifyBackgroundSession(targetSessionId);
				// 关键路径:终局改变运行态/队列 — 前景与后台一律刷新队列区与行徽。
				refreshQueueUi();
			}
		}

		// finishRun 已收回运行令牌。仅同一轮、同一可见会话可以回写，不覆盖新一轮。
		const finished = registry.get(targetSessionId);
		if (finished.runId !== runId || targetSessionId !== sessionId || switching) return;
		if (ctx.postTurnUsedTokens === undefined) {
			// 停止或异常时可能收不到 message.end，撤回尚未进入下轮的流式估算。
			plugin.userStatus.patchContextUsage({
				usedTokens: preCtx.tokenCount(), maxTokens, attachmentTokens: 0, source: 'estimate',
			});
			return;
		}
		// 有后续排队消息时交给该条的发送前检查，避免两次摘要。
		if (finished.status !== 'done' || finished.queue.length > 0) return;

		// 轮后判断看已落盘历史的出站投影，API 用量只反映刚完成的请求。
		const postTurnPercentage =
			maxTokens > 0 ? Math.round((ctx.postTurnUsedTokens / maxTokens) * 100) : 0;
		const willPostTurnCompact = decidePostTurnCompact({
			enabled: plugin.settings.autoCompactEnabled !== false,
			percentage: postTurnPercentage,
			completed: ctx.turnCompleted && !ctx.turnFailed && !ac.signal.aborted,
			circuitOpen: compactCircuit.isOpen(targetSessionId),
		});
		plugin.breadcrumbs?.mark(
			'compact.decide',
			targetSessionId,
			`action=${willPostTurnCompact ? 'summary' : 'none'};pct=${postTurnPercentage};used=${ctx.postTurnUsedTokens};max=${maxTokens};source=estimate`,
		);
		if (willPostTurnCompact) {
			plugin.breadcrumbs?.mark('send.compact', targetSessionId);
			await runCompactInChat({ auto: true }, targetSessionId);
		}
	}

	function stopGeneration() {
		if (!sessionId) return;
		if (!registry.hasActiveRun(sessionId)) {
			// 关键路径:压缩门控按会话 —— 只停当前会话的压缩,避免空打扰后台压缩。
			if (registry.hasCompacting(sessionId)) compactControllers.get(sessionId)?.abort();
			return;
		}
		abortController?.abort();
		registry.abort(sessionId);
		registry.clearQueue(sessionId);
		registry.finishRun(sessionId, 'stopped');
		runCtxBySession.delete(sessionId);
		refreshQueueUi();
		// 关键路径:压缩与对话共用一个停止入口,否则「停止」后摘要仍在跑。
		// 按会话守卫:只停当前会话的压缩,避免停后台会话的 run 时误杀其压缩。
		if (registry.hasCompacting(sessionId)) compactControllers.get(sessionId)?.abort();
		isRunning = false;
		// 关键路径:finishRun 已使 run token 失效，循环来不及消费 CANCELLED 事件 —
		// 在此直接落已停止标记并复位忙态（原消费守卫/finally 路径的等效行为）。
		llmRequestInFlight = false;
		const tail = messages[messages.length - 1];
		if (tail && tail.role === 'assistant') tail.cancelled = true;
	}

	function showTakeoverConfirm(objective: string): Promise<boolean> {
		return new Promise((resolve) => {
			const modal = new Modal(plugin.app);
			modal.titleEl.setText(tNow('goal.chip.takeoverConfirmTitle'));
			modal.contentEl.createEl('p', {
				text: tNow('goal.chip.takeoverConfirmBody', { objective }),
			});
			const row = modal.contentEl.createDiv({ cls: 'modal-button-container' });
			row.createEl('button', { text: tNow('goal.modal.confirm.primary'), cls: 'mod-cta' }).onclick =
				() => {
					resolve(true);
					modal.close();
				};
			row.createEl('button', { text: tNow('modal.toolConfirm.deny') }).onclick = () => {
				resolve(false);
				modal.close();
			};
			modal.open();
		});
	}

	async function handleContinueChip() {
		const chip = continueChip;
		if (chip.kind === 'hidden' || !sessionId) return;
		if (chip.kind === 'multi-pending') {
			plugin.openGoalManageModal();
			return;
		}
		try {
			if (chip.kind === 'takeover') {
				const ok = await showTakeoverConfirm(chip.objective ?? '');
				if (!ok || !chip.goalId) return;
				await plugin.goalStore.activate(chip.goalId, sessionId);
				plugin.bumpGoalUi();
			}
			if (chip.kind === 'single-pending' && chip.goalId) {
				await plugin.goalStore.activate(chip.goalId, sessionId);
				plugin.bumpGoalUi();
			}
			const bound = plugin.goalStore.getBoundActive(sessionId);
			const exhausted = bound ? isGoalBudgetExhausted(bound) : false;
			await sendMessage({
				text: exhausted
					? tNow('goal.continue.budgetExhausted')
					: composeContinueMessage(),
				goalRound: !exhausted,
			});
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			new Notice(message, 5000);
		}
	}

	const PERM_LEVELS: readonly ToolPermissionLevel[] = ['safe', 'auto', 'danger'];

	function permLabelKey(level: ToolPermissionLevel): StringKey {
		return `chat.perm.${level}` as StringKey;
	}

	function composerPermHintKey(level: ToolPermissionLevel): StringKey {
		return `chat.composer.permHint.${level}` as StringKey;
	}

	/** 聊天底栏分段开关 — 写 settings 并落盘,与设置页下拉同步。 */
	async function setToolPermissionLevel(level: ToolPermissionLevel): Promise<void> {
		plugin.settings.toolPermissionLevel = level;
		await plugin.saveSettings();
	}

	// ==================== 键盘 / 文件 ====================
	function handleKeydown(e: KeyboardEvent) {
		if (mentionVisible && mentionMenuEl) {
			if (mentionMenuEl.handleKeydown(e)) return;
		}
		if (slashVisible && slashMenuEl) {
			if (slashMenuEl.handleKeydown(e)) return;
		}
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			const trimmed = input.trim();
			const exactMatch = filterSlashMenu(trimmed, slashSkills).find((item) =>
				(item.kind === 'skill' ? `/${item.name}` : item.name).toLowerCase() === trimmed.toLowerCase(),
			);
			// 关键路径:已落到输入框的技能带尾部空格，再按回车必须发送。
			if (exactMatch && !composerEnterSends(input, exactMatch)) {
				executeSlashCommand(exactMatch);
				return;
			}
			sendMessage();
		}
	}

	function syncInputHighlightScroll() {
		if (!textareaEl || !inputHighlightEl) return;
		inputHighlightEl.scrollTop = textareaEl.scrollTop;
	}

	function handleInput() {
		syncMentionQueryFromCursor();
		syncMentionPathsFromInput();
		syncInputHighlightScroll();
	}

	function handleSelect() {
		syncMentionQueryFromCursor();
	}

	/**
	 * 本机绝对路径可以贴进输入框，交给库外工具。不当成 @ 笔记引用。
	 * 总闸关着时只提示去设置打开，不拦粘贴。斜杠命令不是路径，不提示。
	 */
	function handlePaste(e: ClipboardEvent) {
		const raw = (e.clipboardData?.getData('text') ?? '').trim();
		if (!raw || raw.includes('\n')) return;
		// 关键路径:从浏览器/系统「复制链接」得到的路径常被整体百分号编码(中文变成 %E6%9E%B6…),
		// 直接粘贴会得到一串乱码。能解码成库内已存在的 .md 时,还原成 @路径。
		const pastedLink = parsePastedVaultLink(raw);
		if (pastedLink !== null && plugin.app.vault.getAbstractFileByPath(pastedLink) !== null) {
			e.preventDefault();
			insertMention(pastedLink);
			return;
		}
		if (!isPastedAbsoluteFsPath(raw) || isSafeVaultMentionPath(raw.replace(/^@/, ''))) return;
		if (plugin.settings.hostAccessEnabled) return;
		new Notice(tNow('chat.mention.absoluteNeedsHost'), 5000);
	}

	function triggerFileInput() {
		fileInput?.click();
	}

	async function handleFileSelect(e: Event) {
		const target = e.target as HTMLInputElement;
		if (!target.files || target.files.length === 0) return;
		const file = target.files[0]!;
		target.value = '';
		const currentCount = get(attachmentStore).length;
		const vr = validateAttachment(file, currentCount);
		if (!vr.ok) {
			input = tNow('chat.error.attachmentInvalid', { reason: vr.reason });
			return;
		}
		const { width, height } = await readImageDimensions(file);
		const estimatedTokens = estimateImageTokens(width, height);
		const base64 = await fileToBase64(file);
		plugin.userStatus.addAttachment({
			fileName: file.name,
			mimeType: file.type,
			base64,
			estimatedTokens,
		});
	}

	function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
		return new Promise((resolve) => {
			const url = URL.createObjectURL(file);
			const img = new Image();
			img.onload = () => {
				resolve({ width: img.naturalWidth, height: img.naturalHeight });
				URL.revokeObjectURL(url);
			};
			img.onerror = () => {
				resolve({ width: 0, height: 0 });
				URL.revokeObjectURL(url);
			};
			img.src = url;
		});
	}

	function fileToBase64(file: File): Promise<string> {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				const result = reader.result as string;
				resolve(result.split(',')[1] ?? '');
			};
			reader.onerror = reject;
			reader.readAsDataURL(file);
		});
	}
</script>

<div class="ratel-chat" class:is-empty-session={emptySession} class:has-empty-motion={emptySession && chatMotionOn} bind:this={chatRoot}>
	<div class="ratel-stage">
	{#if emptySession && chatMotionOn}
		<div class="ratel-empty-aurora" aria-hidden="true">
			<OrbBackdrop color1="#e8c49a" color2="#c9956c" color3="#3a322c" backgroundColor="#000000" />
		</div>
	{/if}
	<!-- 空态词标放在欢迎区，更新提醒始终在顶栏左侧。 -->
	<div class="ratel-header">
		<div class="ratel-header-left">
			{#if !emptySession}
			<div class="ratel-header-brand">
				<EchoText
					text={`${$t('chat.header.title')}.`}
					playToken={echoEnterToken > 0 ? echoEnterToken : 1}
					motionOn={chatMotionOn}
					echoes={8}
					offset={28}
					lag={0.22}
					fade={0.68}
					blur={1.4}
					duration={1100}
					direction="right"
					accentLast={true}
				/>
			</div>
			{/if}
			{#if updateVersion}
				<div class="ratel-update-wrap">
					<button
						class="ratel-header-update"
						type="button"
						aria-label={$t('chat.header.updateLabel', { version: updateVersion })}
						aria-describedby={updateHintId}
						onfocus={() => { updateHintDismissed = false; }}
						onpointerenter={() => { updateHintDismissed = false; }}
						onkeydown={(event) => {
							if (event.key !== 'Escape' || updateHintDismissed) return;
							event.stopPropagation();
							updateHintDismissed = true;
						}}
						onclick={openUpdateSettings}
					>
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path d="M12 19V5m-6 6 6-6 6 6" fill="none" stroke="currentColor"
								stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" />
						</svg>
						<span>{updateVersion}</span>
					</button>
					<span class="ratel-update-hint" id={updateHintId} role="tooltip" hidden={updateHintDismissed}>{$t('chat.header.updateHint')}</span>
				</div>
			{/if}
		</div>
		<!-- 对齐原型 .header-actions:chip + model + 菜单同层定位(编辑标题在菜单行内) -->
		<div class="ratel-header-right">
			<!-- 新对话:会话 chip 左侧;空态本身就是新会话,隐藏避免冗余 -->
			{#if !emptySession}
				<button
					type="button"
					class="ratel-header-new-chat"
					title={$t('chat.session.new')}
					aria-label={$t('chat.session.new')}
					disabled={switching}
					onclick={(e) => {
						e.stopPropagation();
						void createNewSession();
					}}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M12 5v14M5 12h14"
							fill="none"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
						></path>
					</svg>
				</button>
			{/if}
			<div class="ratel-session-chip-group">
				<button
					bind:this={historyBtnEl}
					type="button"
					class="ratel-session-chip"
					class:is-loading={sessionLoading}
					class:has-bg={bgActiveCount > 0}
					title={chipTitle}
					aria-label={$t('chat.session.ariaChip', {
						short: sessionShortTitle || chipFallback,
					})}
					aria-expanded={sessionMenuOpen}
					aria-busy={sessionLoading}
					disabled={switching}
					onclick={(e) => {
						e.stopPropagation();
						sessionMenuOpen = !sessionMenuOpen;
						if (sessionMenuOpen) {
							profileMenuOpen = false;
							void refreshSessionIndex();
						}
					}}
				>
					<span class="ratel-session-chip-label">
						<TitleDissolve
							text={sessionShortTitle || chipFallback}
							playToken={titleMotionToken}
							motionOn={chatMotionOn}
						/>
					</span>
					{#if bgActiveCount > 0}
						<span class="ratel-session-chip-bg"><span class="ratel-session-chip-dot" aria-hidden="true"></span>{$t('chat.session.bgCount', { n: bgActiveCount })}</span>
					{/if}
					<svg class="ratel-session-chip-ico" viewBox="0 0 24 24" aria-hidden="true">
						<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.75"></circle>
						<path
							d="M12 8v4l2.5 1.5"
							fill="none"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
							stroke-linejoin="round"
						></path>
					</svg>
				</button>
			</div>
			<button
				bind:this={modelBtnEl}
				type="button"
				class="ratel-header-model"
				aria-expanded={profileMenuOpen}
				aria-label={$t('chat.header.modelChip', { model: modelName })}
				onclick={(e) => {
					e.stopPropagation();
					toggleProfileMenu();
				}}
			><span>{modelName}</span></button>
			{#if profileMenuOpen}
				<div class="ratel-chat-profile-menu-float">
					<ChatProfileMenu
						profiles={chatProfiles}
						activeId={activeChatProfileId}
						open={true}
						onSelect={(id) => void handleChatProfileSelect(id)}
						onManageInSettings={handleManageProfilesInSettings}
					/>
				</div>
			{/if}
			{#if sessionMenuOpen}
				<div class="ratel-session-menu-float" bind:this={sessionMenuFloatEl}>
					<SessionMenu
						entries={sessionEntries}
						currentId={sessionId}
						loadingId={sessionLoadingId}
						open={true}
						motionOn={chatMotionOn}
						runStates={registryRunStates}
						onSelect={(id) => void switchToSession(id)}
						onRename={(id) => void editSessionTitle(id)}
						onDelete={(id) => void deleteSessionFromMenu(id)}
					/>
				</div>
			{/if}
		</div>
	</div>

	<!-- 消息流 shell:切换 loading / exit-enter -->
	<div class="ratel-messages-shell" class:is-loading={sessionLoading}>
		<div class="ratel-messages-overlay" aria-live="polite" aria-busy={sessionLoading}>
			<div class="ratel-session-spinner" aria-hidden="true"></div>
			<span class="ratel-session-load-label">{sessionLoadingLabel}</span>
		</div>
		<div
			class="ratel-messages-wrap {messagesAnimClass}"
			class:has-nav-rail={railVisible}
			data-nav-side={railVisible ? ($settingsStore.chatNavRailSide ?? 'right') : undefined}
		>
			{#if $settingsStore.chatMascotEnabled !== false}
				<ChatMascot
					enabled={true}
					animate={chatMotionOn}
					face={mascotFace}
					ratioX={$settingsStore.chatMascotX ?? DEFAULT_MASCOT_RATIO.x}
					ratioY={$settingsStore.chatMascotY ?? DEFAULT_MASCOT_RATIO.y}
					onRatioChange={setMascotRatio}
					onRatioReset={resetMascotRatio}
				/>
			{/if}
			{#snippet savedLocations()}
				{#if retained && Array.isArray(retained.refs) && retained.refs.length}
					<details>
						<summary>{$t('discovery.kept')} · {retained.refs.length}</summary>
						{#each retained.refs as _,i (i)}
							<button type="button" onclick={()=>void openLocation(i)}>{$t('discovery.location',{n:i+1})}</button>
						{/each}
						<button type="button" onclick={()=>void forgetLocations()}>{$t('discovery.forget')}</button>
					</details>
				{/if}
			{/snippet}
			<MessageList
				discovery={locationTurn ? { id: locationTurn.reply.id, body: savedLocations } : undefined}
				messages={displayMessages}
				{sessionId}
				{isRunning}
				{retryWait}
				{retryRemainingMs}
				runStep={runStep}
				llmRequestInFlight={llmRequestInFlight}
				bind:containerRef={messagesEl}
				onScroll={handleScroll}
				onOpenPath={handleOpenPath}
				highlightId={navHighlightId}
				citeSearchFallback={lastCiteSearchResults}
				skillNames={slashSkills.map((skill) => skill.name)}
				jumpRequest={navJumpRequest}
			/>
			{#if railVisible}
				<ChatNavRail
					enabled={$settingsStore.chatNavRailEnabled}
					side={$settingsStore.chatNavRailSide ?? 'right'}
					anchors={navAnchorsThinned}
					ratio={navRatio}
					showBackToBottom={!isUserNearBottom}
					onJump={jumpToMessage}
					onBackToBottom={forceScrollToBottom}
					onSideChange={setNavSide}
					onThumbSeek={seekByRatio}
				/>
			{/if}
		</div>
	</div>
	</div>

	<!-- composer: Strip → Drawer → input(Conversation-first,状态不夹在消息与输入之间) -->
	<div class="ratel-composer">
		<StatusLine
			status$={statusStore}
			contextUsage$={contextStore}
			expanded={drawerExpanded}
			chatBusy={isRunning}
			busyOverride={busyOverride}
			busyOrbKind={busyOrbKind}
			busyHard={workBar?.type === 'hard' || workBar?.type === 'goal-blocked'}
			busyQuiet={workBar?.type.startsWith('goal-') === true && goalChrome.quiet}
			onToggle={() => (drawerExpanded = !drawerExpanded)}
		/>
		<StatusDrawer
			expanded={drawerExpanded}
			status$={statusStore}
			contextUsage$={contextStore}
			embedKind={embedKind}
			onCompact={handleCompact}
			onFeedback={openFeedback}
			onGoal={openGoalManage}
			onMemory={openMemory}
			onExtensions={openExtensions}
			onSponsor={openSponsor}
		/>
		<div class="ratel-input">
			{#if activeCitations.length}
				<div class="ratel-citation-draft">
					<span>{$t('knowledge.attached')} · {activeCitations.length}</span>
					<button type="button" onclick={()=>{citationDrafts.delete(sessionId);refreshQueueUi();}}>{$t('knowledge.removeRef')}</button>
				</div>
			{/if}
			<!-- 附件预览条 -->
			<AttachmentStrip
				pendingAttachments$={attachmentStore}
				onRemove={removePendingAttachment}
			/>

			<!-- @mention chip 条 -->
			<MentionStrip paths={mentionPaths} onRemove={removeMention} />

			{#if shouldShowContinueChip(continueChip, goalStrip.kind)}
				{@const chipActive =
					continueChip.kind === 'continue' || continueChip.kind === 'takeover'}
				<div class="ratel-goal-chip-wrap">
					<GlareHover enabled={chatMotionOn && !isRunning && chipActive}>
						{#snippet children()}
							<button
								type="button"
								class="ratel-goal-chip"
								class:ratel-beam={chatMotionOn && chipActive}
								onclick={() => void handleContinueChip()}
								disabled={isRunning || isCompacting}
							>
								{#if continueChip.kind === 'continue'}
									{tNow('goal.chip.continue', {
										objective: truncateObjective(continueChip.objective ?? ''),
									})}
								{:else if continueChip.kind === 'takeover'}
									{#if goalStrip.kind === 'active-elsewhere'}
										{tNow('goal.chip.takeoverShort')}
									{:else}
										{tNow('goal.chip.takeover', {
											objective: truncateObjective(continueChip.objective ?? ''),
										})}
									{/if}
								{:else if continueChip.kind === 'single-pending'}
									{tNow('goal.chip.singlePending', {
										objective: truncateObjective(continueChip.objective ?? ''),
									})}
								{:else if continueChip.kind === 'multi-pending'}
									{tNow('goal.chip.multiPending', { count: continueChip.pendingCount ?? 0 })}
								{/if}
							</button>
						{/snippet}
					</GlareHover>
				</div>
			{/if}

			<!--
				浮层相对一体壳顶边定位(§5.6):wrap 套住 shell,
				slash/mention 的 bottom:100% 贴壳顶,而非整块 .ratel-input(含 strips)。
			-->
			<div class="ratel-input-shell-wrap">
				{#if currentQueue.length > 0}
					<QueuePanel
						items={currentQueue}
						waiting={currentRunStatus === 'waiting'}
						onEdit={(id) => void takeBackQueueItem(id)}
						onDelete={(id) => dropQueueItem(id)}
					/>
				{/if}
				{#if mentionVisible}
					<div class="ratel-slash-wrap">
						<MentionMenu
							bind:this={mentionMenuEl}
							items={mentionItems}
							onSelect={insertMention}
							onClose={() => {
								mentionQuery = null;
								mentionItems = [];
							}}
						/>
					</div>
				{/if}

				{#if slashVisible}
					<div class="ratel-slash-wrap">
						<SlashMenu
							bind:this={slashMenuEl}
							input={input}
							skills={slashSkills}
							onSelect={executeSlashCommand}
							onComplete={completeSlashIntoInput}
							onClose={() => { input = ''; }}
						/>
					</div>
				{/if}

				<div
					class="ratel-input-shell"
					class:ratel-input-shell--disabled={isRunning || isCompacting}
					class:ratel-input-shell--goal={goalChrome.beam}
					class:ratel-input-shell--goal-paused={goalStrip.kind === 'paused'}
					class:ratel-beam={chatMotionOn && goalChrome.beam}
				>
					<button class="ratel-plus-btn" type="button" onclick={triggerFileInput} aria-label={$t('chat.input.addImage')} disabled={isRunning || isCompacting}>+</button>
					<input bind:this={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" onchange={handleFileSelect} style="display:none;" />
					<div
						class="ratel-input-field"
					>
						<div
							class="ratel-input-hl"
							bind:this={inputHighlightEl}
							aria-hidden="true"
						>
							{#each inputHighlightSpans as span}
								{#if span.kind === 'command' || span.kind === 'skill'}
									<span class="ratel-slash-token" class:ratel-slash-token--skill={span.kind === 'skill'}>{span.text}</span>
								{:else}{span.text}{/if}
							{/each}{#if input.endsWith('\n')}<span>{'\u200b'}</span>{/if}
						</div>
						<textarea
							bind:this={textareaEl}
							bind:value={input}
							class:ratel-input-ghost={input.length > 0}
							onkeydown={handleKeydown}
							oninput={handleInput}
							onselect={handleSelect}
							onkeyup={handleSelect}
							onpaste={handlePaste}
							onscroll={syncInputHighlightScroll}
							onfocus={refreshKeyState}
							placeholder={$t('chat.input.placeholder')}
							disabled={isRunning || isCompacting}
							rows={1}
						></textarea>
					</div>
					<ClickSpark enabled={chatMotionOn} tick={sendSparkTick}>
						{#snippet children()}
							<GlareHover enabled={chatMotionOn && !isRunning && !isCompacting}>
								{#snippet children()}
									{#if isRunning || isCompacting}
										<button
											class="ratel-send ratel-stop"
											type="button"
											onclick={stopGeneration}
											title={$t('chat.composer.stop')}
											aria-label={$t('chat.composer.stop')}
										>■</button>
									{:else}
										<button
											class="ratel-send"
											type="button"
											onclick={() => sendMessage()}
											disabled={(!input.trim() && !activeCitations.length) || !gate.canSend}
											title={$t('chat.composer.send')}
											aria-label={$t('chat.composer.send')}
										>↑</button>
									{/if}
								{/snippet}
							</GlareHover>
						{/snippet}
					</ClickSpark>
				</div>
			</div>
			<div class="ratel-perm-hint" data-level={permLevel}>
				<div class="ratel-perm-seg" role="radiogroup" aria-label={$t('chat.perm.aria')}>
					{#each PERM_LEVELS as lv (lv)}
						<button
							type="button"
							class="ratel-perm-btn"
							role="radio"
							class:is-active={permLevel === lv}
							aria-checked={permLevel === lv}
							data-level={lv}
							title={$t(composerPermHintKey(lv))}
							onclick={() => void setToolPermissionLevel(lv)}
						>{$t(permLabelKey(lv))}</button>
					{/each}
				</div>
				<span class="ratel-perm-keys">
					<span class="ratel-perm-desc">{$t(composerPermHintKey(permLevel))}</span>
				</span>
			</div>
		</div>
	</div>
</div>

<style>
	.ratel-citation-draft {
		display:flex;
		gap:var(--size-4-2);
		align-items:center;
		flex-wrap:wrap;
		font-size:var(--font-ui-small);
		color:var(--text-muted);
	}

	/*
	 * Header / session 对齐 docs/prototype/chat-ui-mockup.html(方案 A)。
	 * 不拉外网字体(隐私约束);栈首留 Instrument Sans 供本机已装时命中。
	 */
	* { box-sizing: border-box; }

	.ratel-chat {
		position: relative;
		container: ratel-chat / inline-size;
		display: flex;
		flex-direction: column;
		height: 100%;
		font-size: 13.5px;
		line-height: 1.5;
		color: var(--text-normal);
		font-family: 'Instrument Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI',
			sans-serif;
		/* Drawer 上下文 meter 渐变端点 — StatusDrawer 消费 */
		--ratel-meter-from: var(--interactive-accent);
		--ratel-meter-to: var(--text-success);
		/* 正文 [n] / cite-chip 共用(§5.10) */
		--ratel-cite: var(--interactive-accent);
		/* 对齐原型 --copper-soft / --copper-glow */
		--ratel-copper-soft: color-mix(
			in srgb,
			var(--ratel-cite, var(--interactive-accent)) 16%,
			transparent
		);
		--ratel-copper-glow: color-mix(
			in srgb,
			var(--ratel-cite, var(--interactive-accent)) 35%,
			transparent
		);
	}

	/* 空会话:顶栏浮在舞台上,不占一条实心底;柔光从顶铺下(与 styles.css leaf 同形) */
	.ratel-stage {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.ratel-empty-aurora {
		position: absolute;
		inset: 0;
		z-index: 0;
		pointer-events: none;
	}

	.ratel-chat.is-empty-session .ratel-header {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		z-index: 2;
		border-bottom: none;
		background: transparent;
		pointer-events: none;
	}

	.ratel-chat.is-empty-session .ratel-header-right {
		margin-left: auto;
		pointer-events: auto;
	}

	.ratel-chat.is-empty-session .ratel-composer {
		position: relative;
		z-index: 2;
		border-top-color: color-mix(in srgb, var(--background-modifier-border) 45%, transparent);
	}

	.ratel-chat.is-empty-session .ratel-messages-wrap,
	.ratel-chat.is-empty-session :global(.ratel-messages) {
		overflow: visible;
	}

	/* ==================== Header — 原型极简(无毛玻璃) ==================== */
	.ratel-header {
		flex-shrink: 0;
		padding: 14px 16px 12px;
		border-bottom: 1px solid var(--background-modifier-border);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		background: transparent;
		overflow: visible;
	}

	.ratel-header-left {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: none;
		max-width: 50%;
	}

	.ratel-header-right {
		display: flex;
		align-items: center;
		gap: 6px;
		position: relative;
		min-width: 0;
		flex-shrink: 1;
	}

	/* 新对话主操作:与会话 chip 同高同风格,铜色悬停反馈 */
	.ratel-header-new-chat {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		min-height: 28px;
		padding: 0;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		flex-shrink: 0;
		transition: color 0.15s, border-color 0.15s, background 0.15s;
	}

	.ratel-header-new-chat svg {
		width: 14px;
		height: 14px;
	}

	.ratel-header-new-chat:hover:not(:disabled) {
		color: var(--ratel-cite, var(--interactive-accent));
		border-color: var(--ratel-copper-glow);
		background: var(--ratel-copper-soft);
	}

	.ratel-header-new-chat:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.ratel-header-brand {
		display: flex;
		flex: none;
	}

	.ratel-header-brand :global(.ratel-echo) {
		font-size: 15px;
		font-weight: 650;
		letter-spacing: -0.02em;
		color: var(--text-normal);
	}

	.ratel-update-wrap {
		display: flex;
		position: relative;
		min-width: 0;
	}

	.ratel-header-update {
		/* 空态顶栏让指针穿透，只有可交互的按钮需要接收事件。 */
		pointer-events: auto;
		--input-shadow: none;
		--input-shadow-hover: none;
		display: inline-flex;
		align-items: center;
		gap: 2px;
		max-width: 100%;
		height: 26px;
		padding: 0 4px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--text-muted);
		font-size: 11.5px;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		cursor: pointer;
	}

	.ratel-header-update svg {
		flex: none;
		width: 13px;
		height: 13px;
	}

	.ratel-header-update:is(:hover, :focus-visible) {
		color: var(--text-accent);
		background: var(--ratel-copper-soft);
	}

	.ratel-update-hint {
		position: absolute;
		top: calc(100% + 6px);
		inset-inline-start: 0;
		z-index: 9;
		width: max-content;
		max-width: min(24em, 72cqi);
		padding: 6px 9px;
		border-radius: 6px;
		font-size: 12px;
		line-height: 1.5;
		text-wrap: balance;
		background: var(--text-normal);
		color: var(--background-primary);
		pointer-events: none;
		visibility: hidden;
	}

	/* 补齐与按钮间的空隙，指针移到提示上时仍能阅读。 */
	.ratel-update-hint::before {
		content: '';
		position: absolute;
		inset: -6px 0 100%;
	}

	.ratel-update-wrap:hover .ratel-update-hint,
	.ratel-header-update:focus-visible + .ratel-update-hint {
		pointer-events: auto;
		visibility: visible;
	}

	.ratel-header-model {
		font-size: 10.5px;
		font-family: 'IBM Plex Mono', var(--font-monospace), ui-monospace, monospace;
		font-weight: 500;
		padding: 4px 9px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		max-width: 160px;
		min-width: 48px;
		transition: border-color 0.15s, color 0.15s;
	}

	.ratel-header-model span,
	.ratel-header-update span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.ratel-header-model:hover,
	.ratel-header-model[aria-expanded='true'] {
		color: var(--ratel-cite, var(--interactive-accent));
		border-color: var(--ratel-copper-glow);
	}

	.ratel-session-menu-float,
	.ratel-chat-profile-menu-float {
		position: absolute;
		top: calc(100% + 8px);
		right: 0;
		z-index: 1000;
		isolation: isolate;
	}

	.ratel-session-chip-group {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-width: 60px;
	}

	.ratel-session-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: 132px;
		min-width: 0;
		height: 28px;
		padding: 0 8px 0 10px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		font: inherit;
		font-size: 12px;
		font-weight: 500;
		transition: color 0.15s, border-color 0.15s, background 0.15s;
	}

	.ratel-session-chip:hover:not(:disabled),
	.ratel-session-chip[aria-expanded='true']:not(:disabled) {
		color: var(--ratel-cite, var(--interactive-accent));
		border-color: var(--ratel-copper-glow);
		background: var(--ratel-copper-soft);
	}

	.ratel-session-chip:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.ratel-session-chip-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		line-height: 1.2;
	}

	.ratel-session-chip-ico {
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		opacity: 0.85;
	}

	.ratel-session-chip.is-loading .ratel-session-chip-ico {
		animation: ratel-session-spin 0.8s linear infinite;
	}

	/* 后台融合计数：只数别人，单会话隐藏；有后台时时钟图标让位（loading 转圈优先） */
	.ratel-session-chip-bg {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		white-space: nowrap;
		font-size: 11px;
		color: var(--text-accent, #c9956c);
	}

	.ratel-session-chip-dot {
		width: 5px;
		height: 5px;
		flex-shrink: 0;
		border-radius: 50%;
		background: var(--text-accent, #c9956c);
		animation: ratel-bg-pulse 1.2s ease-in-out infinite;
	}

	.ratel-session-chip.has-bg:not(.is-loading) .ratel-session-chip-ico {
		display: none;
	}

	/* 用侧栏实际宽度分配空间，让长标题和模型名先省略，保留历史入口。 */
	@container ratel-chat (max-width: 385px) {
		.ratel-header {
			padding-inline: 10px;
			gap: 5px;
		}
		.ratel-header-left { gap: 2px; }
		.ratel-header-right { gap: 4px; }
		.ratel-header-update { padding-inline: 3px; }
		.ratel-session-chip {
			max-width: 102px;
			padding-inline: 7px;
			gap: 4px;
		}
		.ratel-header-model {
			max-width: 95px;
			padding-inline: 7px;
		}
	}

	@keyframes ratel-bg-pulse {
		0%,
		100% {
			opacity: 0.35;
		}
		50% {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.ratel-session-chip.is-loading .ratel-session-chip-ico {
			animation: none;
			opacity: 0.7;
		}

		.ratel-session-chip-dot {
			animation: none;
		}
	}

	/* ==================== 消息流 shell(切换 loading / 动效) ==================== */
	.ratel-messages-shell {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.ratel-messages-shell.is-loading .ratel-messages-wrap {
		pointer-events: none;
	}

	.ratel-messages-overlay {
		position: absolute;
		inset: 0;
		z-index: 5;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		background: color-mix(in srgb, var(--background-primary) 55%, transparent);
		backdrop-filter: blur(2px);
		-webkit-backdrop-filter: blur(2px);
		opacity: 0;
		visibility: hidden;
		transition: opacity 0.18s ease, visibility 0.18s ease;
	}

	.ratel-messages-shell.is-loading .ratel-messages-overlay {
		opacity: 1;
		visibility: visible;
	}

	.ratel-session-spinner {
		width: 22px;
		height: 22px;
		border: 2px solid var(--background-modifier-border);
		border-top-color: var(--ratel-cite, var(--interactive-accent));
		border-radius: 50%;
		animation: ratel-session-spin 0.7s linear infinite;
	}

	.ratel-session-load-label {
		font-size: 12px;
		color: var(--text-muted);
		letter-spacing: 0.02em;
	}

	@keyframes ratel-session-spin {
		to {
			transform: rotate(360deg);
		}
	}

	.ratel-messages-wrap {
		position: relative;
		flex: 1;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}

	/* 进度点列占位：正文不贴边，hover 变宽时也不压字 */
	.ratel-messages-wrap.has-nav-rail[data-nav-side='right'] :global(.ratel-messages) {
		padding-right: 24px;
	}

	.ratel-messages-wrap.has-nav-rail[data-nav-side='left'] :global(.ratel-messages) {
		padding-left: 24px;
	}

	.ratel-messages-wrap.is-exiting {
		animation: ratel-messages-exit 0.15s ease forwards;
	}

	.ratel-messages-wrap.is-entering {
		animation: ratel-messages-enter 0.22s ease forwards;
	}

	@keyframes ratel-messages-exit {
		from {
			opacity: 1;
			transform: translateY(0);
		}
		to {
			opacity: 0;
			transform: translateY(6px);
		}
	}

	@keyframes ratel-messages-enter {
		from {
			opacity: 0;
			transform: translateY(-8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.ratel-session-spinner {
			animation: none;
			border-top-color: var(--background-modifier-border);
			opacity: 0.85;
		}

		.ratel-messages-wrap.is-exiting,
		.ratel-messages-wrap.is-entering {
			animation: none;
		}

		.ratel-messages-overlay {
			transition: none;
		}
	}

	/* ==================== composer(Strip → Drawer → input) ==================== */
	.ratel-composer {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--background-modifier-border);
		padding-bottom: max(22px, env(safe-area-inset-bottom, 0px));
	}

	/* ==================== 输入区(毛玻璃;顶边由 composer 承担,避免双线) ==================== */
	.ratel-input {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 14px 14px;
		background: color-mix(in srgb, var(--background-secondary) 65%, transparent);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
	}

	/* 关键路径:相对定位锚点仅包一体壳,浮层 bottom:100% 贴壳顶(§5.6) */
	.ratel-input-shell-wrap {
		position: relative;
	}

	.ratel-slash-wrap {
		position: absolute;
		bottom: 100%;
		left: 0;
		right: 0;
		margin-bottom: 4px;
		z-index: 20;
	}

	/*
	 * 一体输入壳 — + / textarea / Send 同框(spec §5.9)。
	 * 关键路径:边框与 focus ring 只画在壳上,子控件去边框,避免「三块拼盘」。
	 */
	.ratel-input-shell {
		display: flex;
		align-items: flex-end;
		gap: 6px;
		padding: 8px;
		border-radius: 12px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-modifier-form-field);
		transition: border-color 0.15s, outline-color 0.15s;
	}

	.ratel-input-shell:focus-within {
		border-color: var(--interactive-accent);
		/* 项目禁止 box-shadow;用 outline 做 soft ring */
		outline: 2px solid color-mix(in srgb, var(--interactive-accent) 28%, transparent);
		outline-offset: 0;
	}

	.ratel-input-shell--disabled {
		opacity: 0.85;
	}

	.ratel-plus-btn {
		width: 32px;
		height: 32px;
		flex-shrink: 0;
		border-radius: 8px;
		border: none;
		background: transparent;
		color: var(--text-muted);
		font-size: 18px;
		line-height: 1;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		transition: color 0.15s, background 0.15s;
		-webkit-appearance: none;
		appearance: none;
		font-family: inherit;
	}

	.ratel-plus-btn:hover:not(:disabled) {
		color: var(--text-normal);
		background: color-mix(in srgb, var(--interactive-accent) 10%, transparent);
	}

	.ratel-plus-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.ratel-input-field {
		position: relative;
		flex: 1;
		min-width: 0;
		align-self: stretch;
		display: flex;
	}

	.ratel-input-hl {
		/* 关键路径:字形与光标统一由 textarea 自己渲染 —— 此前 textarea 透明、文字靠本层绘制,
		   两层折行规则一旦不同(长路径/URL 的断行),光标就会落在错误的字上,表现为「删空格却删了最后一个字」。
		   本层现在只画 token 底色,不再参与文字定位。 */
		color: transparent;
		position: absolute;
		inset: 0;
		padding: 8px 4px;
		border: none;
		font-family: inherit;
		font-size: 13px;
		font-weight: 400;
		line-height: 1.5;
		letter-spacing: normal;
		white-space: pre-wrap;
		overflow-wrap: break-word;
		word-break: normal;
		overflow: hidden;
		max-height: 160px;
		pointer-events: none;
		z-index: 0;
	}

	.ratel-slash-token {
		/* 关键路径:只上底色,不改字宽与颜色 —— 文字由 textarea 渲染,本层只做视觉标记。 */
		background: color-mix(in srgb, var(--text-accent, var(--interactive-accent)) 18%, transparent);
		border-radius: 3px;
		font-family: inherit;
		font-weight: inherit;
		letter-spacing: inherit;
	}

	.ratel-slash-token--skill {
		background: color-mix(in srgb, var(--color-purple, #7c5cbf) 18%, transparent);
	}

	.ratel-input-shell textarea {
		position: relative;
		z-index: 1;
		flex: 1;
		min-width: 0;
		min-height: 54px;
		max-height: 160px;
		padding: 8px 4px;
		border: none;
		border-radius: 0;
		background: transparent;
		color: var(--text-normal);
		caret-color: var(--text-normal);
		font-family: inherit;
		font-size: 13px;
		line-height: 1.5;
		resize: none;
		outline: none;
		overflow-y: auto;
		box-shadow: none;
		-webkit-appearance: none;
		appearance: none;
	}

	.ratel-input-shell textarea.ratel-input-ghost {
		/* 关键路径:保持可见文字。字形交给本层后,光标位置与可见字符天然一致,
		   不再依赖高亮层的折行结果。 */
		color: var(--text-normal);
	}

	.ratel-input-shell textarea::placeholder {
		color: var(--text-faint);
	}

	/* Send — 对齐原型 .send:34×34 方钮、圆角 10px */
	.ratel-send {
		flex-shrink: 0;
		align-self: flex-end;
		width: 34px;
		min-width: 34px;
		height: 34px;
		padding: 0;
		border-radius: 10px;
		border: none;
		background: var(--interactive-accent);
		color: var(--text-on-accent, #fff);
		font-size: 14px;
		font-weight: 700;
		line-height: 1;
		font-family: inherit;
		cursor: pointer;
		transition:
			background 0.15s,
			opacity 0.15s,
			transform 0.12s,
			filter 0.15s;
		-webkit-appearance: none;
		appearance: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}

	.ratel-send:hover:not(:disabled) {
		filter: brightness(1.08);
	}

	.ratel-send:active:not(:disabled) {
		transform: scale(0.96);
	}

	.ratel-send:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.ratel-stop {
		background: var(--text-error) !important;
		color: #fff !important;
	}

	/* 权限档位 hint — 对齐原型 .hint / .perm-seg */
	.ratel-perm-hint {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		font-size: 10.5px;
		color: var(--text-faint);
		padding: 0 4px;
		min-height: 22px;
	}

	.ratel-perm-keys {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.ratel-perm-desc {
		color: var(--text-faint);
	}

	.ratel-perm-hint[data-level='auto'] .ratel-perm-desc {
		color: var(--ratel-cite, var(--interactive-accent));
	}

	.ratel-perm-hint[data-level='danger'] .ratel-perm-desc {
		color: var(--text-error);
	}

	/* 选中色仍 scoped(用 .ratel-chat 上的 --ratel-copper-*);几何重置见 styles.css */
	.ratel-perm-seg button:hover {
		color: var(--text-muted);
		background: color-mix(in srgb, var(--text-normal) 4%, transparent);
	}

	.ratel-perm-seg button.is-active[data-level='safe'] {
		color: var(--text-success);
		background: color-mix(in srgb, var(--text-success) 14%, transparent);
	}

	.ratel-perm-seg button.is-active[data-level='auto'] {
		color: var(--ratel-cite, var(--interactive-accent));
		background: var(--ratel-copper-soft);
	}

	.ratel-perm-seg button.is-active[data-level='danger'] {
		color: var(--text-error);
		background: color-mix(in srgb, var(--text-error) 14%, transparent);
	}

	.ratel-perm-seg button:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 1px var(--ratel-copper-glow);
	}

	.ratel-goal-chip-wrap {
		padding: 2px 0;
		flex-shrink: 0;
	}

	.ratel-goal-chip-wrap :global(.ratel-glare) {
		display: block;
		align-self: stretch;
		width: 100%;
		flex-shrink: 1;
	}

	.ratel-goal-chip {
		display: inline-flex;
		align-items: center;
		max-width: 100%;
		padding: 3px 11px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 32%, var(--background-modifier-border));
		background: color-mix(in srgb, var(--interactive-accent) 7%, transparent);
		color: var(--text-accent, var(--interactive-accent));
		font-size: 11.5px;
		font-weight: 500;
		line-height: 1.35;
		letter-spacing: 0.01em;
		cursor: pointer;
		text-align: left;
		white-space: nowrap;
	}

	.ratel-goal-chip:hover:not(:disabled) {
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
	}

	.ratel-input-shell--goal {
		border-color: color-mix(in srgb, var(--interactive-accent) 40%, var(--background-modifier-border));
	}

	.ratel-input-shell--goal-paused {
		border-color: color-mix(in srgb, var(--text-muted) 50%, var(--background-modifier-border));
	}

	.ratel-goal-chip:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	@media (prefers-reduced-motion: reduce) {
		.ratel-plus-btn,
		.ratel-input-shell,
		.ratel-send {
			transition: none;
		}
		.ratel-send:active:not(:disabled) {
			transform: none;
		}
	}
</style>
