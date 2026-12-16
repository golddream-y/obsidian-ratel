/**
 * @file tests/settings/chat-profiles-ui.test.ts
 * @description 多套配置新建、复制、切换及独立密钥验证
 * @module tests/settings/chat-profiles-ui
 */
import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import {
	assignStoredProfileProvider,
	profileSelectNeedsSwitch,
	resolveHeaderChatModel,
	switchChatProfile,
	createChatProfile,
	copyChatProfile,
	deleteChatProfile,
	inferChatProvider,
	migrateChatProviderIds,
	readProfileWindow,
	syncChatWindow,
	writeStoredProfileModel,
	type ChatProfile,
} from '../../src/settings/chat-profiles';
import type { ModelsDevCatalog } from '../../src/settings/model-catalog';
import {
	chatProfileSecretId,
	resolveChatApiKey,
	requiresChatApiKey,
	setChatProfileSecret,
} from '../../src/secrets/ratel-secrets';

function catalogOf(providerId: string, model: string, context: number, output = 1024): ModelsDevCatalog {
	return {
		[providerId]: {
			id: providerId,
			models: {
				[model]: { id: model, limit: { context, output }, tool_call: true },
			},
		},
	};
}

const base = () => ({
	chatModel: 'm-current',
	chatApiBase: 'https://current',
	contextLengthPreset: '256k' as const,
	chatModelMaxTokens: 256_000,
	// 关键路径:标注 ChatProfile[] 使 windowUserSet 可选字段对测试可见(旧 data.json 无此字段)
	chatProfiles: [
		{ id: 'p1', name: 'A', apiBase: 'https://a', model: 'm1', providerId: 'acme', contextLengthPreset: '128k' as const, chatModelMaxTokens: 128_000 },
	] as ChatProfile[],
	activeChatProfileId: 'p1',
});

describe('switchChatProfile', () => {
	it('切到另一套 - 当前四字段换成该套', () => {
		const s = base();
		switchChatProfile(s as never, 'p1');
		expect(s.chatModel).toBe('m1');
		expect(s.chatApiBase).toBe('https://a');
		expect(s.activeChatProfileId).toBe('p1');
	});

	it('切换后上限按映射表更新 - 命中则写入该套', async () => {
		const s = base();
		switchChatProfile(s as never, 'p1');
		// 查表由调用方 syncChatWindow 负责;此处断言切换本身不改上限字段以外的部分
		expect(s.chatModelMaxTokens).toBe(128_000);
	});
});

describe('新建与复制配置', () => {
	it('新建配置 - 当前已有模型 - 空配置且不切换当前', () => {
		const s = base();
		const created = createChatProfile(s as never, '新模型');
		expect(created.apiBase).toBe('');
		expect(created.model).toBe('');
		expect(created.providerId).toBe('custom');
		expect(created.windowUserSet).toBeUndefined();
		expect(s.activeChatProfileId).toBe('p1');
		expect(s.chatModel).toBe('m-current');
		expect(s.chatProfiles).toHaveLength(2);
	});

	it('新建配置 - 旧全局密钥存在 - 不借用旧密钥', () => {
		const s = base();
		const created = createChatProfile(s as never, '新模型');
		created.apiBase = 'https://new.example/v1';
		const app = { secretStorage: { getSecret: () => 'legacy-key' } } as unknown as App;
		// 只给全局槽位密钥，新配置的专用槽位为空。
		app.secretStorage.getSecret = (id) => id === 'ratel-chat-openai-compatible' ? 'legacy-key' : null;
		expect(resolveChatApiKey(app, { chatApiBase: created.apiBase, chatProfiles: s.chatProfiles, activeChatProfileId: created.id })).toBeNull();
	});

	it('复制配置 - 来源不是当前且全局字段不同 - 复制指定来源不切换', () => {
		const s = base();
		s.chatProfiles.push({ ...s.chatProfiles[0]!, id: 'p2', name: 'B', model: 'source-model', apiBase: 'https://source.example/v1', windowUserSet: true });
		const created = copyChatProfile(s as never, 'p2', 'B 副本');
		expect(created).toMatchObject({ name: 'B 副本', model: 'source-model', apiBase: 'https://source.example/v1', windowUserSet: true });
		expect(created?.id).not.toBe('p2');
		expect(s.activeChatProfileId).toBe('p1');
		expect(s.chatModel).toBe('m-current');
	});

	it('复制配置 - 来源有专用密钥 - 独立槽位且保留来源密钥', () => {
		const s = base();
		s.chatProfiles[0]!.keySerial = 1;
		const source = s.chatProfiles[0]!;
		const store: Record<string, string> = { [chatProfileSecretId(source)]: 'source-key' };
		const app = { secretStorage: { getSecret: (id: string) => store[id] ?? null, setSecret: (id: string, value: string) => { store[id] = value; } } } as unknown as App;
		const key = resolveChatApiKey(app, { chatApiBase: source.apiBase, chatProfiles: s.chatProfiles, activeChatProfileId: source.id });
		const copied = copyChatProfile(s as never, source.id, '副本');
		if (!copied || !key) throw new Error('复制失败');
		setChatProfileSecret(app, copied, key);
		expect(chatProfileSecretId(copied)).not.toBe(chatProfileSecretId(source));
		expect(store[chatProfileSecretId(copied)]).toBe('source-key');
		expect(store[chatProfileSecretId(source)]).toBe('source-key');
		expect(resolveChatApiKey(app, { chatApiBase: copied.apiBase, chatProfiles: s.chatProfiles, activeChatProfileId: copied.id })).toBe('source-key');
		expect(s.activeChatProfileId).toBe('p1');
	});

	it('复制配置 - 来源不存在 - 不创建且不切换', () => {
		const s = base();
		expect(copyChatProfile(s as never, 'missing', '副本')).toBeUndefined();
		expect(s.chatProfiles).toHaveLength(1);
		expect(s.activeChatProfileId).toBe('p1');
	});
});

describe('deleteChatProfile', () => {
	it('删除非当前套 - 从列表移除', () => {
		const s = base();
		s.chatProfiles.push({ id: 'p2', name: 'B', apiBase: 'https://b', model: 'm2', contextLengthPreset: '128k', chatModelMaxTokens: 128_000 });
		deleteChatProfile(s as never, 'p2');
		expect(s.chatProfiles.map((p) => p.id)).toEqual(['p1']);
	});

	it('删除当前套 - 只做数组移除 - 是否允许与切到哪套由删除计划判定', () => {
		const s = base();
		// 关键路径(S-CHAT-PROFILE-DELETE):这层不再抛错;先切相邻套由 planChatProfileDeletion 与编排负责。
		deleteChatProfile(s as never, 'p1');
		expect(s.chatProfiles).toHaveLength(0);
		expect(s.activeChatProfileId).toBe('p1');
	});
});

describe('inferChatProvider - 由地址推断提供商', () => {
	it('推断提供商 - 官方 DeepSeek 地址 - 返回 deepseek', () => {
		expect(inferChatProvider('https://api.deepseek.com')).toBe('deepseek');
	});

	it('推断提供商 - Ollama 本地地址(带与不带 /v1)- 返回 ollama', () => {
		expect(inferChatProvider('http://localhost:11434/v1')).toBe('ollama');
		expect(inferChatProvider('http://localhost:11434')).toBe('ollama');
	});

	it('推断提供商 - 其他地址 - 返回 custom', () => {
		expect(inferChatProvider('https://example.com/v1')).toBe('custom');
	});
});

describe('syncChatWindow - 窗口一行查表写入', () => {
	it('查表命中 - 写入 preset 与 tokens 并镜像活跃套', async () => {
		const s = base();
		const result = await syncChatWindow(s as never, {
			catalog: catalogOf('acme', 'm-current', 200_000),
			clearOnMiss: true,
		});
		expect(result.applied).toBe(true);
		expect(result.tokens).toBe(200_000);
		expect(s.contextLengthPreset).toBe('200k');
		expect(s.chatModelMaxTokens).toBe(200_000);
		expect(s.chatProfiles[0]!.contextLengthPreset).toBe('200k');
		expect(s.chatProfiles[0]!.chatModelMaxTokens).toBe(200_000);
	});

	it('查表命中且值未变 - changed 为 false(防重渲染循环)', async () => {
		const s = base();
		const result = await syncChatWindow(s as never, {
			catalog: catalogOf('acme', 'm-current', 256_000),
			clearOnMiss: true,
		});
		expect(result.applied).toBe(true);
		expect(result.changed).toBe(false);
	});

	it('活跃套 windowUserSet 为真 - 跳过查表不覆盖', async () => {
		const s = base();
		s.chatProfiles[0]!.windowUserSet = true;
		const result = await syncChatWindow(s as never, {
			catalog: catalogOf('acme', 'm-current', 1_048_576, 393_216),
			clearOnMiss: true,
		});
		expect(result.skipped).toBe(true);
		expect(result.applied).toBe(false);
		expect(result.output).toBe(393_216);
		expect(s.chatModelMaxTokens).toBe(256_000);
	});

	it('查不到且 clearOnMiss - 清空旧上限写 custom/0 并镜像活跃套', async () => {
		const s = base();
		const result = await syncChatWindow(s as never, {
			catalog: {},
			clearOnMiss: true,
		});
		expect(result.applied).toBe(false);
		expect(result.changed).toBe(true);
		expect(s.contextLengthPreset).toBe('custom');
		expect(s.chatModelMaxTokens).toBe(0);
		expect(s.chatProfiles[0]!.contextLengthPreset).toBe('custom');
		expect(s.chatProfiles[0]!.chatModelMaxTokens).toBe(0);
	});

	it('查不到且保留旧值(clearOnMiss=false)- 不写入', async () => {
		const s = base();
		const result = await syncChatWindow(s as never, {
			catalog: {},
			clearOnMiss: false,
		});
		expect(result.applied).toBe(false);
		expect(result.changed).toBe(false);
		expect(s.chatModelMaxTokens).toBe(256_000);
		expect(s.chatProfiles[0]!.chatModelMaxTokens).toBe(128_000);
	});

	it('旧库活跃套无 windowUserSet 字段 - 照常查表写入', async () => {
		const s = base();
		// 关键路径:旧 data.json 无 windowUserSet,undefined 视为未锁定
		expect(s.chatProfiles[0]!.windowUserSet).toBeUndefined();
		const result = await syncChatWindow(s as never, {
			catalog: catalogOf('acme', 'm-current', 128_000),
			clearOnMiss: true,
		});
		expect(result.applied).toBe(true);
		expect(s.chatModelMaxTokens).toBe(128_000);
	});

	it('syncChatWindow - 同一模型 id 不同 providerId - 写入各自窗口', async () => {
		const s = base();
		s.chatProfiles[0]!.providerId = 'deepseek';
		s.chatModel = 'deepseek-v4-flash';
		const catalog: ModelsDevCatalog = {
			deepseek: {
				id: 'deepseek',
				models: { 'deepseek-v4-flash': { id: 'deepseek-v4-flash', limit: { context: 1_000_000, output: 393_216 }, tool_call: true } },
			},
			reseller: {
				id: 'reseller',
				models: { 'deepseek-v4-flash': { id: 'deepseek-v4-flash', limit: { context: 524_288, output: 8192 }, tool_call: true } },
			},
		};
		await syncChatWindow(s as never, { catalog, clearOnMiss: true });
		expect(s.chatModelMaxTokens).toBe(1_000_000);
		s.chatProfiles[0]!.providerId = 'reseller';
		s.chatProfiles[0]!.windowUserSet = false;
		const second = await syncChatWindow(s as never, { catalog, clearOnMiss: true });
		expect(second.tokens).toBe(524_288);
		expect(second.output).toBe(8192);
		expect(s.chatModelMaxTokens).toBe(524_288);
	});
});

describe('readProfileWindow - 窗口一行只读展示', () => {
	it('当前套 - 名单窗口与用户值不同 - 保留用户值并把名单上限作为提示', () => {
		const s = base();
		const before = JSON.stringify(s);
		const view = readProfileWindow(
			s as never,
			s.chatProfiles[0]!,
			catalogOf('acme', 'm1', 1_048_576, 393_216),
		);
		expect(view).toEqual({
			tokens: 256_000,
			limit: 1_048_576,
			output: 393_216,
		});
		// 关键路径:渲染路径不得改写设置或这一套自己的窗口
		expect(JSON.stringify(s)).toBe(before);
	});

	it('非当前套 - 用这一套自己的窗口，不读全局值', () => {
		const s = base();
		s.chatProfiles.push({
			id: 'p2',
			name: 'B',
			apiBase: 'https://b',
			model: 'm2',
			providerId: 'acme',
			contextLengthPreset: 'custom',
			chatModelMaxTokens: 8_000,
		});
		const view = readProfileWindow(
			s as never,
			s.chatProfiles[1]!,
			catalogOf('acme', 'm2', 1_048_576),
		);
		expect(view.tokens).toBe(8_000);
		expect(view.limit).toBe(1_048_576);
	});

	it('断网无名单 - 只返回用户值，不给上限提示', () => {
		const s = base();
		const view = readProfileWindow(s as never, s.chatProfiles[0]!, null);
		expect(view).toEqual({ tokens: 256_000 });
	});
});

describe('migrateChatProviderIds', () => {
	it('migrateChatProviderIds - 无 providerId - 只推断 deepseek、ollama、custom', () => {
		const s = base();
		s.chatProfiles = [
			{ id: 'a', name: 'D', apiBase: 'https://api.deepseek.com', model: 'deepseek-v4-flash', contextLengthPreset: 'custom', chatModelMaxTokens: 1 },
			{ id: 'b', name: 'O', apiBase: 'http://localhost:11434/v1', model: 'llama3.2', contextLengthPreset: 'custom', chatModelMaxTokens: 1 },
			{ id: 'c', name: 'X', apiBase: 'https://api.openai.com/v1', model: 'gpt-5.4', contextLengthPreset: 'custom', chatModelMaxTokens: 1 },
		];
		migrateChatProviderIds(s as never);
		expect(s.chatProfiles.map((p) => p.providerId)).toEqual(['deepseek', 'ollama', 'custom']);
	});
});

describe('顶栏与非当前套写入', () => {
	it('resolveHeaderChatModel - 有当前套 - 用这一套的模型', () => {
		const s = base();
		s.chatModel = 'drifted';
		expect(resolveHeaderChatModel(s)).toBe('m1');
	});

	it('resolveHeaderChatModel - 没有当前套 - 用全局模型', () => {
		const s = base();
		s.activeChatProfileId = '';
		expect(resolveHeaderChatModel(s)).toBe('m-current');
	});

	it('profileSelectNeedsSwitch - 已是当前套且模型一致 - 不必再切', () => {
		const s = base();
		switchChatProfile(s as never, 'p1');
		expect(profileSelectNeedsSwitch(s as never, 'p1')).toBe(false);
	});

	it('profileSelectNeedsSwitch - 已是当前套但模型不一致 - 需要再对齐', () => {
		const s = base();
		switchChatProfile(s as never, 'p1');
		s.chatModel = 'drifted';
		expect(profileSelectNeedsSwitch(s as never, 'p1')).toBe(true);
	});

	it('writeStoredProfileModel - 改非当前套 - 不动全局模型', () => {
		const s = base();
		s.chatProfiles.push({
			id: 'p2',
			name: 'B',
			apiBase: 'https://b',
			model: 'm2',
			contextLengthPreset: '128k',
			chatModelMaxTokens: 128_000,
			windowUserSet: true,
		});
		writeStoredProfileModel(s.chatProfiles[1]!, 'claude');
		expect(s.chatProfiles[1]!.model).toBe('claude');
		expect(s.chatProfiles[1]!.windowUserSet).toBe(false);
		expect(s.chatModel).toBe('m-current');
		expect(s.chatProfiles[0]!.model).toBe('m1');
	});

	it('assignStoredProfileProvider - 改第一套 - 第二套的模型地址窗口和密钥序号不变', () => {
		const s = base();
		s.chatProfiles[0]!.keySerial = 1;
		s.chatProfiles.push({
			id: 'p2',
			name: 'B',
			apiBase: 'https://b',
			model: 'keep-me',
			providerId: 'other',
			contextLengthPreset: '128k',
			chatModelMaxTokens: 111,
			keySerial: 2,
		});
		assignStoredProfileProvider(s as never, s.chatProfiles[0]!, 'acme', catalogOf('acme', 'acme-model', 8000));
		expect(s.chatProfiles[1]!.model).toBe('keep-me');
		expect(s.chatProfiles[1]!.apiBase).toBe('https://b');
		expect(s.chatProfiles[1]!.chatModelMaxTokens).toBe(111);
		expect(s.chatProfiles[1]!.keySerial).toBe(2);
		expect(s.chatModel).toBe('m-current');
	});

	it('syncChatWindow - 改当前套窗口 - 另一套的窗口和模型不变', async () => {
		const s = base();
		s.chatProfiles.push({
			id: 'p2',
			name: 'B',
			apiBase: 'https://b',
			model: 'keep-me',
			providerId: 'other',
			contextLengthPreset: '128k',
			chatModelMaxTokens: 111,
		});
		await syncChatWindow(s as never, {
			catalog: catalogOf('acme', 'm-current', 200_000),
			clearOnMiss: true,
		});
		expect(s.chatProfiles[1]!.model).toBe('keep-me');
		expect(s.chatProfiles[1]!.chatModelMaxTokens).toBe(111);
	});

	it('assignStoredProfileProvider - 改非当前套的供应商 - 不覆盖当前模型', () => {
		const s = base();
		s.chatProfiles.push({
			id: 'p2',
			name: 'B',
			apiBase: 'https://b',
			model: 'old',
			providerId: 'other',
			contextLengthPreset: '128k',
			chatModelMaxTokens: 128_000,
		});
		assignStoredProfileProvider(s as never, s.chatProfiles[1]!, 'acme', catalogOf('acme', 'acme-model', 8000));
		expect(s.chatModel).toBe('m-current');
		expect(s.chatProfiles[0]!.model).toBe('m1');
		expect(s.chatProfiles[1]!.providerId).toBe('acme');
		expect(s.chatProfiles[1]!.model).toBe('acme-model');
	});
});

describe('requiresChatApiKey - 展开区条件密钥', () => {
	it('Ollama 本地地址 - 不要求密钥(不渲染密钥框)', () => {
		expect(requiresChatApiKey({ chatApiBase: 'http://localhost:11434/v1' })).toBe(false);
	});

	it('DeepSeek 官方地址 - 要求密钥', () => {
		expect(requiresChatApiKey({ chatApiBase: 'https://api.deepseek.com' })).toBe(true);
	});
});
