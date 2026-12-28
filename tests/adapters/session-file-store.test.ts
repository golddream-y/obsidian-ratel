/**
 * @file tests/adapters/session-file-store.test.ts
 * @description SessionFileStore 单场文件读写测试
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigDirName,setConfigDir } from '../../src/utils/path-safety';
import { SessionFileStore } from '../../src/adapters/session-file-store';
import { ContextManager } from '../../src/core/context-manager';
import type { Persistence, Session } from '../../src/ports/persistence';

describe('SessionFileStore', () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratel-sess-'));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('upsert/get - 读写单场 - 往返一致', async () => {
		const store = new SessionFileStore(dir);
		const session: Session = {
			id: 'session-1',
			title: 't',
			messages: [{ role: 'user', content: 'hi' }],
			createdAt: 1,
			updatedAt: 2,
		};
		await store.upsert(session);
		const got = await store.get('session-1');
		expect(got?.messages[0]?.content).toBe('hi');
	});

	it('本地出处 - 新实例只恢复有效位置，普通消息仍为空',async({onTestFinished})=>{
		const previous=getConfigDirName();
		setConfigDir('test-config');
		onTestFinished(()=>setConfigDir(previous));
		const info={identity:'sha256:'+'e'.repeat(64),refs:[{path:'a.md',version:'f'.repeat(64),line:0}]};
		const base={id:'atlas',title:'t',createdAt:1,updatedAt:2,messages:[]};
		const store=new SessionFileStore(dir);
		await store.upsert({...base,atlasLocations:info});
		const fresh=new SessionFileStore(dir);
		expect(await fresh.get('atlas')).toMatchObject({messages:[],atlasLocations:info});
		for (const path of ['../a.md','/a.md','test-config/file.md']) {
			await store.upsert({...base,atlasLocations:{...info,refs:[{...info.refs[0]!,path}]}});
			expect((await fresh.get('atlas'))?.atlasLocations).toBeUndefined();
		}
		await store.upsert(base);
		expect((await fresh.get('atlas'))?.atlasLocations).toBeUndefined();
	});

	it('upsert/get - 含 shortTitle - 往返保留短标题', async () => {
		const store = new SessionFileStore(dir);
		await store.upsert({
			id: 'session-2',
			title: '正常标题很长很长',
			shortTitle: '短标题',
			messages: [{ role: 'user', content: 'hi' }],
			createdAt: 1,
			updatedAt: 2,
		});
		const got = await store.get('session-2');
		expect(got?.title).toBe('正常标题很长很长');
		expect(got?.shortTitle).toBe('短标题');
	});

	it('upsert/get - 含压缩标记 - 重新打开后仍使用压缩投影', async () => {
		const store = new SessionFileStore(dir);
		const marker = { afterIndex: 1, summary: '压缩摘要', restoredNotePaths: [], at: 2 };
		const session: Session = {
			id: 'session-compact',
			title: '',
			messages: [
				{ role: 'user', content: '压缩前的问题' },
				{ role: 'assistant', content: '压缩前的回答' },
				{ role: 'user', content: '压缩后的问题' },
			],
			compactMarkers: [marker],
			createdAt: 1,
			updatedAt: 2,
		};
		await store.upsert(session);

		const reopenedStore = new SessionFileStore(dir);
		const persistence = {
			sessions: {
				get: (id: string) => reopenedStore.get(id),
				upsert: (session: Session) => reopenedStore.upsert(session),
			},
		} as Persistence;
		const ctx = new ContextManager(persistence, undefined, 8000);
		await ctx.load(session.id);

		expect(ctx.getCompactMarkers()).toEqual([marker]);
		expect(ctx.getTranscript()).toEqual(session.messages);
		const outbound = ctx.toMessages().map((message) => message.content);
		expect(outbound.join('\n')).toContain(marker.summary);
		expect(outbound).toContain('压缩后的问题');
		expect(outbound).not.toContain('压缩前的问题');
	});

	it('delete - 删除后 get 为 null', async () => {
		const store = new SessionFileStore(dir);
		await store.upsert({
			id: 'session-1',
			title: '',
			messages: [],
			createdAt: 1,
			updatedAt: 1,
		});
		await store.delete('session-1');
		expect(await store.get('session-1')).toBeNull();
	});
});
