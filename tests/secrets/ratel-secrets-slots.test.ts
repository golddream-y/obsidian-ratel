/**
 * @file tests/secrets/ratel-secrets-slots.test.ts
 * @description 对话配置密钥槽位 — 读写回退、删除时清新旧两项、缺 deleteSecret 宿主不报错
 * @module tests/secrets/ratel-secrets-slots
 */

import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import {
	chatProfileSecretId,
	deleteChatProfileSecret,
	legacyChatProfileSecretId,
	readChatProfileSecret,
	setChatProfileSecret,
} from '../../src/secrets/ratel-secrets';

interface FakeStorage {
	getSecret: ReturnType<typeof vi.fn>;
	setSecret: ReturnType<typeof vi.fn>;
	deleteSecret?: ReturnType<typeof vi.fn>;
}

/** 用内存 map 充当钥匙串。 */
function makeApp(values: Record<string, string> = {}, withDelete = true) {
	const map = { ...values };
	const storage: FakeStorage = {
		getSecret: vi.fn((id: string) => map[id] ?? null),
		setSecret: vi.fn((id: string, value: string) => {
			map[id] = value;
		}),
	};
	if (withDelete) {
		storage.deleteSecret = vi.fn((id: string) => {
			delete map[id];
		});
	}
	const app = { secretStorage: storage } as unknown as App;
	return { app, storage };
}

const profile = { id: 'p1', providerId: 'deepseek', keySerial: 2 };

describe('对话配置密钥槽位', () => {
	it('删除配置 - 新槽位与旧命名项都清掉', () => {
		const { app, storage } = makeApp();

		deleteChatProfileSecret(app, profile.id, profile);

		const removed = storage.deleteSecret!.mock.calls.map((call) => call[0]);
		expect(removed).toContain(chatProfileSecretId(profile));
		expect(removed).toContain(legacyChatProfileSecretId(profile.id));
	});

	it('宿主没有 deleteSecret - 删除不抛错 - 不清其它项', () => {
		const { app, storage } = makeApp({}, false);

		expect(() => deleteChatProfileSecret(app, profile.id, profile)).not.toThrow();
		expect(storage.setSecret).not.toHaveBeenCalled();
	});

	it('读取密钥 - 新槽位优先 - 旧槽位兜底', () => {
		const newId = chatProfileSecretId(profile);
		const legacyId = legacyChatProfileSecretId(profile.id);

		const both = makeApp({ [newId]: 'sk-new', [legacyId]: 'sk-legacy' });
		expect(readChatProfileSecret(both.app, profile)).toBe('sk-new');

		const legacyOnly = makeApp({ [legacyId]: 'sk-legacy' });
		expect(readChatProfileSecret(legacyOnly.app, profile)).toBe('sk-legacy');

		const empty = makeApp();
		expect(readChatProfileSecret(empty.app, profile)).toBeNull();
	});

	it('写入密钥 - 只写新槽位 - 不覆盖旧命名项', () => {
		const { app, storage } = makeApp();

		setChatProfileSecret(app, profile, 'sk-test');

		expect(storage.setSecret).toHaveBeenCalledWith(
			chatProfileSecretId(profile),
			'sk-test',
		);
		const written = storage.setSecret.mock.calls.map((call) => call[0]);
		expect(written).not.toContain(legacyChatProfileSecretId(profile.id));
	});

	it('删除后新建另一套 - 槽位名不同 - 读不到被删配置的残留', () => {
		const { app } = makeApp({ [chatProfileSecretId(profile)]: 'sk-old' });

		deleteChatProfileSecret(app, profile.id, profile);
		const next = { id: 'p2', providerId: 'deepseek', keySerial: 3 };

		expect(chatProfileSecretId(next)).not.toBe(chatProfileSecretId(profile));
		expect(readChatProfileSecret(app, next)).toBeNull();
	});
});
