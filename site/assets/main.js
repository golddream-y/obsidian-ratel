(() => {
	const root = document.documentElement;
	const language = document.querySelector('.language');
	function syncLink() {
		language.search = location.search;
		// 早期版本只保留中文原文，切回英文时回到更新日志目录。
		const legacy = language.pathname.endsWith('/changelog/') && /^#0\d+$/.test(location.hash);
		language.hash = legacy && language.hreflang === 'en' ? '' : location.hash;
	}
	syncLink();
	window.addEventListener('hashchange', syncLink);
	language.addEventListener('click', () => {
		syncLink();
		try {
			localStorage.setItem('ratel-language', language.hreflang);
		} catch {
			/* 无存储权限时按链接直接导航。 */
		}
	});
	const mode = document.querySelector('.mode');
	function label() {
		const dark = root.classList.contains('dark');
		mode.setAttribute('aria-label', root.lang === 'en' ? (dark ? 'Switch to light mode' : 'Switch to dark mode') : dark ? '切换至浅色' : '切换至深色');
	}
	label();
	mode.onclick = () => {
		const dark = root.classList.toggle('dark');
		label();
		try {
			localStorage.setItem('ratel-theme', dark ? 'dark' : 'light');
		} catch {
			/* 仅本页生效。 */
		}
	};
	const menu = document.querySelector('.menubtn'),
		nav = document.querySelector('#nav');
	function toggleMenu(open) {
		nav.classList.toggle('shown', open);
		menu.setAttribute('aria-expanded', String(open));
	}
	menu.onclick = () => toggleMenu(!nav.classList.contains('shown'));
	document.addEventListener('click', (e) => {
		if (!menu.contains(e.target)) toggleMenu(false);
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && nav.classList.contains('shown')) {
			toggleMenu(false);
			menu.focus();
		}
	});
	for (const link of document.querySelectorAll('a[href^="https://"]')) {
		if (link.origin !== location.origin) {
			link.target = '_blank';
			link.rel = 'noopener noreferrer';
		}
	}
})();
