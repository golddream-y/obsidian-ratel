// @vitest-environment jsdom
/**
 * @file tests/ui/knowledge-job.test.ts
 * @description 普通对话取数复用现有索引。历史报告位置仍按旧授权复核。
 * @module tests/ui/knowledge-job
 */
import { expect,it,vi } from 'vitest';
import type RatelVaultPlugin from '../../src/main';
import { sha256 } from '../../src/utils/hash';
import { chatVectorTools } from '../../src/ui/knowledge/vector-host';
import { KnowledgeLaunch } from '../../src/ui/knowledge/launch';

const {chat,credentials,dispose}=vi.hoisted(()=>({chat:vi.fn(),credentials:vi.fn(),dispose:vi.fn()}));
vi.mock('../../src/adapters/knowledge-worker-client',async()=>{
	const {KnowledgeEngine}=await import('../../src/core/knowledge-mining');
	return {KnowledgeWorkerClient:class extends KnowledgeEngine { dispose() {dispose();} }};
});
vi.mock('../../src/adapters/llm-openai-compat',()=>({OpenAICompatLLM:class {chat=chat;}}));
vi.mock('../../src/secrets/ratel-secrets',()=>({requiresChatApiKey:()=>true,resolveChatApiKey:credentials}));
vi.mock('../../src/adapters/knowledge-storage',()=>({KnowledgePolicy:class {
	async refresh(){return true;}
	async unchanged(){return true;}
	allows(){return true;}
}}));
vi.mock('../../src/skills/analysis-entry',()=>({
	KNOWLEDGE_SKILL_NAME:'knowledge-mining',
	resolveKnowledgeEntry:async()=>({ok:true,identity:'initial',installIdentity:'stable',questions:'逐字核验'}),
}));

async function fixture(){
	chat.mockClear();
	credentials.mockClear();
	dispose.mockClear();
	const paths=Array.from({length:16},(_,i)=>'记录'+i+'.md');
	const records=await Promise.all(paths.map(async path=>({path,inputHash:await sha256(path+' 的原文。'),chunkCount:1,revision:1})));
	const client={listAnalyzable:async()=>records,openAnalysis:async()=>'c',closeAnalysis:async()=>{},
		pageAnalysis:async()=>({done:true,rows:paths.map((path,i)=>{
			const vector=new Float32Array(512);vector[0]=1;vector[1]=i%3;
			return {path,headingPath:[],chunkIndex:0,startOffset:0,vector};
		})})};

	const registry={getEntryRevision:vi.fn(()=>1),isEnabled:vi.fn(()=>true)};

	const vault={listMarkdownFiles:()=>paths,readFile:async(path:string)=>path+' 的原文。',stat:()=>({mtime:2,size:30}),
		fileExists:vi.fn(async()=>false)};
	const plugin={skillRegistry:registry,vault,indexController:{isExcluded:()=>false},sessionRuns:{runningCount:()=>0},
		knowledgeRuntime:()=>({client,identity:'vectors',verified:()=>true,ready:true})} as unknown as RatelVaultPlugin;
	const launch=plugin.knowledgeLaunch=new KnowledgeLaunch(plugin,'unused','1.0.0');
	const controller=new AbortController();
	const run=chatVectorTools(plugin,'unused','chat',controller.signal);
	const scan=()=>run.tools.find(t=>t.definition.name==='vector_overview')!.execute({});
	return {plugin,launch,registry,vault,controller,run,scan};
}

it('旧来源兼容层不再含启动分析和弹出操作入口',async()=>{
	const {launch,run}=await fixture();
	try {
		expect(launch).not.toHaveProperty('start');
		expect(launch).not.toHaveProperty('unavailable');
	} finally {launch.close();run.close();}
});

it('通用向量查询不依赖知识挖掘安装状态、模型配置或任何独立推理',async()=>{
	const {run,scan,registry}=await fixture();
	registry.isEnabled.mockReturnValue(false);
	try {
		expect(await scan()).toMatchObject({total:16,indexed:16});
		expect(registry.isEnabled).not.toHaveBeenCalled();
		expect(credentials).not.toHaveBeenCalled();
		expect(chat).not.toHaveBeenCalled();
	} finally {run.close();}
	expect(dispose).toHaveBeenCalledOnce();
});

it('宿主分析 - 验证覆盖文件时停用技能 - 交接失效',async()=>{
	const {registry,launch,vault}=await fixture();
	vault.fileExists.mockImplementationOnce(async()=>{registry.isEnabled.mockReturnValue(false);return false;});
	expect((await launch.resolve()).ok).toBe(false);
	launch.close();
});

it('取消对话后释放计算线程，拒绝继续取数',async()=>{
	const {scan,controller,run}=await fixture();
	await scan();
	controller.abort();
	expect(await run.check()).toBe(false);
	await expect(scan()).rejects.toThrow();
	expect(dispose).toHaveBeenCalledOnce();
});

it('索引刚就绪时等待活动指针，索引切换后阻止继续使用快照', async()=>{
	const {plugin,run,scan}=await fixture();
	let finish!:()=>void;
	plugin.pendingIndexActivation=new Promise<void>(resolve=>{finish=resolve;});
	const runtime=vi.spyOn(plugin,'knowledgeRuntime');
	try {
		const opening=scan();
		await Promise.resolve();
		expect(runtime).not.toHaveBeenCalled();
		finish();
		expect(await opening).toMatchObject({indexed:16});
		const old=plugin.knowledgeRuntime()!;
		runtime.mockReturnValue({...old, identity:'new-index'});
		expect(await run.check()).toBe(false);
	} finally {finish();run.close();}
});

it('保留的出处 - 重启后复查版本、排除规则和技能 - 不发送旧引用',async()=>{
	const {launch,plugin,vault}=await fixture();
	const path=vault.listMarkdownFiles()[0]!;
	const saved={identity:'stable',refs:[{path,version:await sha256(await vault.readFile(path)),line:0}]};
	try {
		expect(await launch.location('chat',saved,0)).toEqual({path,line:0});
		expect(await launch.location('chat',saved,1)).toBeUndefined();
		expect(await launch.location('chat',{...saved,identity:'old'},0)).toBeUndefined();
		expect(await launch.location('chat',{...saved,refs:[{path:'../a.md',line:0,version:'old'}]},0)).toBeUndefined();
		plugin.indexController.isExcluded=()=>true;
		expect(await launch.location('chat',saved,0)).toBeUndefined();
		plugin.indexController.isExcluded=()=>false;
		vault.readFile=async()=>'edited';
		expect(await launch.location('chat',saved,0)).toBeUndefined();
		expect(chat).not.toHaveBeenCalled();
	} finally {launch.close();}
});
