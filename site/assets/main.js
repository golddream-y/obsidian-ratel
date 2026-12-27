(() => {
	const root = document.documentElement;
	const mode = document.querySelector('.mode');
	function label() {
		mode.setAttribute('aria-label', root.classList.contains('dark') ? '切换至浅色' : '切换至深色');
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
