/**
 * @file src/core/tool-permissions.ts
 * @description 工具权限 allow/ask/deny 决策
 * @module core/tool-permissions
 */

import type { ToolCall } from '../ports/llm';
import { tNow } from '../i18n';
import { peekUpdateFilePath } from '../tools/apply-patch-text';
import { parseMcpToolName } from '../ui/mcp/parse-mcp-tool-name';

export type ToolPermission = 'allow' | 'ask' | 'deny';

export type ToolPermissionLevel = 'safe' | 'auto' | 'danger';

// 这些工具只在本轮注册，权限页无法从全局工具注册表枚举。
export const VECTOR_TOOL_NAMES = [
	'vector_overview', 'vector_relations', 'vector_evolution', 'vector_cluster',
	'vector_neighbors', 'read_evidence', 'render_report',
] as const;

export interface ToolPermissionSettings {
	/** 旧 data.json 兼容；有 toolPermissionLevel 时忽略 */
	trustMode?: boolean;
	toolPermissionLevel?: ToolPermissionLevel;
	toolPermissions: Record<string, ToolPermission>;
}

// 破坏性 / 高影响工具 — auto 档仍需逐次确认;update_app_config 一次可改多项应用配置,影响面大于单篇笔记
const DESTRUCTIVE_TOOLS = new Set([
	'delete_note', 'forget_memory', 'update_app_config', 'install_plugin',
	'update_plugin', 'uninstall_plugin', 'configure_plugin', 'restore_backup',
	'apply_diary_host', 'list_host_dir', 'read_host_file', 'import_host_file', 'run_host_command',
]);

/**
 * 破坏性 / 高影响工具 — auto 档仍需逐次确认；update_app_config 一次可改多项应用配置，影响面大于单篇笔记；MCP 一律视为破坏性。
 *
 * @param name - 工具名（含 mcp__…）
 */
export function isDestructiveTool(name: string): boolean {
	if (name.startsWith('mcp__')) return true;
	return DESTRUCTIVE_TOOLS.has(name);
}

function effectiveLevel(settings: ToolPermissionSettings): ToolPermissionLevel {
	if (settings.toolPermissionLevel) return settings.toolPermissionLevel;
	if (settings.trustMode) return 'danger';
	return 'safe';
}

export type ToolConfirmResult = 'allow' | 'session' | 'deny';

/**
 * 本会话工具授权缓存。
 *
 * 设计要点:
 * - 「允许(本次会话不再询问)」按**工具名**放行整场会话（不绑 path）
 * - 旧实现按 tool+path 记授权，多篇笔记会反复弹窗，与按钮文案不符
 * - `/new` 或切换会话时 clear()；不持久化到 settings
 */
export class ToolPermissionSessionGrants {
	private tools = new Set<string>();

	/**
	 * 是否已对本工具会话放行。
	 *
	 * @param toolName - 工具名（含 mcp__…）
	 * @param _path - 保留参数仅为调用方兼容；会话授权不区分路径
	 */
	has(toolName: string, _path?: string): boolean {
		void _path;
		return this.tools.has(toolName);
	}

	/**
	 * 记录本会话对该工具的放行。
	 *
	 * @param toolName - 工具名
	 * @param _path - 保留参数仅为调用方兼容；忽略
	 */
	grant(toolName: string, _path?: string): void {
		void _path;
		this.tools.add(toolName);
	}

	/** 清空本会话授权 — /new 或切换会话时调用 */
	clear(): void {
		this.tools.clear();
	}
}

export function extractToolPath(toolCall: ToolCall): string | undefined {
	if (toolCall.name === 'apply_patch' && typeof toolCall.args.patch === 'string') {
		return peekUpdateFilePath(toolCall.args.patch);
	}
	const p = toolCall.args.path ?? toolCall.args.from;
	return typeof p === 'string' ? p : undefined;
}

const AGENTS_MD_NOTE_TOOLS = new Set([
	'write_note',
	'edit_note',
	'apply_patch',
	'append_note',
	'delete_note',
	'move_note',
	'copy_note',
]);

/**
 * 是否必须对 AGENTS.md 的写/删单独确认。
 *
 * 允许档、危险档、本会话授权、goal grant 均不跳过；仅 deny 仍直接拒绝。
 *
 * @param toolCall - 待执行的工具调用
 * @returns 目标路径最后一段恰好为 AGENTS.md 且为笔记写删工具时为 true
 */
export function mustConfirmAgentsMd(toolCall: ToolCall): boolean {
	if (!AGENTS_MD_NOTE_TOOLS.has(toolCall.name)) return false;
	const path = extractToolPath(toolCall);
	if (!path) return false;
	const segments = path.split(/[/\\]/);
	const last = segments[segments.length - 1];
	return last === 'AGENTS.md';
}

/** 概览的确认先于工具校验，不能让异常时间戳阻断弹窗，也不能把省略的参数当作撤回已有授权。 */
function summarizeOverview({ folder, since, until, words, excerpts }: ToolCall['args']): string {
	const scope = [
		tNow('settings.toolPermissions.vector_overview'),
		typeof folder === 'string' && folder.trim() ? folder.trim() : tNow('toolPerm.allNotes'),
	];
	for (const [bound, value] of [['≥', since], ['<', until]] as const) {
		if (value === undefined) continue;
		const date = typeof value === 'number' ? new Date(value) : undefined;
		if (!date || !Number.isFinite(date.getTime())) return tNow('atlas.invalidArgs');
		scope.push(tNow('toolPerm.modified', { bound, time: date.toISOString() }));
	}
	const data = words === true
		? tNow(excerpts === true ? 'toolPerm.statsWordsExcerpts' : 'toolPerm.statsWords')
		: tNow(excerpts === true ? 'toolPerm.statsExcerpts' : 'toolPerm.statsOnly');
	// 目录名不参与翻译模板替换，避免 $& 等字符改变确认框中的真实范围。
	return `${scope.join(' · ')} — ${tNow('toolPerm.overview', { data })}`;
}

/** 返回通用确认框中显示的操作摘要，不回显工具请求中的正文。 */
export function summarizeToolCall(toolCall: ToolCall): string {
	const path = extractToolPath(toolCall);
	switch (toolCall.name) {
		case 'vector_overview':
			return summarizeOverview(toolCall.args);
		case 'read_evidence':
			return tNow('toolPerm.readEvidence');
		case 'write_note':
			// 关键路径:path 存在时显示具体路径,否则显示通用动作名(用于 Notice / Modal 标题)
			return path ? tNow('toolPerm.writeNote', { path }) : tNow('settings.toolPermissions.write_note');
		case 'append_note':
			return path ? tNow('toolPerm.appendNote', { path }) : tNow('settings.toolPermissions.append_note');
		case 'edit_note':
			return path ? tNow('toolPerm.editNote', { path }) : tNow('settings.toolPermissions.edit_note');
		case 'apply_patch':
			return path ? tNow('toolPerm.applyPatch', { path }) : tNow('settings.toolPermissions.apply_patch');
		case 'delete_note':
			return path ? tNow('toolPerm.deleteNote', { path }) : tNow('settings.toolPermissions.delete_note');
		case 'move_note':
			return path ? tNow('toolPerm.moveNote', { path }) : tNow('settings.toolPermissions.move_note');
		case 'copy_note':
			return path ? tNow('toolPerm.copyNote', { path }) : tNow('settings.toolPermissions.copy_note');
		case 'run_skill_script': {
			// 关键路径:展示 skill/script 粒度,用户知道自己在放行什么
			const skillName = typeof toolCall.args.skillName === 'string' ? toolCall.args.skillName : '';
			const scriptPath = typeof toolCall.args.scriptPath === 'string' ? toolCall.args.scriptPath : '';
			const id = skillName && scriptPath ? `${skillName}/${scriptPath}` : toolCall.name;
			return tNow('toolPerm.runSkillScript', { id });
		}
		case 'install_plugin':
		case 'update_plugin':
		case 'uninstall_plugin':
		case 'configure_plugin': {
			const id = typeof toolCall.args.pluginId === 'string' ? toolCall.args.pluginId : '';
			const keyMap = {
				install_plugin: 'tool.name.install_plugin',
				update_plugin: 'tool.name.update_plugin',
				uninstall_plugin: 'tool.name.uninstall_plugin',
				configure_plugin: 'tool.name.configure_plugin',
			} as const;
			const key = keyMap[toolCall.name];
			return id && key ? tNow(key, { id }) : toolCall.name;
		}
		case 'restore_backup': {
			const id = typeof toolCall.args.changeId === 'string' ? toolCall.args.changeId : '';
			return id ? tNow('tool.name.restore_backup', { id }) : toolCall.name;
		}
		case 'apply_diary_host':
			return tNow('tool.name.apply_diary_host');
		case 'list_host_dir':
		case 'read_host_file':
			return path ? tNow(`tool.name.${toolCall.name}` as 'tool.name.read_host_file', { path }) : toolCall.name;
		case 'import_host_file': {
			const dest = typeof toolCall.args.dest === 'string' ? toolCall.args.dest : '';
			return dest ? tNow('tool.name.import_host_file', { path: dest }) : toolCall.name;
		}
		case 'run_host_command': {
			const command = typeof toolCall.args.command === 'string' ? toolCall.args.command : '';
			return command ? tNow('tool.name.run_host_command', { command }) : toolCall.name;
		}
		case 'manage_goal': {
			const action = typeof toolCall.args.action === 'string' ? toolCall.args.action : '';
			const objective = typeof toolCall.args.objective === 'string' ? toolCall.args.objective : '';
			const truncated =
				objective.length > 40 ? `${objective.slice(0, 40)}…` : objective;
			return tNow('toolPerm.manageGoal', { action, objective: truncated || '—' });
		}
		default: {
			const vectorTool = VECTOR_TOOL_NAMES.find(name => name === toolCall.name);
			if (vectorTool) return tNow(`settings.toolPermissions.${vectorTool}`);
			const parsed = parseMcpToolName(toolCall.name);
			if (parsed) {
				return tNow('tool.name.mcp', {
					server: parsed.serverId,
					tool: parsed.toolName,
				});
			}
			return path ? `${toolCall.name} → ${path}` : toolCall.name;
		}
	}
}

export async function resolveToolPermission(
	toolCall: ToolCall,
	settings: ToolPermissionSettings,
	grants: ToolPermissionSessionGrants,
	confirm: (toolCall: ToolCall) => Promise<ToolConfirmResult>,
	goalGrantCheck?: (toolCall: ToolCall) => boolean,
): Promise<void> {
	const path = extractToolPath(toolCall);
	const perm: ToolPermission = settings.toolPermissions[toolCall.name] ?? 'ask';
	// 关键路径: deny 优先于档位、goal grant 与会话 grant(spec 4.6)
	if (perm === 'deny') {
		throw new Error(tNow('error.tool.rejectedDisabled', { toolName: toolCall.name }));
	}
	// 关键路径: 改 AGENTS.md 不受 allow/danger/会话/goal 短路，须单独确认
	if (mustConfirmAgentsMd(toolCall)) {
		const decision = await confirm(toolCall);
		if (decision === 'deny') {
			throw new Error(tNow('error.tool.rejected'));
		}
		return;
	}
	// 关键路径(S-GOAL): goal grant 在 deny 之后、会话 grant 之前
	if (goalGrantCheck?.(toolCall)) return;
	if (grants.has(toolCall.name, path)) return;

	const level = effectiveLevel(settings);
	if (level === 'danger') return;
	if (level === 'auto' && !isDestructiveTool(toolCall.name)) return;

	if (perm === 'allow') return;

	const decision = await confirm(toolCall);
	if (decision === 'deny') {
		throw new Error(tNow('error.tool.rejected'));
	}
	if (decision === 'session') {
		grants.grant(toolCall.name, path);
	}
}
