/**
 * @file src/core/index-thread-assembly.ts
 * @description 线程版索引装配 — 把索引运行时、嵌入通道与协调器接成一组
 * @module src/core/index-thread-assembly
 *
 * 关键路径:
 * - 装配只负责接线,**不**在主线程构造存储/日志:那些都在索引线程内完成。
 * - 嵌入通道复用既有 `EmbeddingPort`,经桥接与仲裁进入线程,查询优先。
 * - 未传入自定义线程工厂时用内联 Blob Worker;测试可注入替身,不需要真实宿主。
 * - 与主线程装配共用同一 `IndexTaskCoordinatorPort`,上层无须分支。
 */

import type { EmbeddingPort } from '../ports/embedding';
import { createEmbeddingBridge } from '../worker/index-runtime-embedding-bridge';
import { IndexRuntimeClient } from '../worker/index-runtime-client';
import type { RuntimeWorkerFactory } from '../worker/index-runtime-host';
import { type IndexVectorStore, createShardedStore } from '../adapters/vector-vectra-sharded';
import { ensureShardLayout, archiveLegacySingleFileIndex, readShardLayout } from './index-shard-migration';
import { shardCountForBlocks } from './index-shard-routing';
import { IndexThreadCoordinator, type ThreadIndexClient } from './index-thread-coordinator';
import { resolveIndexGeneration, type ResolvedIndexGeneration } from './index-processor-port';
import { devLogger } from '../logging/dev-logger';
import type { IndexGenerations } from './index-generations';
import type { IndexConfigDescriptor } from './index-persistence-types';
import type { JournalWriteOwner } from './index-file-journal';

/** 装配依赖。 */
export interface AssembleIndexThreadDeps {
	/** 索引根(代际目录)。 */
	indexRoot: string;
	/** 代际 ID。 */
	generationId: string;
	/** 配置指纹。 */
	configFingerprint: string;
	/** 期望向量维度。 */
	expectedDimension?: number;
	/**
	 * 代际控制指针 — 用于「首个持久提交后登记活动代际」。
	 *
	 * 关键路径:缺失时**不提权**(测试替身与只读场景不需要控制指针),而不是伪造一次登记。
	 */
	generations?: IndexGenerations;
	/** 磁盘控制文件确认本代际活动后通知宿主，不等待宿主重新加载。 */
	onGenerationPromoted?: (generationId: string) => void;
	/** 读方可等待正在登记的指针，索引提交路径本身绝不能等待。 */
	onActivationPending?: (pending: Promise<void>) => void;
	/** 嵌入端口。 */
	embedding: EmbeddingPort;
	/** Vault 端口 — 只用于枚举与读正文。 */
	vault: {
		listMarkdownFiles(): string[];
		readFile(filePath: string): Promise<string>;
	};
	/** 分块预算。 */
	chunkOptions?: { maxTokens?: number; overlapTokens?: number };
	/**
	 * 本地词表内容 — 分块 token 计数用,必须与主线程同一份。
	 *
	 * 关键路径:装配发生在 `onload`,而词表要等 `onLayoutReady` 才就绪。传函数时
	 * 在**线程真正启动**的那一刻取值,避免提前捕获到 `undefined` 后退化成字符上界计数。
	 */
	vocabContent?: string | (() => string | undefined);
	/** 自定义线程工厂(测试注入)。 */
	createWorker?: RuntimeWorkerFactory;
	/** 自定义客户端(测试注入)。 */
	createClient?: (client: IndexRuntimeClient) => ThreadIndexClient;
	/** 已装配好的分片存储(由 `assembleIndexThreadRuntime` 注入;直接调用管线时为 undefined)。 */
	store?: IndexVectorStore;
}

/** 装配结果。 */
export interface AssembledIndexThreadPipeline {
	/** 与主线程协调器同端口的协调器。 */
	coordinator: IndexThreadCoordinator;
	/** 底层客户端 — 关闭/诊断用。 */
	client: IndexRuntimeClient;
	/**
	 * 本代际的分片存储句柄 — 与主线程装配同一组方法语义。
	 *
	 * 关键路径:线程模式下**写入真相**在索引线程的会话内,这里只是装配层持有的
	 * 同布局句柄(不 init、不参与提交),供状态读取与诊断按布局访问;不能拿它写盘,
	 * 否则主线程与线程会各持一套存储视图。直接调用本函数(未解析代际)时为 undefined。
	 */
	store?: IndexVectorStore;
}

/**
 * 装配线程版索引管线。
 * @param deps 索引根、配置与端口
 */
export function assembleIndexThreadPipeline(deps: AssembleIndexThreadDeps): AssembledIndexThreadPipeline {
	const client = new IndexRuntimeClient({
		embed: createEmbeddingBridge(deps.embedding),
		createWorker: deps.createWorker,
	});
	// 关键路径(2026-11-05 缺陷修复):线程模式此前没有任何「首个持久提交后登记活动代际」
	// 的接线 —— 主线程装配用 `createFirstCommitPromoter` 包装日志端口,但线程的写入真相在
	// Worker 会话内,主线程拿不到 journal。结果是全量提交成功、完成记录齐全,`activeGenerationId`
	// 却一直是 null、代际记录停在 building,下次启动被当成未建库重跑且永远到不了 Ready。
	// 这里按同一语义在宿主侧补上:首次**成功返回**的写入调用之后登记一次,已有活动代际则闩死。
	const promoteOnce = createThreadGenerationPromoter(deps);
	const baseClient: ThreadIndexClient = deps.createClient
		? deps.createClient(client)
		: {
			start: (options) => client.start(options),
			indexFile: (filePath, content) => client.indexFile(filePath, content),
			indexFiles: (files) => client.indexFiles(files),
			deleteFile: (filePath) => client.deleteFile(filePath),
			recover: (inputs) => client.recover(inputs),
			listCommitted: () => client.listCommitted(),
			close: (reason) => client.close(reason),
		};
	// 关键路径:提权必须包在**最终**选用的客户端上,不能只包默认分支 —— 否则注入
	// `createClient` 的调用方(测试、替身、将来的自定义传输)会静默失去「首个提交后登记」,
	// 而这正是 2026-11-05 现场事故的形态:提交全成功、活动指针永远是 null。
	const threadClient: ThreadIndexClient = {
		...baseClient,
		indexFile: async (filePath, content) => {
			const result = await baseClient.indexFile(filePath, content);
			// 关键路径(2026-11-05 死锁修复):提权要读控制指针,而读控制指针与索引路径共用同一
			// 串行化队列;在这里 await 会把下一篇挡在门外 —— 现场表现正是「1 条完成记录后彻底不动」。
			// 因此只在提交成功后**投递**提权,不占住提权路径。
			void promoteOnce();
			return result;
		},
		...(baseClient.indexFiles === undefined ? {} : {
			indexFiles: async (files: Array<{ path: string; content: string }>) => {
				const result = await baseClient.indexFiles!(files);
				void promoteOnce();
				return result;
			},
		}),
	};
	// 关键路径(2026-11-10 真机):事件回调必须在**真实**客户端上生效。对象展开会把
	// 此刻还是 undefined 的四个回调固化成副本的自有属性,协调器之后赋值只改到副本,
	// 线程按篇上报的「变更 / 分块 / 落盘」事件全部丢失 —— 块账本分母与落盘数恒为 0。
	const eventTarget: ThreadIndexClient = deps.createClient === undefined ? client : baseClient;
	Object.defineProperties(threadClient, {
		onFileCommitted: {
			get: () => eventTarget.onFileCommitted ?? null,
			set: (value: ThreadIndexClient['onFileCommitted']) => { eventTarget.onFileCommitted = value; },
			enumerable: true,
			configurable: true,
		},
		onFileChanged: {
			get: () => eventTarget.onFileChanged ?? null,
			set: (value: ThreadIndexClient['onFileChanged']) => { eventTarget.onFileChanged = value; },
			enumerable: true,
			configurable: true,
		},
		onFileChunked: {
			get: () => eventTarget.onFileChunked ?? null,
			set: (value: ThreadIndexClient['onFileChunked']) => { eventTarget.onFileChunked = value; },
			enumerable: true,
			configurable: true,
		},
		onFileBlocksStored: {
			get: () => eventTarget.onFileBlocksStored ?? null,
			set: (value: ThreadIndexClient['onFileBlocksStored']) => { eventTarget.onFileBlocksStored = value; },
			enumerable: true,
			configurable: true,
		},
	});
	const coordinator = new IndexThreadCoordinator({
		client: threadClient,
		vault: deps.vault,
		start: {
			root: deps.indexRoot,
			generationId: deps.generationId,
			configFingerprint: deps.configFingerprint,
			expectedDimension: deps.expectedDimension,
			chunkOptions: deps.chunkOptions,
			// 关键路径:词表在 `client.start()` 时才取值 —— 装配早于词表就绪,提前捕获会让
			// 分块从「词表精确计数」退化成「字符上界计数」。
			get vocabContent() {
				return typeof deps.vocabContent === 'function' ? deps.vocabContent() : deps.vocabContent;
			},
		},
	});
	return { coordinator, client, ...(deps.store === undefined ? {} : { store: deps.store }) };
}

/** 需要先解析代际的装配依赖。 */
export interface AssembleIndexThreadRuntimeDeps extends Omit<AssembleIndexThreadDeps, 'indexRoot' | 'generationId' | 'configFingerprint' | 'expectedDimension'> {
	/** `.index/` 根绝对路径。 */
	indexRoot: string;
	/** 代际管理实例(已绑定 owner)。 */
	generations: IndexGenerations;
	/** 当前配置。 */
	config: IndexConfigDescriptor;
	/** 写所有权 — 迁移与新建都在锁内。 */
	owner: JournalWriteOwner;
	/** 期望向量维度。 */
	expectedDimension?: number;
	/** legacy 只读来源;无旧索引传 null。 */
	legacy?: Parameters<typeof resolveIndexGeneration>[0]['legacy'];
	/** 分块边界(与旧清单交叉核对)。 */
	chunkLimits?: { chunkSize: number; chunkOverlap: number };
}

/**
 * 先解析代际,再装配线程版管线。
 *
 * 关键路径:代际解析不放进线程 —— 它要读写控制指针、跑迁移与回收,属于装配决策;
 * 线程只拿「已经解析好的代际目录与指纹」。
 *
 * @param deps 代际、配置与端口
 * @returns 解析结论与管线;无可用代际时 `resolved` 为 null,调用方走只读或降级
 */
export async function assembleIndexThreadRuntime(deps: AssembleIndexThreadRuntimeDeps): Promise<{
	resolved: ResolvedIndexGeneration | null;
	pipeline: AssembledIndexThreadPipeline | null;
}> {
	const resolution = await resolveIndexGeneration({
		generations: deps.generations,
		indexRoot: deps.indexRoot,
		config: deps.config,
		owner: deps.owner,
		allowCreate: true,
		legacy: deps.legacy ?? null,
		chunkLimits: deps.chunkLimits,
		expectedDimension: deps.expectedDimension,
	});
	const resolved = resolution.resolved;
	if (resolved === null) return { resolved: null, pipeline: null };
	// 关键路径:线程装配在起动线程之前就把布局定下来 —— 先迁移旧单份索引,再读 layout
	// 决定片数,全新库取下限 8。这样线程会话(以及任何重启)打开时读到的都是分片布局,
	// 不会出现「本次单份、下次分片」的撕裂。
	// 迁移失败 fail-closed:不吞错,由调用方整体回落到主线程路径。
	await archiveLegacySingleFileIndex({ generationRoot: resolved.generationRoot });
	const layout = await readShardLayout(resolved.generationRoot);
	const store = createShardedStore({
		root: resolved.generationRoot,
		shardCount: layout?.shardCount ?? shardCountForBlocks(0),
	});
	const pipeline = assembleIndexThreadPipeline({
		...deps,
		indexRoot: resolved.generationRoot,
		generationId: resolved.generationId,
		configFingerprint: resolved.configFingerprint,
		expectedDimension: deps.expectedDimension,
		store,
	});
	// 关键路径:layout 在管线装配成功之后才落盘且幂等;装配失败不留假迁移标记。
	if (layout === null) await ensureShardLayout(resolved.generationRoot, store.shardCount);
	return { resolved, pipeline };
}

/**
 * 线程模式的「首个持久提交后登记活动代际」。
 *
 * 语义与主线程的 {@link createFirstCommitPromoter} 保持一致：只在尚无活动代际时以
 * `upgrade` 模式登记一次；一旦观察到活动指针非空就闩死，不再读控制指针；登记失败只记日志、
 * 不改变已完成的提交结果，并允许下一次调用重试。
 */
function createThreadGenerationPromoter(deps: AssembleIndexThreadDeps): () => Promise<void> {
	let settled = false;
	let retryAvailable = true;
	let inFlight: Promise<void> | null = null;
	const run = async (): Promise<void> => {
		if (settled) return;
		try {
			const generations = deps.generations;
			if (generations === undefined) return;
			const control = await generations.readControl();
			const first = control.activeGenerationId === null;
			const published = first
				? await generations.publishActiveGeneration({ generationId: deps.generationId, mode: 'upgrade' })
				: control;
			// 仅回传磁盘已经确认的当前代际。配置切换仍由完整核对后的 Ready 订阅负责。
			if (published.activeGenerationId === deps.generationId) deps.onGenerationPromoted?.(deps.generationId);
			settled = true;
			if (first) devLogger.info('index', `线程模式首次提交完成,登记活动代际 ${deps.generationId}`);
		}
		catch (error) {
			devLogger.warn('index', '线程模式登记活动代际失败(提交结果不受影响)', error);
			// 首批可能就是最后一批。只补试一次，重读指针以处理已写成功但回执失败的情况。
			if (retryAvailable) {
				retryAvailable = false;
				await run();
			}
		}
	};
	return () => {
		if (settled) return Promise.resolve();
		if (!inFlight) {
			inFlight = run().finally(() => { inFlight = null; });
			deps.onActivationPending?.(inFlight);
		}
		return inFlight;
	};
}
