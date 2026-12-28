/**
 * @file src/ui/knowledge/vector-host.ts
 * @description 向主对话提供按需打开的向量工具，复用已有索引，不创建额外的模型客户端
 * @module ui/knowledge/vector-host
 */
import type RatelVaultPlugin from '../../main';
import { KnowledgeWorkerClient } from '../../adapters/knowledge-worker-client';
import { KnowledgePolicy } from '../../adapters/knowledge-storage';
import { createVectorTools } from '../../core/vector-tools';
import type { RunTools } from '../../core/tool-registry';
import { isIndexableMarkdownPath } from '../../utils/path-safety';
import { tNow } from '../../i18n';

/** 每轮独立创建作用域。只在模型实际请求概览后才访问当前索引和排除规则。 */
export function chatVectorTools(plugin:RatelVaultPlugin, root:string, sessionId:string, signal?:AbortSignal):RunTools {
	const policy = new KnowledgePolicy(root);
	const {vault} = plugin;
	const run = createVectorTools(async () => {
		await plugin.pendingIndexActivation;
		const runtime = plugin.knowledgeRuntime();
		if (!runtime?.ready || signal?.aborted || !await policy.refresh()) throw new Error(tNow('discovery.noIndex'));
		const {client, identity} = runtime;
		return {
			identity, client, dimensions:512, worker:new KnowledgeWorkerClient(),
			files:()=>vault.listMarkdownFiles(), stat:path=>vault.stat(path), read:path=>vault.readFile(path),
			verified:path=>runtime.verified(path),
			allowed:path=>isIndexableMarkdownPath(path) && policy.allows(path) && !plugin.indexController.isExcluded(path),
			// 当前对话正在等待本工具。其他任务的索引读取由 KnowledgeSession 的游标串行化。
			busy:()=>false,
			current:()=>{
				const next=plugin.knowledgeRuntime();
				return !!next?.ready && next.client===client && next.identity===identity;
			},
		};
	}, (report,current)=>plugin.reportLinks.publish(sessionId,report,current), signal, ()=>policy.unchanged());
	return run;
}
