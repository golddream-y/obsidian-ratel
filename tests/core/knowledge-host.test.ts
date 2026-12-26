/**
 * @file tests/core/knowledge-host.test.ts
 * @description 宿主仅显式新增笔记，不能覆盖同名文档
 * @module tests/core/knowledge-host
 */
import { expect,it,vi } from 'vitest';
import { ObsidianVault } from '../../src/adapters/obsidian-vault';
import type { App } from 'obsidian';

it('保存发现 - 文件冲突 - 只调用新建并保留原文件',async()=>{
	const vault={create:vi.fn().mockRejectedValue(new Error('exists')),modify:vi.fn()};
	const adapter=new ObsidianVault({vault} as unknown as App);
	await expect(adapter.createDiscovery('test.md','内容')).rejects.toThrow();
	expect(vault.create).toHaveBeenCalledOnce();
	expect(vault.modify).not.toHaveBeenCalled();
});
it('保存发现 - 非法路径 - 写入前拒绝',async()=>{
	const vault={create:vi.fn()};
	const adapter=new ObsidianVault({vault} as unknown as App);
	await expect(adapter.createDiscovery('../outside.md','内容')).rejects.toThrow();
	expect(vault.create).not.toHaveBeenCalled();
});
