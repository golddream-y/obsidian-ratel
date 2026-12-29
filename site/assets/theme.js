/**
 * @file site/assets/theme.js
 * @description 在样式生效前恢复语言与主题。明确的中文地址与旧英文手册优先。
 * @module site/theme
 */
(() => {
	const other = document.querySelector('link[rel="alternate"]');
	let preferChinese = false;
	try {
		document.documentElement.classList.toggle('dark', localStorage.getItem('ratel-theme') === 'dark');
		preferChinese = localStorage.getItem('ratel-language') === 'zh-CN';
	} catch {
		/* 禁用存储时仍允许通过静态链接切换。 */
	}
	if (other?.hreflang !== 'zh-CN' || location.pathname.endsWith('user-guide.en.html')) return;
	const path = new URL(other.href).pathname;
	const oldRelease = path.endsWith('/changelog/') && /^#0\d+$/.test(location.hash);
	if ((preferChinese || oldRelease) && !path.endsWith('/404.html')) {
		location.replace(other.href + location.search + location.hash);
	}
})();
