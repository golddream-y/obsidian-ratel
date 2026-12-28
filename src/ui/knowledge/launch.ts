/**
 * @file src/ui/knowledge/launch.ts
 * @description 兼容旧分析记录，跳转和引用前重新检查授权与来源。
 * @module ui/knowledge/launch
 */
import type { AtlasLocations } from '../../ports/persistence';
import type RatelVaultPlugin from '../../main';
import { KnowledgePolicy } from '../../adapters/knowledge-storage';
import { validateCitations, type KnowledgeCitation } from '../../core/knowledge-launch';
import { KNOWLEDGE_SKILL_NAME, resolveKnowledgeEntry, type KnowledgeEntry } from '../../skills/analysis-entry';

/** 旧记录仅供定位和引用。插件卸载后在途复查同样失效。 */
export class KnowledgeLaunch {
	private closed=false;

	constructor(private plugin:RatelVaultPlugin, private root:string, private appVersion:string) {}

	/** 阻止迟到的打开操作。 */
	close():void {this.closed=true;}

	/** 复查全局托管文件及当前库的高优先级覆盖。 */
	async resolve():Promise<KnowledgeEntry> {
		const {plugin}=this;
		try {
			const revision=plugin.skillRegistry.getEntryRevision(KNOWLEDGE_SKILL_NAME);
			const entry=await resolveKnowledgeEntry(plugin.skillRegistry,plugin.skillInstaller,this.appVersion);
			if (entry.ok && await plugin.vault.fileExists('.ratel/skills/'+KNOWLEDGE_SKILL_NAME+'/SKILL.md')) {
				return {ok:false,reason:'shadowed'};
			}
			if (entry.ok && (!plugin.skillRegistry.isEnabled(KNOWLEDGE_SKILL_NAME) ||
				revision!==plugin.skillRegistry.getEntryRevision(KNOWLEDGE_SKILL_NAME))) return {ok:false,reason:'modified'};
			if (!this.closed) return entry;
		} catch { /* 安装状态或文件不可读时不启用分析。 */ }
		return {ok:false,reason:'invalid'};
	}

	/** 本次请求仍须由同一份技能提供分析问题。 */
	async current(identity:string):Promise<boolean> {
		const entry=await this.resolve();
		return entry.ok && entry.identity===identity;
	}

	/** 重启后的出处只可定位，必须重新通过技能、排除规则和正文版本检查。 */
	async location(sessionId:string,saved:AtlasLocations,index:number):Promise<{path:string;line:number}|undefined> {
		const ref=saved.refs?.[index];
		if (!ref || !Number.isSafeInteger(ref.line) || ref.line<0 || typeof ref.path!=='string') return;
		const {path,line,version}=ref;
		if (!this.plugin.vault.listMarkdownFiles().includes(path)) return;
		const entry=await this.resolve();
		if (!entry.ok || !entry.installIdentity || entry.installIdentity!==saved.identity) return;
		if (!await this.validDraft(sessionId,[{sessionId,identity:entry.identity,markdown:'',sources:[{path,version}]}])) return;
		return {path,line};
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
