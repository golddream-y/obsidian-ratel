/**
 * @file src/ui/settings/tool-permissions-setting-page.ts
 * @description 工具权限二级页声明式定义 — 权限档位 + 每个内置/MCP 工具允许/询问/拒绝
 * @module ui/settings/tool-permissions-setting-page
 * @depends obsidian, main, i18n, ui/mcp/parse-mcp-tool-name
 */

import {
	Setting,
	type SettingDefinitionItem,
	type SettingDefinitionPage,
} from 'obsidian';
import type RatelVaultPlugin from '../../main';
// 关键路径:声明式定义每次渲染重新调用 tNow,读取当前语言
import { tNow } from '../../i18n';
import { VECTOR_TOOL_NAMES } from '../../core/tool-permissions';
import { parseMcpToolName } from '../mcp/parse-mcp-tool-name';

/**
 * 构建工具权限二级页 — 控件从「记忆与权限」主页原样搬入(S-CHAT-SETUP CS-07)。
 *
 * 设计要点:
 * - 声明式 `items` 子页,返回按钮由设置框架自带,不另造导航层
 * - 页内仍是权限档位下拉 + 每个工具一行 dropdown(含 MCP 工具),字段不减、默认值不改
 * - 嵌套 key(`toolPermissions.<name>`)仍由 SettingTab 的 getControlValue/setControlValue 分发
 *
 * @param plugin - 插件实例(读取运行时 MCP 工具清单)
 * @param isVisible - 入口 visible 谓词(由 SettingTab 按顶栏 Tab 态给出)
 * @returns 完整的 `SettingDefinitionPage` 定义
 */
export function buildToolPermissionsSettingPage(
	plugin: RatelVaultPlugin,
	isVisible: () => boolean,
): SettingDefinitionPage {
	return {
		type: 'page',
		name: tNow('settings.toolPermissions.page.name'),
		desc: tNow('settings.toolPermissions.page.desc'),
		visible: isVisible,
		items: buildToolPermissionItems(plugin),
	};
}

/**
 * 构建工具权限页的 items — 与原「记忆与权限」主页 group 完全相同的控件清单。
 *
 * 关键路径:信任档位 toggle + 内置工具 dropdown + MCP 工具 dropdown,
 * key 用 `toolPermissions.<name>` 嵌套格式,getControlValue/setControlValue 会分发。
 *
 * @param plugin - 插件实例(读取运行时 MCP 工具清单)
 * @returns 页内 items
 */
function buildToolPermissionItems(plugin: RatelVaultPlugin): SettingDefinitionItem[] {
	// 工具名与权限文案键一一对应，保留字面量类型以便编译时检查缺失的翻译。
	const allTools = [
		'search_vault', 'read_note', 'grep', 'glob', 'list_files',
		...VECTOR_TOOL_NAMES,
		'write_note', 'append_note', 'edit_note', 'apply_patch', 'delete_note', 'move_note', 'copy_note',
		'search_memory', 'remember', 'forget_memory',
		'activate_skill', 'deactivate_skill',
		'read_skill_reference', 'run_skill_script',
		'get_datetime', 'get_active_note', 'get_daily_note', 'list_recent_notes', 'get_note_outline',
		'get_links', 'search_by_tag', 'search_by_property', 'get_vault_structure',
		'open_note',
		'open_settings',
		'get_app_config',
		'update_app_config',
		'manage_goal',
		'search_plugins',
		'install_plugin',
		'update_plugin',
		'uninstall_plugin',
		'configure_plugin',
		'get_plugin_status',
		'list_ecosystem_changes',
		'restore_backup',
		'apply_diary_host',
	] as const;

	const items: SettingDefinitionItem[] = [
		{
			name: tNow('settings.toolPermissionLevel.name'),
			desc: tNow('settings.toolPermissionLevel.desc'),
			control: {
				type: 'dropdown',
				key: 'toolPermissionLevel',
				options: {
					safe: tNow('settings.toolPermissionLevel.safe'),
					auto: tNow('settings.toolPermissionLevel.auto'),
					danger: tNow('settings.toolPermissionLevel.danger'),
				},
			},
		},
	];

	for (const name of allTools) {
		items.push({
			name: tNow(`settings.toolPermissions.${name}`),
			desc: name,
			control: {
				type: 'dropdown',
				key: `toolPermissions.${name}`,
				options: {
					allow: tNow('settings.toolPermissions.allow'),
					ask: tNow('settings.toolPermissions.ask'),
					deny: tNow('settings.toolPermissions.deny'),
				},
			},
		});
	}

	const mcpToolNames = (plugin.tools?.definitions() ?? [])
		.map((d) => d.name)
		.filter((name) => name.startsWith('mcp__'))
		.sort();

	if (mcpToolNames.length > 0) {
		items.push({
			name: tNow('settings.toolPermissions.mcpSection'),
			searchable: false,
			render: (setting) => {
				new Setting(setting.settingEl)
					.setName(tNow('settings.toolPermissions.mcpSection'))
					.setHeading();
			},
		});

		const permissionOptions = {
			allow: tNow('settings.toolPermissions.allow'),
			ask: tNow('settings.toolPermissions.ask'),
			deny: tNow('settings.toolPermissions.deny'),
		};

		for (const name of mcpToolNames) {
			const parsed = parseMcpToolName(name);
			const label = parsed
				? `${parsed.serverId} · ${parsed.toolName}`
				: name;
			items.push({
				name: label,
				desc: name,
				control: {
					type: 'dropdown',
					key: `toolPermissions.${name}`,
					options: permissionOptions,
				},
			});
		}
	}

	return items;
}
