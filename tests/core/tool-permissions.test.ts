import { afterEach, describe, it, expect, vi } from 'vitest';
import { setLang } from '../../src/i18n';
import {
	ToolPermissionSessionGrants,
	resolveToolPermission,
	isDestructiveTool,
	mustConfirmAgentsMd,
	summarizeToolCall,
} from '../../src/core/tool-permissions';
import type { ToolCall } from '../../src/ports/llm';

const writeCall: ToolCall = { id: '1', name: 'write_note', args: { path: 'a.md', content: 'x' } };
const deleteCall: ToolCall = { id: '2', name: 'delete_note', args: { path: 'a.md' } };
const mcpCall: ToolCall = { id: '3', name: 'mcp__srv__tool', args: {} };

describe('向量工具确认摘要', () => {
	afterEach(() => setLang('zh'));
	const overview = (args: ToolCall['args']) => summarizeToolCall({ id: '1', name: 'vector_overview', args });

	it('概览 - 指定目录和修改时间 - 显示起止边界与发送给模型的材料', () => {
		const summary = overview({
			folder: '案例/教学', since: 0, until: Date.UTC(2025, 2, 1), words: true, excerpts: true,
		});
		expect(summary).toContain('案例/教学');
		expect(summary).toMatch(/≥ 1970-01-01.*< 2025-03-01/);
		expect(summary).toMatch(/关键词.*原文片段.*本轮聊天.*当前模型/);
	});

	it('概览 - 首次空参和本轮复用 - 说明默认范围、材料限制和复用条件', () => {
		const summary = overview({});
		expect(summary).toContain('全部获准笔记');
		expect(summary).toMatch(/仅.*统计/);
		expect(summary).toContain('沿用');
	});

	it('概览 - 单独授权材料 - 只列出本次申请发送的内容', () => {
		const words = overview({ words: true });
		expect(words).toContain('关键词');
		expect(words).not.toContain('原文');
		const excerpts = overview({ excerpts: true });
		expect(excerpts).toContain('原文片段');
		expect(excerpts).not.toContain('关键词');
	});

	it('概览 - 时间戳越界 - 确认前不抛出日期异常', () => {
		expect(overview({ since: Number.MAX_SAFE_INTEGER })).toContain('参数');
	});

	it('概览 - 目录含替换符号 - 确认框原样显示实际目录', () => {
		expect(overview({ folder: '案例/$&' })).toContain('案例/$&');
	});

	it('读取证据 - 中英文 - 明示原文片段去向且不回显额外参数', () => {
		const read = () => summarizeToolCall({ id: '2', name: 'read_evidence', args: { ids: ['p1'], path: '秘密' } });
		expect(read()).toMatch(/原文片段.*本轮聊天.*当前模型/);
		expect(read()).not.toContain('秘密');
		setLang('en');
		expect(read()).toMatch(/excerpts.*current model/i);
		expect(overview({ words: true })).toMatch(/keywords.*current model/i);
	});
});

describe('mustConfirmAgentsMd', () => {
	it('mustConfirmAgentsMd - apply_patch 的 Update File 指向 AGENTS.md - 要确认', () => {
		expect(mustConfirmAgentsMd({
			id: '1',
			name: 'apply_patch',
			args: { patch: '*** Begin Patch\n*** Update File: Work/AGENTS.md\n@@\n 甲\n+乙\n*** End Patch\n' },
		})).toBe(true);
	});
});

describe('isDestructiveTool', () => {
	it('isDestructiveTool - update/uninstall/configure/restore - true', () => {
		expect(isDestructiveTool('update_plugin')).toBe(true);
		expect(isDestructiveTool('uninstall_plugin')).toBe(true);
		expect(isDestructiveTool('configure_plugin')).toBe(true);
		expect(isDestructiveTool('restore_backup')).toBe(true);
		expect(isDestructiveTool('apply_diary_host')).toBe(true);
		expect(isDestructiveTool('list_host_dir')).toBe(true);
		expect(isDestructiveTool('read_host_file')).toBe(true);
		expect(isDestructiveTool('import_host_file')).toBe(true);
		expect(isDestructiveTool('run_host_command')).toBe(true);
		expect(isDestructiveTool('get_plugin_status')).toBe(false);
		expect(isDestructiveTool('search_plugins')).toBe(false);
	});

	it('isDestructiveTool - delete_note / forget_memory - true', () => {
		expect(isDestructiveTool('delete_note')).toBe(true);
		expect(isDestructiveTool('forget_memory')).toBe(true);
		expect(isDestructiveTool('write_note')).toBe(false);
		expect(isDestructiveTool('mcp__x__y')).toBe(true);
	});
});

describe('resolveToolPermission 档位', () => {
	it('deny - 任意档位 - 仍抛错', async () => {
		const grants = new ToolPermissionSessionGrants();
		await expect(
			resolveToolPermission(
				writeCall,
				{ toolPermissionLevel: 'danger', toolPermissions: { write_note: 'deny' } },
				grants,
				vi.fn(),
			),
		).rejects.toThrow('已被禁用');
	});

	it('auto - write_note ask - 不弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn();
		await resolveToolPermission(
			writeCall,
			{ toolPermissionLevel: 'auto', toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).not.toHaveBeenCalled();
	});

	it('auto - delete_note ask - 仍弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('allow' as const);
		await resolveToolPermission(
			deleteCall,
			{ toolPermissionLevel: 'auto', toolPermissions: { delete_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it('auto - MCP 工具 - 仍弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('allow' as const);
		await resolveToolPermission(
			mcpCall,
			{ toolPermissionLevel: 'auto', toolPermissions: {} },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it('auto - update_app_config - 仍弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('allow' as const);
		const cfgCall: ToolCall = { id: '4', name: 'update_app_config', args: { updates: {} } };
		await resolveToolPermission(
			cfgCall,
			{ toolPermissionLevel: 'auto', toolPermissions: { update_app_config: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it('danger - write ask - 不弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn();
		await resolveToolPermission(
			writeCall,
			{ toolPermissionLevel: 'danger', toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).not.toHaveBeenCalled();
	});

	it('safe - write ask - 弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('allow' as const);
		await resolveToolPermission(
			writeCall,
			{ toolPermissionLevel: 'safe', toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it('兼容 - 仅 trustMode true 无 level - 等同 danger', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn();
		await resolveToolPermission(
			writeCall,
			{ trustMode: true, toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).not.toHaveBeenCalled();
	});
});

describe('resolveToolPermission', () => {
	it('deny - 抛错', async () => {
		const grants = new ToolPermissionSessionGrants();
		await expect(
			resolveToolPermission(
				writeCall,
				{ trustMode: false, toolPermissions: { write_note: 'deny' } },
				grants,
				vi.fn(),
			),
		).rejects.toThrow('已被禁用');
	});

	it('ask - 用户拒绝', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('deny' as const);
		await expect(
			resolveToolPermission(
				writeCall,
				{ trustMode: false, toolPermissions: { write_note: 'ask' } },
				grants,
				confirm,
			),
		).rejects.toThrow('用户拒绝');
	});

	it('ask - 会话放行后不再弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('session' as const);
		await resolveToolPermission(
			writeCall,
			{ trustMode: false, toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		await resolveToolPermission(
			writeCall,
			{ trustMode: false, toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it('ask - 会话放行后换 path 也不再弹窗', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('session' as const);
		await resolveToolPermission(
			writeCall,
			{ trustMode: false, toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		const otherPath: ToolCall = {
			id: '2',
			name: 'write_note',
			args: { path: 'b.md', content: 'y' },
		};
		await resolveToolPermission(
			otherPath,
			{ trustMode: false, toolPermissions: { write_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it('ask - 会话放行只覆盖该工具名', async () => {
		const grants = new ToolPermissionSessionGrants();
		const confirm = vi.fn().mockResolvedValue('session' as const);
		await resolveToolPermission(
			writeCall,
			{ trustMode: false, toolPermissions: { write_note: 'ask', edit_note: 'ask' } },
			grants,
			confirm,
		);
		const editCall: ToolCall = {
			id: '3',
			name: 'edit_note',
			args: { path: 'a.md', old_string: 'x', new_string: 'y' },
		};
		confirm.mockResolvedValueOnce('allow' as const);
		await resolveToolPermission(
			editCall,
			{ trustMode: false, toolPermissions: { write_note: 'ask', edit_note: 'ask' } },
			grants,
			confirm,
		);
		expect(confirm).toHaveBeenCalledTimes(2);
	});

	it('resolveToolPermission - 允许档写 AGENTS.md - 仍确认', async () => {
		let confirmed = false;
		await resolveToolPermission(
			{ id: '1', name: 'write_note', args: { path: 'Work/AGENTS.md' } },
			{ toolPermissionLevel: 'safe', toolPermissions: { write_note: 'allow' } },
			new ToolPermissionSessionGrants(),
			async () => {
				confirmed = true;
				return 'allow';
			},
		);
		expect(confirmed).toBe(true);
	});

	it('resolveToolPermission - 危险档写 AGENTS.md - 仍确认', async () => {
		let confirmed = false;
		await resolveToolPermission(
			{ id: '1', name: 'delete_note', args: { path: 'AGENTS.md' } },
			{ toolPermissionLevel: 'danger', toolPermissions: { delete_note: 'allow' } },
			new ToolPermissionSessionGrants(),
			async () => {
				confirmed = true;
				return 'allow';
			},
		);
		expect(confirmed).toBe(true);
	});

	it('resolveToolPermission - 拒绝档写 AGENTS.md - 不弹确认', async () => {
		let confirmed = false;
		await expect(
			resolveToolPermission(
				{ id: '1', name: 'write_note', args: { path: 'AGENTS.md' } },
				{ toolPermissionLevel: 'safe', toolPermissions: { write_note: 'deny' } },
				new ToolPermissionSessionGrants(),
				async () => {
					confirmed = true;
					return 'allow';
				},
			),
		).rejects.toThrow();
		expect(confirmed).toBe(false);
	});

	it('resolveToolPermission - 允许档写普通笔记 - 不确认', async () => {
		let confirmed = false;
		await resolveToolPermission(
			{ id: '1', name: 'write_note', args: { path: 'Work/note.md' } },
			{ toolPermissionLevel: 'safe', toolPermissions: { write_note: 'allow' } },
			new ToolPermissionSessionGrants(),
			async () => {
				confirmed = true;
				return 'allow';
			},
		);
		expect(confirmed).toBe(false);
	});
});
