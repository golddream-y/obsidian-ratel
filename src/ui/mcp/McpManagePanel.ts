/**
 * @file src/ui/mcp/McpManagePanel.ts
 * @description MCP 服务管理视图（扩展面板内嵌）
 * @module ui/mcp/McpManagePanel
 * @depends obsidian, ../../i18n, ../../core/mcp-config, ../../secrets/ratel-secrets, ../../ports/mcp
 */

import { App, ButtonComponent, Menu, setIcon, Notice, Setting, TextAreaComponent } from 'obsidian';
import type RatelVaultPlugin from '../../main';
import { tNow } from '../../i18n';
import type { McpServerConfig, McpServerStatus } from '../../ports/mcp';
import { mcpToolPrefix } from '../../ports/mcp';
import { parseMcpServersJson, validateMcpServerConfig } from '../../core/mcp-config';
import { mcpSecretId, hasMcpSecret } from '../../secrets/ratel-secrets';
import { devLogger } from '../../logging/dev-logger';

/** Modal 视图：默认列表；添加 / 编辑 / 粘贴 JSON 为次级流程 */
type McpManageView = 'list' | 'add-http' | 'add-stdio' | 'import-json';

/**
 * MCP 服务器安装 / 管理面板。
 *
 * 设计要点:
 * - 打开默认进「已装列表」（可空），不直接进添加表单
 * - 添加 / 编辑 / 粘贴 JSON 均为次级动作；编辑时锁定 server id
 * - 启停用开关；「重连」只作用于已启用的服务；变更后 saveSettings 会 await mcpHost.sync 再刷新列表
 */
export class McpManagePanel {
	private view: McpManageView = 'list';
	private draft: Partial<McpServerConfig> = {};
	private jsonDraft = '';
	/** 非 null 表示正在编辑已有 Server（id 不可改） */
	private editingId: string | null = null;
	private preferredServer?: string;
	private filter: 'all' | 'online' | 'issues' = 'all';
	private query = '';
	private choosing = false;
	private readonly reconnecting = new Set<string>();

	constructor(
		private app: App,
		private plugin: RatelVaultPlugin,
		private contentEl: HTMLElement,
		private readonly onStatusChange: () => void,
	) {}

	/** 切换扩展页时保留未提交的表单草稿。 */
	mount(container: HTMLElement, preferredServer?: string): void {
		this.preferredServer = preferredServer;
		this.contentEl = container;
		this.renderBody();
	}

	private renderBody(): void {
		this.contentEl.empty();
		if (this.view === 'list') {
			this.renderListView();
			this.onStatusChange();
			return;
		}
		if (this.view === 'import-json') {
			this.renderImportJsonForm();
			return;
		}
		this.renderAddForm(this.view === 'add-http' ? 'http' : 'stdio');
	}

	private serverStatus(cfg: McpServerConfig): McpServerStatus | 'disabled' {
		return cfg.enabled ? this.plugin.mcpHost?.getStatus(cfg.id) ?? 'offline' : 'disabled';
	}

	private renderListView(): void {
		// 来自技能详情时优先显示相关服务，保持配置顺序不变。
		const servers = [...this.plugin.settings.mcpServers].sort((a, b) =>
			Number(b.id === this.preferredServer) - Number(a.id === this.preferredServer),
		);
		const failed = (cfg: McpServerConfig) => ['error', 'offline'].includes(this.serverStatus(cfg));
		const online = servers.filter(cfg => this.serverStatus(cfg) === 'online').length;
		const issues = servers.filter(failed).length;
		const head = this.contentEl.createDiv({ cls: 'ratel-ext-head' });
		const title = head.createDiv();
		title.createEl('h2', { text: tNow('skillStore.ext.servers') });
		title.createEl('p', { text: servers.length ? tNow('modal.mcpManage.summary', { online, issues }) : tNow('modal.mcpManage.empty') });
		if (!servers.length) {
			this.renderChoices(true);
			return;
		}
		const add = new ButtonComponent(head).setClass('ratel-mcp-add').setCta();
		setIcon(add.buttonEl, 'plus');
		add.buttonEl.createSpan({text: tNow('modal.mcpManage.addSection')});
		add.buttonEl.setAttribute('aria-expanded', String(this.choosing));
		add.onClick(() => {
			this.choosing = !this.choosing;
			this.renderBody();
		});
		if (this.choosing) this.renderChoices(false);

		const controls = this.contentEl.createDiv({ cls: 'ratel-mcp-controls' });
		const search = controls.createDiv({ cls: 'ratel-mcp-search' });
		setIcon(search.createSpan({attr: {'aria-hidden':'true'}}), 'search');
		const label = tNow('modal.mcpManage.search');
		const input = search.createEl('input', {attr:{type:'search', placeholder:label, 'aria-label':label}});
		input.value = this.query;
		const list = this.contentEl.createDiv({ cls: 'ratel-mcp-results' });
		const render = () => {
			list.empty();
			const query = this.query.trim().toLowerCase();
			const matches = servers.filter(cfg => {
				if (this.filter === 'online' && this.serverStatus(cfg) !== 'online') return false;
				if (this.filter === 'issues' && !failed(cfg)) return false;
				return [cfg.id, cfg.label, cfg.transport].some(value => value.toLowerCase().includes(query));
			});
			for (const server of matches) this.renderServerRow(server, list);
			if (!matches.length) list.createEl('p', {cls:'ratel-mcp-none', text:tNow('modal.mcpManage.none')});
		};
		input.oninput = () => { this.query = input.value; render(); };
		const filters = [
			['all', tNow('skillStore.ext.all')],
			['online', tNow('modal.mcpManage.status.online')],
			['issues', tNow('modal.mcpManage.issues', { count: issues })],
		] as const;
		const buttons = filters.map(([key, text]) => {
			const btn = controls.createEl('button', { text, attr: {type:'button', 'aria-pressed':String(this.filter === key)} });
			btn.onclick = () => {
				this.filter = key;
				for (const button of buttons) button.setAttribute('aria-pressed', String(button === btn));
				render();
			};
			return btn;
		});
		render();
	}

	private renderChoices(empty: boolean): void {
		const box = this.contentEl.createDiv({cls: empty ? 'ratel-mcp-empty' : 'ratel-mcp-choose'});
		if (empty) {
			setIcon(box.createDiv({cls:'ratel-mcp-hero',attr:{'aria-hidden':'true'}}), 'plug-zap');
			box.createEl('h3', {text: tNow('modal.mcpManage.emptyHint')});
			box.createEl('p', {text: tNow('modal.mcpManage.addSectionHint')});
		}
		const grid = box.createDiv({cls:'ratel-mcp-grid'});
		for (const [view, icon, name, hint] of [
			['add-http','globe','addHttp','httpHint'],
			['add-stdio','terminal','addStdio','stdioHint'],
			['import-json','braces','importJson','jsonHint'],
		] as const) {
			const btn = grid.createEl('button', { cls: 'ratel-mcp-choice', attr: {type:'button'} });
			setIcon(btn.createSpan({attr:{'aria-hidden':'true'}}), icon);
			btn.createEl('strong', {text: tNow(`modal.mcpManage.${name}`)});
			btn.createEl('small', {text: tNow(`modal.mcpManage.${hint}`)});
			btn.onclick = () => {
				this.choosing = false;
				this.view = view;
				this.jsonDraft = '';
				this.draft = view === 'add-http' ? { transport:'http', enabled:true } : { transport:'stdio', enabled:true, args:[] };
				this.renderBody();
			};
		}
	}

	private renderServerRow(cfg: McpServerConfig, parent: HTMLElement): void {
		const status = this.serverStatus(cfg);
		const tools = this.listToolNames(cfg.id);
		const transport = cfg.transport === 'http' ? 'HTTP' : 'stdio';
		const connected = status === 'online';
		const failed = status === 'offline' || status === 'error';
		const label = status === 'disabled' ? tNow('modal.mcpManage.disabled') : statusLabelOf(status);
		const group = parent.createDiv({cls:'ratel-mcp-service'});
		// 只展示可确定的分类，避免将服务地址或命令参数带入列表。
		const error = failed ? this.plugin.mcpHost?.getLastError?.(cfg.id) ?? '' : '';
		const hint = connected ? tNow('modal.mcpManage.toolsCount', { count: tools.length })
			: /timed? ?out|ETIMEDOUT|超时/i.test(error) ? tNow('modal.mcpManage.timedOut')
			: /ECONNREFUSED|connection refused/i.test(error) ? tNow('modal.mcpManage.refused') : '';
		const description = hint ? transport + ' · ' + hint : transport;
		const row = new Setting(group).setDesc(description);
		row.settingEl.addClass('ratel-mcp-row');
		const badge = row.nameEl.createSpan({cls:'ratel-mcp-icon',attr:{'aria-hidden':'true'}});
		setIcon(badge, cfg.transport === 'http' ? 'globe' : 'terminal');
		row.nameEl.createSpan({text: cfg.label || cfg.id, attr: {title: cfg.id}});
		row.nameEl.createSpan({text:label, cls:'ratel-mcp-state ratel-mcp-is-'+status});
		const details = group.createDiv({cls:'ratel-mcp-details'});
		details.hidden = true;
		for (const tool of tools) details.createEl('code', {text:tool});
		const secretId = mcpSecretId(cfg.id);
		details.createDiv({ text: `${cfg.id} · ${tNow('modal.mcpManage.secretHint')} ${secretId}${hasMcpSecret(this.app, cfg.id) ? '' : ' (—)'}` });

		const reconnect = async () => {
			if (!cfg.enabled || this.serverStatus(cfg) === 'connecting' || this.reconnecting.has(cfg.id)) return;
			this.reconnecting.add(cfg.id);
			new Notice(tNow('modal.mcpManage.refreshing'));
			try {
				await this.plugin.mcpHost.reconnect({ ...cfg });
				await this.plugin.saveSettings();
				this.notifyConnectResult(cfg.id);
			} catch (err) {
				devLogger.error('mcp', `刷新 ${cfg.id} 失败`, err);
				new Notice(tNow('modal.mcpManage.refreshFail'));
			} finally {
				this.reconnecting.delete(cfg.id);
				if (this.view === 'list') this.renderBody();
				else this.onStatusChange();
			}
		};
		if (failed) row.addButton(b => b.setButtonText(tNow('modal.mcpManage.refresh')).setDisabled(this.reconnecting.has(cfg.id)).onClick(async () => {
			b.setDisabled(true);
			await reconnect();
		}));
		if (connected) row.addButton(b => {
			b.setButtonText(tNow('modal.mcpManage.toolsList') + ' ' + tools.length);
			b.buttonEl.setAttribute('aria-expanded', 'false');
			b.onClick(() => {
				details.hidden = !details.hidden;
				b.buttonEl.setAttribute('aria-expanded', String(!details.hidden));
			});
		});
		row.addToggle(tog => {
			tog.toggleEl.setAttribute('aria-label', cfg.label || cfg.id);
			tog.setValue(cfg.enabled).onChange(async v => {
				cfg.enabled = v;
				await this.plugin.saveSettings();
				if (v) this.notifyConnectResult(cfg.id);
				if (this.view === 'list') this.renderBody();
				else this.onStatusChange();
			});
		});
		row.addButton(b => {
			setIcon(b.buttonEl,'ellipsis');
			b.buttonEl.addClass('ratel-mcp-more');
			b.buttonEl.setAttribute('aria-label', tNow('modal.mcpManage.more', {name:cfg.label || cfg.id}));
			b.onClick(event => {
				const menu = new Menu();
				menu.addItem(item => item.setTitle(tNow('modal.mcpManage.edit')).setIcon('pencil').onClick(() => this.beginEdit(cfg)));
				if (connected) menu.addItem(item => item.setTitle(tNow('modal.mcpManage.refresh')).setIcon('refresh-cw').onClick(reconnect));
				if (!connected) menu.addItem(item => item.setTitle(tNow('modal.mcpManage.secretHint')).setIcon('key-round').onClick(() => { details.hidden = !details.hidden; }));
				menu.addSeparator();
				menu.addItem(item => item.setTitle(tNow('modal.mcpManage.delete')).setIcon('trash-2').onClick(async () => {
					this.plugin.settings.mcpServers = this.plugin.settings.mcpServers.filter(s => s.id !== cfg.id);
					this.plugin.settings.mcpApprovedSpawns = this.plugin.settings.mcpApprovedSpawns.filter(id => id !== cfg.id);
					await this.plugin.saveSettings();
					this.renderBody();
				}));
				menu.showAtMouseEvent(event);
			});
		});
	}

	/**
	 * 从 ToolRegistry 取出该 Server 已发现的工具短名。
	 *
	 * @param serverId - Server id
	 * @returns 去掉 `mcp__<id>__` 前缀后的工具名
	 */
	private listToolNames(serverId: string): string[] {
		const prefix = mcpToolPrefix(serverId);
		const defs = this.plugin.tools?.definitions() ?? [];
		return defs
			.filter((d) => d.name.startsWith(prefix))
			.map((d) => d.name.slice(prefix.length))
			.filter(Boolean);
	}

	/**
	 * 进入编辑表单：预填当前配置，锁定 id。
	 *
	 * @param cfg - 已装 Server
	 */
	private beginEdit(cfg: McpServerConfig): void {
		this.editingId = cfg.id;
		this.draft = {
			id: cfg.id,
			label: cfg.label,
			enabled: cfg.enabled,
			transport: cfg.transport,
			url: cfg.url,
			command: cfg.command,
			args: [...(cfg.args ?? [])],
			envKeys: cfg.envKeys ? [...cfg.envKeys] : undefined,
			timeoutMs: cfg.timeoutMs,
		};
		this.view = cfg.transport === 'http' ? 'add-http' : 'add-stdio';
		this.renderBody();
	}

	/** 退出添加/编辑表单，回到列表态 */
	private clearFormState(): void {
		this.view = 'list';
		this.draft = {};
		this.editingId = null;
	}

	private renderAddForm(kind: 'http' | 'stdio'): void {
		const editing = this.editingId !== null;
		this.contentEl.createEl('h3', {
			text: editing
				? tNow('modal.mcpManage.editHeading')
				: kind === 'http'
					? tNow('modal.mcpManage.addHttp')
					: tNow('modal.mcpManage.addStdio'),
		});
		if (editing) {
			this.contentEl.createEl('p', {
				cls: 'setting-item-description',
				text: tNow('modal.mcpManage.editIdLocked'),
			});
		}

		const draft = this.draft;
		new Setting(this.contentEl)
			.setName(tNow('modal.mcpManage.id'))
			.addText((t) => {
				t.setPlaceholder('Tavily');
				if (draft.id) t.setValue(draft.id);
				if (editing) {
					t.setDisabled(true);
				} else {
					t.onChange((v) => {
						draft.id = v.trim();
					});
				}
			});
		new Setting(this.contentEl)
			.setName(tNow('modal.mcpManage.label'))
			.addText((t) => {
				t.setPlaceholder('Tavily');
				if (draft.label) t.setValue(draft.label);
				t.onChange((v) => {
					draft.label = v.trim();
				});
			});

		if (kind === 'http') {
			new Setting(this.contentEl)
				.setName(tNow('modal.mcpManage.url'))
				.addText((t) => {
					t.setPlaceholder('HTTPS://…');
					if (draft.url) t.setValue(draft.url);
					t.onChange((v) => {
						draft.url = v.trim();
					});
				});
		} else {
			this.contentEl.createEl('p', {
				cls: 'setting-item-description',
				text: tNow('modal.mcpManage.stdioSplitHint'),
			});
			new Setting(this.contentEl)
				.setName(tNow('modal.mcpManage.command'))
				.addText((t) => {
					t.setPlaceholder('Npx');
					if (draft.command) t.setValue(draft.command);
					t.onChange((v) => {
						draft.command = v.trim();
					});
				});
			new Setting(this.contentEl)
				.setName(tNow('modal.mcpManage.args'))
				.addText((t) => {
					t.setPlaceholder('-y package');
					const argsText = (draft.args ?? []).join(' ');
					if (argsText) t.setValue(argsText);
					t.onChange((v) => {
						draft.args = v.trim() ? v.trim().split(/\s+/) : [];
					});
				});
		}

		new Setting(this.contentEl)
			.addButton((b) =>
				b.setButtonText(tNow('modal.mcpManage.backToList')).onClick(() => {
					this.clearFormState();
					this.renderBody();
				}),
			)
			.addButton((b) =>
				b
					.setButtonText(tNow('modal.mcpManage.save'))
					.setCta()
					.onClick(async () => {
						await this.saveDraft(kind);
					}),
			);
	}

	private renderImportJsonForm(): void {
		this.contentEl.createEl('h3', { text: tNow('modal.mcpManage.importJson') });
		this.contentEl.createEl('p', {
			cls: 'setting-item-description',
			text: tNow('modal.mcpManage.importJsonHint'),
		});

		const area = new TextAreaComponent(this.contentEl);
		area.setPlaceholder(
			'{\n  "mcpServers": {\n    "example": { "command": "npx", "args": ["-y", "pkg"] }\n  }\n}',
		);
		area.setValue(this.jsonDraft);
		area.inputEl.rows = 12;
		// 商店禁 inputEl.style.*;宽度/等宽字体走 styles.css
		area.inputEl.addClass('ratel-mcp-json-import-textarea');
		area.onChange((v) => {
			this.jsonDraft = v;
		});

		new Setting(this.contentEl)
			.addButton((b) =>
				b.setButtonText(tNow('modal.mcpManage.backToList')).onClick(() => {
					this.view = 'list';
					this.jsonDraft = '';
					this.renderBody();
				}),
			)
			.addButton((b) =>
				b
					.setButtonText(tNow('modal.mcpManage.import'))
					.setCta()
					.onClick(async () => {
						await this.importJson();
					}),
			);
	}

	private async saveDraft(kind: 'http' | 'stdio'): Promise<void> {
		const editingId = this.editingId;
		let command = this.draft.command;
		let args = [...(this.draft.args ?? [])];
		// 修复:用户常把整行 shell 塞进 command；自动拆成 command + args
		if (kind === 'stdio' && command?.includes(' ') && args.length === 0) {
			const parts = command.trim().split(/\s+/).filter(Boolean);
			command = parts[0];
			args = parts.slice(1);
		}

		const cfg: McpServerConfig = {
			id: editingId ?? this.draft.id ?? '',
			label: this.draft.label || editingId || this.draft.id || '',
			enabled: this.draft.enabled ?? true,
			transport: kind,
			url: kind === 'http' ? this.draft.url : undefined,
			command: kind === 'stdio' ? command : undefined,
			args: kind === 'stdio' ? args : undefined,
			envKeys: this.draft.envKeys,
			timeoutMs: this.draft.timeoutMs,
		};
		const err = validateMcpServerConfig(cfg);
		if (err) {
			new Notice(tNow(`modal.mcpManage.error.${err}`));
			return;
		}

		if (editingId) {
			const idx = this.plugin.settings.mcpServers.findIndex((s) => s.id === editingId);
			if (idx < 0) {
				new Notice(tNow('modal.mcpManage.error.not_found'));
				return;
			}
			const next = [...this.plugin.settings.mcpServers];
			next[idx] = cfg;
			this.plugin.settings.mcpServers = next;
		} else {
			if (this.plugin.settings.mcpServers.some((s) => s.id === cfg.id)) {
				new Notice(tNow('modal.mcpManage.error.duplicate_id'));
				return;
			}
			this.plugin.settings.mcpServers = [...this.plugin.settings.mcpServers, cfg];
		}

		await this.plugin.saveSettings();
		if (cfg.enabled) this.notifyConnectResult(cfg.id);
		this.clearFormState();
		this.renderBody();
	}

	/**
	 * 连接结果 Notice — 成功报工具数，失败带 lastError。
	 *
	 * @param serverId - Server id
	 */
	private notifyConnectResult(serverId: string): void {
		const st = this.plugin.mcpHost?.getStatus(serverId) ?? 'offline';
		if (st === 'online') {
			const tools = this.listToolNames(serverId);
			new Notice(
				tNow('modal.mcpManage.refreshOk').replace('{count}', String(tools.length)),
			);
			return;
		}
		const detail = this.plugin.mcpHost?.getLastError(serverId);
		new Notice(
			detail
				? `${tNow('modal.mcpManage.refreshFail')}: ${detail}`
				: tNow('modal.mcpManage.refreshFail'),
		);
	}

	private async importJson(): Promise<void> {
		const parsed = parseMcpServersJson(this.jsonDraft);
		if (!parsed.ok) {
			new Notice(tNow(`modal.mcpManage.error.${parsed.error}`));
			return;
		}

		const existing = new Set(this.plugin.settings.mcpServers.map((s) => s.id));
		const toAdd: McpServerConfig[] = [];
		let dup = 0;
		for (const cfg of parsed.result.servers) {
			if (existing.has(cfg.id)) {
				dup++;
				continue;
			}
			existing.add(cfg.id);
			toAdd.push(cfg);
		}

		if (toAdd.length === 0) {
			new Notice(
				dup > 0
					? tNow('modal.mcpManage.error.all_duplicate')
					: tNow('modal.mcpManage.error.no_servers'),
			);
			return;
		}

		this.plugin.settings.mcpServers = [...this.plugin.settings.mcpServers, ...toAdd];
		await this.plugin.saveSettings();

		const skipN = parsed.result.skipped.length;
		let msg = tNow('modal.mcpManage.importOk').replace('{count}', String(toAdd.length));
		if (dup > 0) {
			msg +=
				' ' + tNow('modal.mcpManage.importDupSkipped').replace('{count}', String(dup));
		}
		if (skipN > 0) {
			msg +=
				' ' +
				tNow('modal.mcpManage.importSkipped').replace('{count}', String(skipN));
		}
		if (parsed.result.envKeysNoted.length > 0) {
			msg +=
				' ' +
				tNow('modal.mcpManage.importEnvHint').replace(
					'{keys}',
					parsed.result.envKeysNoted.join(', '),
				);
		}
		new Notice(msg);

		this.view = 'list';
		this.jsonDraft = '';
		this.renderBody();
	}
}

function statusLabelOf(status: McpServerStatus): string {
	switch (status) {
		case 'online':
			return tNow('modal.mcpManage.status.online');
		case 'connecting':
			return tNow('modal.mcpManage.status.connecting');
		case 'error':
			return tNow('modal.mcpManage.status.error');
		default:
			return tNow('modal.mcpManage.status.offline');
	}
}
