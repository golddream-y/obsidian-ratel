/**
 * @file src/ui/knowledge/launch.ts
 * @description 校验本地技能、提供安全的聊天交接，并在派发前重新检查来源。
 * @module ui/knowledge/launch
 */
import { Notice } from 'obsidian';
import type RatelVaultPlugin from '../../main';
import { KnowledgePolicy } from '../../adapters/knowledge-storage';
import type { LocalSkillHandoff } from '../../core/agent-loop';
import { validateCitations, type KnowledgeCitation } from '../../core/knowledge-launch';
import { tNow } from '../../i18n';
import { KNOWLEDGE_SKILL_NAME, useKnowledgeHandoff, resolveKnowledgeEntry, type KnowledgeEntry } from '../../skills/analysis-entry';

type Failure = Extract<KnowledgeEntry, {ok:false}>['reason'];
export type KnowledgeReady = (sessionId:string, identity:string) => void;

/** 入口只持有本地版本凭证，不持有分析内容。插件卸载后在途复查同样失效。 */
export class KnowledgeLaunch {
	private closed=false;

	constructor(private plugin:RatelVaultPlugin, private root:string, private appVersion:string) {}

	/** 阻止迟到的打开操作。 */
	close():void {this.closed=true;}

	/** 斜杠命令和对话交接共用同一来源判定。 */
	matches():Promise<boolean> {
		return useKnowledgeHandoff(this.plugin.skillRegistry,this.plugin.skillInstaller);
	}

	/** 复查全局托管文件及当前库的高优先级覆盖。 */
	async resolve():Promise<KnowledgeEntry> {
		const {plugin}=this;
		try {
			const entry=await resolveKnowledgeEntry(plugin.skillRegistry,plugin.skillInstaller,this.appVersion);
			if (entry.ok && await plugin.vault.fileExists('.ratel/skills/'+KNOWLEDGE_SKILL_NAME+'/SKILL.md')) {
				return {ok:false,reason:'shadowed'};
			}
			if (!this.closed) return entry;
		} catch { /* 安装状态或文件不可读时不启用分析。 */ }
		return {ok:false,reason:'invalid'};
	}

	/** 本次请求仍须由同一份技能提供分析问题。 */
	async current(identity:string):Promise<boolean> {
		const entry=await this.resolve();
		return entry.ok && entry.identity===identity;
	}

	/** 不自动访问商店，用户主动点击后才进入管理界面。 */
	unavailable(reason:Failure):void {
		if (this.closed) return;
		const fragment=createFragment();
		fragment.createDiv({text:tNow(`knowledge.${reason}`)});
		const button=fragment.createEl('button',{text:tNow('knowledge.manage')});
		const notice=new Notice(fragment,9000);
		button.addEventListener('click',()=>{
			notice.hide();
			if (!this.closed) this.plugin.openSkillManageModal();
		},{once:true});
	}

	/** 终止工具批次，只把入口交给原会话，不打开面板或返回材料。 */
	handoff(ready:KnowledgeReady):LocalSkillHandoff {
		return {
			skillName:KNOWLEDGE_SKILL_NAME,
			matches:()=>this.matches(),
			skipped:tNow('knowledge.skippedTool'),
			failed:tNow('knowledge.invalid'),
			onHandoff:async(sessionId,signal)=>{
				const entry=await this.resolve();
				if (signal?.aborted || this.closed) throw new Error('交接已取消');
				if (!entry.ok) {
					this.unavailable(entry.reason);
					return 'Error: '+tNow(`knowledge.${entry.reason}`);
				}
				ready(sessionId,entry.identity);
				return tNow('knowledge.ready');
			},
		};
	}

	/** 队列属于当前库的插件实例。每次复查均读取最新排除规则和原文版本。 */
	async validDraft(sessionId:string,refs:KnowledgeCitation[]):Promise<boolean> {
		const entry=await this.resolve();
		const policy=new KnowledgePolicy(this.root);
		if (!entry.ok || !await policy.refresh()) return false;
		return validateCitations(refs,sessionId,{
			identity:entry.identity,
			current:async()=>await this.current(entry.identity) && await policy.unchanged(),
			allowed:path=>policy.allows(path) && !this.plugin.indexController.isExcluded(path),
			read:path=>this.plugin.vault.readFile(path),
		});
	}
}
