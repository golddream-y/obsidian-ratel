/** 官网通用布局。模板与图标只从本站源文件读取，动态文本按 HTML 转义。 */
import { readFileSync } from 'node:fs';
const icons = readFileSync(new URL('./icons.svg', import.meta.url), 'utf8');
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value).replace(/[&<>"']/g, (c) => entities[c]);
export const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
export const repo = 'https://github.com/golddream-y/obsidian-ratel';

export function layout(
	{ path, title, description, html, active, lang = 'en', styles = [], scripts = [] },
	{ base },
) {
	const links = [
		['home', '', '首页'],
		['manual', 'user-guide.html', '使用指南'],
		['skills', 'skills/', '技能商店'],
		['developers', 'developers/', '开发者中心'],
		['releases', 'changelog/', '更新日志'],
	];
	const nav = links
		.map(
			([key, to, name]) =>
				`<a href="${base}${to}"${active === key ? ' class="selected" aria-current="page"' : ''}>${name}</a>`,
		)
		.join('');
	const assets = base + 'assets/';
	const route = path.replace(/index\.html$/, '');
	const en = lang === 'en';
	const alternate = base + (en ? 'zh/' : '') + route;
	const canonical = 'https://golddream-y.github.io' + base + (en ? '' : 'zh/') + route;
	const heading = active === 'home' ? title : title + ' · Ratel';
	return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${esc(description)}">
<title>${esc(heading)}</title>
<link rel="canonical" href="${esc(canonical)}">
<link rel="icon" href="${assets}favicon.svg" type="image/svg+xml">
<meta property="og:title" content="${esc(heading)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="https://golddream-y.github.io${assets}ratel.webp">
<link rel="alternate" hreflang="${en ? 'zh-CN' : 'en'}" href="${esc(alternate)}">
<script src="${assets}theme.js"></script>
${['site', ...styles].map((name) => `<link rel="stylesheet" href="${assets}${name}.css">`).join('\n')}
${['main', ...scripts].map((name) => `<script defer src="${assets}${name}.js"></script>`).join('\n')}
</head>
<body id="home">
${icons}
<a class="skip" href="#main">${lang === 'en' ? 'Skip to content' : '跳到正文'}</a>
<header><div class="wrap top">
<a href="${base}" class="brand" aria-label="Ratel 首页">Ratel</a>
<nav id="nav" aria-label="主导航">${nav}</nav>
<div class="tools">
<a class="language" hreflang="${en ? 'zh-CN' : 'en'}" lang="${en ? 'zh-CN' : 'en'}" href="${esc(alternate)}">${en ? '简体中文' : 'English'}</a>
<button class="mode" aria-label="切换至深色" title="切换明暗风格">${icon('moon', 'moon')}${icon('sun', 'sun')}</button>
<span class="divider"></span>
<a href="${repo}" class="gh" aria-label="在 GitHub 查看项目">${icon('github')}<span>GitHub</span>${icon('diag')}</a>
<button class="menubtn" aria-label="切换导航" aria-expanded="false" aria-controls="nav">${icon('menu')}</button>
</div></div></header>
<main id="main" class="wrap">${html}</main>
<footer class="wrap">
<div class="flex"><a href="${base}" class="brand">Ratel</a> Obsidian 桌面端</div>
<div class="flex"><a href="${base}user-guide.html">使用手册</a><a href="${repo}/issues">反馈问题</a><a href="${repo}/blob/main/LICENSE">开源许可</a></div>
</footer>
</body></html>`;
}
