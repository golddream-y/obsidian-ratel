/**
 * @file src/ui/knowledge/KnowledgeModal.ts
 * @description 宿主只在打开梳理窗口后装配分析，关闭和撤权时停止
 * @module ui/knowledge/KnowledgeModal
 */
import { Modal, Notice } from 'obsidian';
import { join } from 'node:path';
import { mount,unmount } from 'svelte';
import type RatelVaultPlugin from '../../main';
import type { MiningClient, MiningHost } from '../../core/knowledge-session';
import type { KnowledgeEntry } from '../../skills/analysis-entry';
import type { KnowledgeCitation } from '../../core/knowledge-launch';
import { KnowledgeCache } from '../../adapters/knowledge-cache';
import { KnowledgeWorkerClient } from '../../adapters/knowledge-worker-client';
import { KnowledgeDecisions,KnowledgePolicy } from '../../adapters/knowledge-storage';
import { OpenAICompatLLM } from '../../adapters/llm-openai-compat';
import { requiresChatApiKey,resolveChatApiKey } from '../../secrets/ratel-secrets';
import { getEffectiveChatModelMaxTokens } from '../../utils/context-window';
import { isIndexableMarkdownPath } from '../../utils/path-safety';
import { tNow } from '../../i18n';
import { KnowledgeController } from './controller';
import KnowledgePanel from './KnowledgePanel.svelte';

interface Runtime {identity:string;client:MiningClient;ready:boolean;verified(path:string):boolean}

/** 窗口持有独立分析线程，绝不启动索引写入或主动触发嵌入。 */
export class KnowledgeModal extends Modal {
	private component?:ReturnType<typeof mount>;
	private readonly cleanups:Array<()=>void>=[];
	private readonly actions: KnowledgeController;
	private readonly policy:KnowledgePolicy;
	private readonly cache:KnowledgeCache;
	private readonly decisions:KnowledgeDecisions;
	private readonly worker=new KnowledgeWorkerClient();
	private closed=false;
	private initialized=false;
	private warned=false;
	private lastInput=0;
	private readonly touch=()=>{this.lastInput=Date.now();};
	private snapshot?:Runtime;

	constructor(
		private readonly plugin:RatelVaultPlugin,
		root:string,
		private readonly entry:Extract<KnowledgeEntry,{ok:true}>,
		private readonly runtime:()=>Runtime|undefined,
		private readonly done:()=>void,
		insert?:(block:Omit<KnowledgeCitation,'sessionId'>)=>void,
	) {
		super(plugin.app);
		this.policy=new KnowledgePolicy(root);
		this.cache=new KnowledgeCache(join(root,this.app.vault.configDir,'plugins',plugin.manifest.id));
		this.decisions=new KnowledgeDecisions(join(root,this.app.vault.configDir,'plugins',plugin.manifest.id),this.policy);
		let saveTarget:string|undefined;
		this.actions=new KnowledgeController({
			questions:entry.questions,
			host:()=>this.host(),
			check:()=>this.check(),
			decisions:{
				readKnowledge:paths=>this.decisions.readKnowledge(paths).catch(()=>{this.warnDecisions();return [];}),
				readMany:keys=>this.decisions.readMany(keys).catch(()=>{this.warnDecisions();return new Map<string,string>();}),
				readRelations:ids=>this.decisions.readRelations(ids).catch(()=>{this.warnDecisions();return new Map<string,string|null>();}),
				write:(key,text,paths,active,effect)=>this.decisions.write(key,text,paths,active,effect),
				clear:()=>this.decisions.clear(),
			},
			clearCache:()=>{this.worker.dispose();return this.cache.clear();},
			model:()=>this.model(),
			open:async part=>{
				await plugin.vault.revealDiscovery(part.path,part.line);
				this.close();
			},
			previewSave:()=>saveTarget=tNow('knowledge.short')+'-'+String(Date.now())+'.md',
			save:async (text,name)=>{
				if (!name || name!==saveTarget) throw new Error('保存预览已失效');
				await plugin.vault.createDiscovery(name,text);
				saveTarget=undefined;
			},
			insert:insert ? (markdown,sources)=>{insert({markdown,sources,identity:entry.identity});this.close();}:undefined,
		});
	}

	private model() {
		const s=this.plugin.settings;
		try {
			const url=new URL(s.chatApiBase);
			if (!['http:','https:'].includes(url.protocol) || url.username || url.password || !s.chatModel.trim()) return;
			const key=resolveChatApiKey(this.app,s);
			if (!key && requiresChatApiKey(s)) return;
			return {
				label:s.chatModel+' · '+url.origin,
				context:getEffectiveChatModelMaxTokens(s),
				// 独立、单次、无工具调用，不沿用聊天的自动重试包装。
				route:JSON.stringify([s.chatApiBase,s.chatModel,s.chatHeaders]),
				client:new OpenAICompatLLM({singleAttempt:true, apiBase:s.chatApiBase,apiKey:key??'',model:s.chatModel,headers:s.chatHeaders}),
			};
		} catch {return undefined;}
	}

	private allowed(path:string):boolean {
		return isIndexableMarkdownPath(path) && this.policy.allows(path) && !this.plugin.indexController.isExcluded(path);
	}

	private host():MiningHost {
		const runtime=this.runtime();
		this.snapshot=runtime;
		const client=runtime?.ready ? runtime.client : undefined;
		const vault=this.plugin.vault;
		return {
			identity:runtime?.identity??'manual', dimensions:512,client,
			files:()=>vault.listMarkdownFiles(),
			allowed:path=>this.allowed(path),
			read:path=>vault.readFile(path),
			stat:path=>vault.stat(path),
			current:()=>!this.closed && (!client || this.runtime()?.identity===runtime?.identity),
			busy:()=>Date.now()-this.lastInput<300 || this.plugin.sessionRuns.runningCount()>0,
			worker:this.worker,cache:this.cache,
			verified:path=>runtime?.verified(path)??false,
		};
	}

	private warnDecisions():void {
		if (this.warned || this.closed) return;
		this.warned=true;
		new Notice(tNow('knowledge.decisionsUnavailable'));
	}

	private async prune():Promise<void> {
		const allowed=this.plugin.vault.listMarkdownFiles().filter(p=>this.allowed(p));
		await Promise.all([
			this.cache.scope(allowed),
			this.decisions.prune(allowed).catch(()=>this.warnDecisions()),
		]);
	}

	private async check():Promise<boolean> {
		if (this.closed) return false;
		if (!await this.plugin.knowledgeLaunch.current(this.entry.identity)) {
			if (!this.closed) {
				this.close();
				new Notice(tNow('knowledge.outdated'));
			}
			return false;
		}
		const ok=await this.policy.refresh();
		if (this.closed) return false;
		if (!ok || (this.snapshot?.ready && this.snapshot.client!==this.runtime()?.client)) {
			this.actions.invalidate();
			this.worker.dispose();
			if (!ok) await this.cache.clear();
			if (!ok) await this.prune();
			this.snapshot=undefined;
			this.initialized=false;
			return false;
		}
		if (!this.initialized) {
			await this.prune();
			this.initialized=true;
		}
		return !this.closed;
	}

	/** 安装文件和排除规则变更监听。默认不取索引、不读正文。 */
	onOpen():void {
		this.titleEl.setText(tNow('knowledge.title'));
		this.modalEl.addClass('ratel-knowledge-modal');
		this.component=mount(KnowledgePanel,{target:this.contentEl,props:{actions:this.actions}});
		const vault=this.plugin.vault;
		const invalidate=()=>{
			this.actions.invalidate();
			this.snapshot=undefined;
			this.initialized=false;
		};
		const change=(path:string)=>{
			if (this.initialized && isIndexableMarkdownPath(path) && this.actions.includes(path)) {
				this.actions.invalidate(true);
				this.snapshot=undefined;
			}
		};
		const removed=(path:string,oldPath?:string)=>{
			if (!this.initialized) return;
			if (this.actions.includes(path) || (oldPath && this.actions.includes(oldPath))) {
				invalidate();
				this.worker.dispose();
			}
			void this.prune().catch(invalidate);
		};
		this.cleanups.push(vault.onFileModify(change),vault.onFileDelete(removed),vault.onFileRename(removed));
		const doc=this.contentEl.ownerDocument;
		doc.addEventListener('input',this.touch,true);
		this.cleanups.push(()=>doc.removeEventListener('input',this.touch,true));
		const timer=window.setInterval(()=>{
			if (this.initialized) void this.check().catch(invalidate);
		},1500);
		this.cleanups.push(()=>window.clearInterval(timer));
	}

	/** 立即断开请求和计时器，等组件卸载后清理 DOM。 */
	onClose():void {
		this.closed=true;
		this.actions.cancel();
		this.worker.dispose();
		for (const cleanup of this.cleanups.splice(0)) cleanup();
		if (this.component) void unmount(this.component).finally(()=>this.contentEl.empty());
		this.done();
	}
}
