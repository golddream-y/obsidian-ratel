/**
 * @file site/store/render.mjs
 * @description 从独立下载、商店清单和内置技能生成目录和永久详情页
 * @module site/store/render
 */

import { repo } from '../views/layout.mjs';

import { downloadableNames, isOfficialDownload } from './downloads.mjs';

const catalog = [
	{
		name: 'knowledge-mining',
		title: '知识挖掘',
		icon: 'search',
		category: '知识分析',
		description: '找出反复出现的主题，沿着不同项目里的相似做法回查原文，生成带出处的 HTML 报告。',
		prompt: '梳理我的知识库。哪些领域持续有积累？有没有跨项目反复使用的方法？',
		note: '需要可用的向量分析工具和索引。使用远端模型时，获准的关键词和原文片段会进入模型上下文。',
	},
	{
		name: 'install-diary-plugins',
		title: '搭建日记环境',
		icon: 'books',
		category: '插件与模板',
		description: '配置日记模板和时间轴，让每天记录的工作时段出现在 Day Planner 里。',
		prompt: '帮我配好日记和月度复盘环境，先说明要安装的插件和要改动的文件。',
		note: '确认前检查日记目录和已有模板。配置可能涉及安装插件、修改设置和移动已有日记。',
		guide: '配好日记场景',
	},
	{
		name: 'diary-month-ledger',
		title: '日记与月度复盘',
		icon: 'cal',
		category: '计划与回顾',
		description: '对照月度目标安排今天的工作，月底从每日记录中整理进展和待办。',
		prompt: '对照本月目标和日记，整理已完成的工作和未完成的原因，先给我看复盘草稿。',
		note: '先告诉 Ratel 日记和月度台账的位置。写入前核对目标、日期和修改范围。',
		guide: '4-安排今天收尾和月末复盘',
	},
	{
		name: 'ratel-config',
		title: 'Ratel 配置助手',
		icon: 'sliders',
		category: '设置与排障',
		description: '检查模型、索引和记忆设置，排查检索或对话异常。',
		prompt: '刚改过的笔记搜不到，帮我检查索引状态和相关设置，先不要修改配置。',
		note: 'API 密钥由你在设置中填写。排查问题时，无需把密钥发给模型。',
		guide: '安装与模型配置',
	},
];
const channels = { official: '官方', recommended: '推荐', builtin: '内置' };
const escape = (value) =>
	String(value)
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
const icon = (name) => `<svg aria-hidden="true"><use href="#icon-${name}"/></svg>`;

function sourceLink(raw, title = '') {
	if (typeof raw !== 'string' || !URL.canParse(raw)) return escape(title);
	const url = new URL(raw);
	if (url.protocol !== 'https:' || url.username || url.password) return escape(title);
	return `<a class="textlink" href="${escape(url.href)}" rel="noopener noreferrer">${escape(title || url.hostname)} ${icon('diag')}</a>`;
}

// 与 src/skills/store/skill-index.ts 的包信息格式保持一致。实际包校验由独立的索引 CI 任务负责。
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const pkgName = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const integrity = /^sha512-[A-Za-z0-9+/=]+$/;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);

function listedSkills(index) {
	if (index?.schemaVersion !== 1 || !Array.isArray(index.skills)) throw Error('商店索引格式不正确');
	const names = new Map();
	const entries = [];
	for (const item of index.skills) {
		const { name, channel, status, description, descriptionI18n } = item;
		if (
			typeof name !== 'string' ||
			!/^[a-z][a-z0-9-]{0,63}$/.test(name) ||
			names.has(name) ||
			!['official', 'recommended'].includes(channel) ||
			!['active', 'deprecated', 'removed'].includes(status) ||
			typeof item.hasScripts !== 'boolean' ||
			typeof description !== 'string' ||
			!description.trim() ||
			!matches(item.version, semver) ||
			!matches(item.minAppVersion, semver) ||
			!matches(item.package, pkgName) ||
			!matches(item.integrity, integrity)
		) {
			throw Error('商店索引条目不完整、重复或不合法');
		}
		names.set(name, channel);
		if (status === 'removed') continue;
		const summary = descriptionI18n?.['zh-CN'] || descriptionI18n?.zh || description;
		entries.push({
			...item,
			download: false,
			category: undefined,
			title: name,
			description: String(summary),
			icon: 'pack',
			path: `skills/${name}/`,
		});
	}
	for (const { peers, channel } of index.skills) {
		if (peers !== undefined && (!Array.isArray(peers) || peers.some((name) => names.get(name) !== channel)))
			throw Error('关联技能不存在或来源不一致');
	}
	return entries;
}

function card(item, base) {
	const extra = item.download ? '下载与安装' : item.channel === 'builtin' ? '/' + item.name : item.author?.name || '查看详情';
	const flags = [
		item.status === 'deprecated' && '已弃用',
		item.channel === 'recommended' && '未审核、未签名',
		item.hasScripts && '含脚本',
	]
		.filter(Boolean)
		.join(' · ');
	return `<a class="store-card" href="${base}${item.path}" data-store-channel="${item.channel}" data-store-package="${escape(item.package || item.name)}">
		<div class="store-label">${icon(item.icon)} ${item.category ? escape(item.category) : channels[item.channel]}${flags ? ` · ${flags}` : ''}</div>
		<h3>${escape(item.title)}</h3>
		<p>${escape(item.description)}</p>
		<div class="store-foot"><span>${escape(extra)}</span>${icon('arr')}</div>
	</a>`;
}

function listing({ base }, entries, builtins) {
	const official = entries.filter(entry => entry.channel === 'official');
	const recommended = entries.filter(entry => entry.channel === 'recommended');
	const categories = ['official', 'builtin', ...(recommended.length ? ['recommended'] : [])];
	const section = (title, subtitle, items) =>
		!items.length
			? ''
			: `<section class="store-group">
		<h2>${title} <small>${subtitle}</small></h2>
		<div class="store-grid">${items.map((item) => card(item, base)).join('')}</div>
	</section>`;
	const description = '把常用的工作方法变成一条随时可用的指令。';
	const filters =
		entries.length || builtins.length
			? `<div class="store-controls" hidden>
		<div class="store-switch" role="group" aria-label="按技能来源筛选">
			<button type="button" data-filter="all" aria-pressed="true">全部</button>
			${categories.map((key) => `<button type="button" data-filter="${key}" aria-pressed="false">${channels[key]}</button>`).join('')}
		</div>
		<label class="store-search">${icon('search')}<input type="search" aria-label="搜索技能" placeholder="搜索名称、用途或作者"></label>
	</div>
	<div class="store-live" role="status"></div>
	<div class="store-none" hidden><p>没有符合条件的技能。</p><button class="textlink" type="button">清除筛选 ${icon('arr')}</button></div>`
			: '';
	return {
		path: 'skills/index.html',
		title: '技能商店',
		description,
		html: `<section class="store-page" aria-label="技能商店">
			<div class="store-heading">
				<div><h1>技能商店</h1><p>${description}</p>
				<a class="textlink" href="${base}user-guide.html#使用和管理-skill">安装和管理技能 ${icon('arr')}</a></div>
				<img src="${base}assets/ratel.webp" width="1536" height="1024" alt="">
			</div>
			${filters}
			${section('官方技能', '由 Ratel 维护，按需下载安装', official)}
			${section('内置技能', '随插件提供，无需安装', builtins)}
			${section('推荐技能', '来自社区，未经审核及签名', recommended)}
			<div class="store-publish">
				<div><h2>分享你的工作方法</h2>
					<p>把常用的步骤写成 Skill，供其他人复用。发布到 npm 后，<a class="textlink" href="${repo}/issues/new?template=skill-submission.yml">在 GitHub 提交收录申请 ${icon('diag')}</a></p>
				</div>
				<a class="btn primary" href="${base}developers/#从编写到上架">如何上架 ${icon('arr')}</a>
			</div>
		</section>`,
	};
}

function install(item) {
	const notice = [
		item.channel === 'recommended' && '推荐技能未审核、未签名。请先核实作者和来源。',
		item.hasScripts && '此技能含脚本。首次运行时请检查脚本内容和授权范围。',
	]
		.filter(Boolean)
		.join('');
	return `<h2>${item.status === 'deprecated' ? '此技能已弃用' : '在 Obsidian 中安装'}</h2>
		${
			item.status === 'deprecated'
				? '<p>建议优先选择仍在维护的替代技能。</p>'
				: `<p>安装前请核对插件兼容性。打开侧栏中的「技能 · 连接器 → 技能商店」，找到 <strong>${item.name}</strong>，核对作者与内容后选择「安装」。</p>`
		}
		${notice ? `<p class="store-warning">${notice}</p>` : ''}
		<p>插件会联网读取商店清单，并从 npm 下载技能包。安装前按清单核对 SHA-512 校验值。</p>`;
}

function download(item, base) {
	return `<h2>${item.package ? '手动安装到当前库' : '下载并安装'}</h2>
		${item.package ? '<p>两种方式任选其一。已从商店安装的技能无需重复下载。</p>' : ''}
		<p><a class="btn primary" download href="${base}skills/downloads/${item.name}.zip">下载技能 ZIP ${icon('arr')}</a></p>
		<p>解压后，将整个 <code>${item.name}</code> 文件夹放入当前库的 <code>.ratel/skills/</code>。如果已有同名目录，请先保留自己的修改。</p>
		<p>在 Ratel 的「我的技能」中点「重新扫描」，确认已启用。回到对话，输入 <code>/${item.name}</code> 选择技能并发送。</p>
		<blockquote>${escape(item.prompt)}</blockquote><p>${escape(item.note)}</p>`;
}

function detail(item, { base }) {
	const builtin = item.channel === 'builtin';
	const meta = builtin || !item.package
		? [
				['使用方式', builtin ? '无需安装' : '下载后安装到当前库'],
				['维护者', 'Ratel'],
				['命令', '/' + item.name],
			]
		: [
				['作者', item.author && sourceLink(item.author.url, item.author.name)],
				['许可', item.license && escape(item.license)],
				['npm 包', escape(item.package)],
				['脚本', item.hasScripts ? '含脚本' : '无脚本'],
				['源代码', item.repo && sourceLink(item.repo)],
				['配套技能', item.peers?.length ? escape(item.peers.join('、')) : ''],
			];
	return {
		path: item.path + 'index.html',
		title: item.title,
		description: item.description,
		html: `<article class="store-detail">
			<a class="textlink store-back" href="${base}skills/">${icon('arr')} 技能商店</a>
			<div class="store-label">${icon(item.icon)} ${channels[item.channel]}技能</div>
			<h1>${escape(item.title)}</h1><p>${escape(item.description)}</p>
			<div class="store-columns">
				<div>${
					builtin
						? `<h2>在 Ratel 对话中使用</h2>
					<p>输入 <code>/${item.name}</code>，从菜单中选择该技能并发送。也可以直接告诉 Ratel 你的需求。</p>
					<blockquote>${item.prompt}</blockquote><p>${item.note}</p>`
						: (item.package ? install(item) : '') + (item.download ? download(item, base) : '')
				}
					<a class="textlink" href="${base}user-guide.html#${builtin ? item.guide : '使用和管理-skill'}">阅读使用指南 ${icon('arr')}</a>
				</div>
				<aside><dl>${meta
					.filter(([, text]) => text)
					.map(([key, value]) => `<div><dt>${key}</dt><dd>${value}</dd></div>`)
					.join('')}</dl>
				${!item.package ? '' : `<details><summary>SHA-512 校验值</summary><code>${escape(item.integrity)}</code></details>`}</aside>
			</div>
		</article>`,
	};
}

/**
 * 生成商店与技能详情，网站本身不接触用户的知识库。
 * @param options - 商店索引 index、站点路径 base
 * @returns 目录与详情页面数组
 * @throws 商店元数据或路由参数不合法时拒绝构建
 */
export function storePages(options) {
	const { index, base } = options;
	if (!/^\/(?:[a-z0-9_-]+\/)*$/i.test(base)) throw Error('商店站点参数无效');
	const published = listedSkills(index);
	// 同名商店条目优先，弃用、下架的条目不得因源码仍在而重新提供下载。
	const indexed = new Set(index.skills.map(item => item.name));
	const builtins = catalog.filter(item => item.name === 'ratel-config').map(item => ({
		...item, channel: 'builtin', path: 'skills/builtin/' + item.name + '/',
	}));
	const entries = catalog.filter(item => downloadableNames.includes(item.name) && !indexed.has(item.name)).map(item => ({
		...item, channel: 'official', path: 'skills/' + item.name + '/', download: true,
	}));
	for (const item of published) {
		const local = isOfficialDownload(item) && catalog.find(candidate => candidate.name === item.name);
		entries.push(local ? { ...item, ...local, download: true } : item);
	}
	return [
		listing(options, entries, builtins),
		...[...entries, ...builtins].map((item) => detail(item, options)),
	];
}
