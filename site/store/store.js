/**
 * @file site/store/store.js
 * @description 增强静态商店的本地搜索与来源筛选，不联网或保存查询
 * @module site/store/store
 */
const store = document.querySelector('.store-page');
const controls = store?.querySelector('.store-controls');

if (controls) {
	const en = document.documentElement.lang === 'en';
	const search = controls.querySelector('input');
	const channels = controls.querySelectorAll('[data-filter]');
	const empty = store.querySelector('.store-empty');
	const none = store.querySelector('.store-none');
	const live = store.querySelector('.store-live');
	const groups = store.querySelectorAll('.store-group');
	const normalize = (value) => value.normalize('NFKC').toLowerCase();
	const skills = Array.from(store.querySelectorAll('[data-store-channel]'), (card) => ({
		card,
		text: normalize(card.textContent + ' ' + card.dataset.storePackage),
	}));
	let channel = 'all';

	function update() {
		const words = normalize(search.value).trim().split(/\s+/);
		let count = 0;
		for (const { card, text } of skills) {
			card.hidden =
				(channel !== 'all' && channel !== card.dataset.storeChannel) ||
				!words.every((word) => text.includes(word));
			if (!card.hidden) count++;
		}
		for (const group of groups) group.hidden = !group.querySelector('.store-card:not([hidden])');
		for (const button of channels)
			button.setAttribute('aria-pressed', String(button.dataset.filter === channel));
		if (empty) empty.hidden = channel !== 'all' || Boolean(words[0]);
		const blank = !words[0] && channel !== 'all';
		none.hidden = count !== 0;
		none.querySelector('p').textContent = en ? (blank ? 'No skills in this category.' : 'No matching skills.') : blank ? '该分类暂无上架技能。' : '没有符合条件的技能。';
		live.textContent = count ? en ? `${count} matching skill${count === 1 ? '' : 's'}` : `找到 ${count} 项技能` : none.querySelector('p').textContent;
	}

	for (const button of channels) {
		button.addEventListener('click', () => {
			channel = button.dataset.filter;
			update();
		});
	}
	search.addEventListener('input', update);
	none.querySelector('button').addEventListener('click', () => {
		search.value = '';
		channel = 'all';
		update();
		search.focus();
	});
	controls.hidden = false;
	update();
}
