/** 就地搜索当前页，文本与查询不离开浏览器。 */
(() => {
	const en = document.documentElement.lang === 'en';
	const side = document.querySelector('.book-side');
	const toc = side.querySelector('.toc-body');
	const toggle = side.querySelector('.toc-toggle');
	const search = side.querySelector('input');
	const matches = side.querySelector('.matches');
	const small = matchMedia('(max-width:760px)');
	const headings = [...document.querySelectorAll('.reading h2')];
	const links = [...toc.querySelectorAll('.chapters a')];
	const open = (show) => {
		toggle.setAttribute('aria-expanded', String(show));
		side.classList.toggle('expanded', show);
	};
	toggle.onclick = () => {
		if (search.value) {
			search.value = '';
			filter();
		}
		open(!side.classList.contains('expanded'));
	};
	const normalize = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
	const sections = [];
	const historyPage = !!document.querySelector('.history');
	let section, release;
	for (const el of document.querySelector('.reading').children) {
		if (el.matches('h2,h3')) {
			let title = el.textContent;
			if (historyPage) {
				if (el.matches('h2')) {
					release = el.querySelector('a')?.textContent || title;
					title = release + ' · ' + (el.querySelector('time')?.textContent || '');
				} else title = release + ' · ' + title;
			}
			section = { title, fragment: el.id, text: '' };
			sections.push(section);
		} else if (section) section.text += ' ' + el.textContent;
	}
	function filter() {
		const query = normalize(search.value);
		matches.hidden = !query;
		toc.hidden = !!query;
		matches.replaceChildren();
		if (!query) return;
		open(false);
		const words = query.split(' ');
		for (const { title, fragment, text } of sections) {
			const label = normalize(title);
			const body = normalize(text);
			if (!words.every((w) => label.includes(w) || body.includes(w))) continue;
			const a = document.createElement('a');
			a.href = '#' + fragment;
			a.textContent = title;
			const small = document.createElement('small');
			const hit = words.find((word) => body.includes(word));
			const start = hit ? Math.max(0, body.indexOf(hit) - 12) : 0;
			small.textContent =
				(start ? '…' : '') +
				text
					.trim()
					.replace(/\s+/g, ' ')
					.slice(start, start + 64);
			a.append(small);
			matches.append(a);
		}
		if (!matches.childElementCount)
			matches.textContent = en ? 'No results. Try another term.' : '未找到相关内容，试试其他关键词。';
	}
	search.addEventListener('input', filter);
	search.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' && !e.isComposing) matches.querySelector('a')?.click();
		if (e.key === 'Escape') {
			search.value = '';
			filter();
			open(false);
		}
	});
	side.addEventListener('click', (e) => {
		if (!e.target.closest('a')) return;
		open(false);
		if (search.value) {
			search.value = '';
			filter();
			search.blur();
		}
	});
	let current = -1;
	function follow() {
		const index = Math.max(
			0,
			headings.findLastIndex((h) => h.getBoundingClientRect().top < 130),
		);
		if (index === current) return;
		links[current]?.removeAttribute('aria-current');
		const a = links[index];
		current = index;
		if (!a) return;
		a.setAttribute('aria-current', 'location');
		if (!small.matches && !toc.hidden) {
			const bounds = side.getBoundingClientRect();
			const pos = a.getBoundingClientRect();
			if (pos.bottom > bounds.bottom || pos.top < bounds.top)
				side.scrollTop += pos.top - bounds.top - bounds.height / 2;
		}
	}
	window.addEventListener('scroll', follow, { passive: true });
	follow();

	function copy(button, text) {
		const label = button.querySelector('span');
		const original = label.textContent;
		let timer;
		button.onclick = async () => {
			clearTimeout(timer);
			try {
				await navigator.clipboard.writeText(text);
				label.textContent = en ? 'Copied' : '已复制';
			} catch {
				label.textContent = en ? 'Copy manually' : '请手动复制';
			}
			timer = setTimeout(() => {
				label.textContent = original;
			}, 2200);
		};
	}
	const link = document.querySelector('.guide-url');
	if (link) {
		link.textContent = link.href;
		copy(document.querySelector('[data-copy-guide]'), link.href);
		if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
			document.querySelector('.share small').textContent = '当前链接仅在本机可用。';
		}
	}
	for (const pre of document.querySelectorAll('.reading pre')) {
		const button = document.createElement('button');
		button.className = 'copy-code';
		const name = document.createElement('span');
		name.textContent = en ? 'Copy' : '复制';
		button.append(name);
		copy(button, pre.textContent);
		pre.prepend(button);
	}
})();
