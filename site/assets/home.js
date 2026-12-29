const $ = (s) => document.querySelector(s),
	all = (s) => Array.from(document.querySelectorAll(s));
const english = document.documentElement.lang === 'en';
const notes = english ? [
	['Review minutes', 'May 16', 'Review', 'Launch date change', 'The team reviewed recordings of the first trial. ',
	'Five of eight testers missed the import button. We postponed launch to put import on the home screen. ',
	'Invite the same testers next Friday.', 'Design will revise the empty state. Product will update the instructions.'],
	['Trial issues', 'May 17', 'Follow-up', 'Import progress lost', 'QA reproduced the issue on a weak connection. ',
	'Import restarts from scratch. Hold release until resume works. ',
	'Test retries and duplicate imports.', 'Disconnect during upload and validation using two large files.'],
] : [
	[
		'项目评审纪要',
		'05.16',
		'产品评审',
		'上线时间调整',
		'评审会上，团队回看了第一轮试用录像。',
		'8 位试用者中有 5 位没找到导入入口。决定推迟上线，先把导入放到首页。',
		'下周五邀请同一批用户再试一次。',
		'设计同学补一版空白页，产品同学更新引导文案。',
	],
	[
		'试用问题清单',
		'05.17',
		'跟进记录',
		'导入中断后进度丢失',
		'测试同学复现了弱网下的中断问题。',
		'导入只能从头开始，续传修复前暂不开放。',
		'下次验收覆盖断网后重试和重复导入。',
		'准备两份大文件，分别在导入和校验阶段断网。',
	],
];
const examples = english ? [
	{
		ask: 'What should we check next time, given the import delay?',
		answer: 'Two checks stand out.<br>Watch new users look for the button without hints.[1]<br>Interrupt the network and verify that imports resume.[2]',
		draft: {
			name: 'Import checklist', tag: 'Review',
			sections: [
				['Can people find it?', 'Give first-time users no hints. Watch where they start. Five people missed the button last time.'],
				['Can imports resume?', 'Interrupt a long import and reconnect. Check whether progress survives.'],
			],
		},
	},
	{
		ask: 'Did an import failure delay launch?',
		answer: '<b>May 16 decision</b><br>The minutes say five of eight testers missed the button, prompting the delay.[1]<br><b>May 17 follow-up</b><br>The resume bug was recorded a day later.[2] We can’t tell if it affected the earlier decision.',
	},
	{
		ask: 'Draft a batch import test plan using the <button class="mention" data-note="2" aria-label="Open import checklist">@Import checklist</button>.',
		answer: 'Keep the discovery test[1] and resume test.[2]<br><br>Add a file-by-file check. If A is missing and B appears twice, the count can still be 100.',
		draft: {
			name: 'Batch import plan', tag: 'Draft',
			sections: [
				['Discovery', 'Ask a new user to import a batch. Record the time and any friction.'],
				['Recovery', 'Disconnect after some files finish. Reconnect and verify that the rest resume.'],
				['Check every file', 'Compare the result with the original list. Each file should appear exactly once.'],
			],
		},
	},
] : [
	{
		ask: '上次导入功能延期，哪些经验值得留给下次？',
		answer: '从两份记录里，我整理出两项检查。<br>一是让新用户自己找入口，避免熟悉产品的人替他们判断。[1]<br>二是模拟网络中断，确认恢复后能接着导入。[2]',
		draft: {
			name: '导入验收清单',
			tag: '复盘整理',
			sections: [
				[
					'入口能否被发现',
					'如果功能面向首次使用的人，先不给提示，观察他们从哪里开始找。上次有 5 位试用者没找到入口。',
				],
				['中断后能否继续', '导入耗时较长时，断网后再恢复。核对进度是否保留，避免用户从头再来。'],
			],
		},
	},
	{
		ask: '上次推迟上线，是因为导入失败吗？',
		answer: '<b>5 月 16 日的决定</b><br>评审纪要写明，8 位试用者中有 5 位没找到入口，团队因此推迟上线。[1]<br><b>5 月 17 日的补充</b><br>次日记录了续传故障。[2] 仅凭这条记录，无法判断它是否影响了前一天的决定。',
	},
	{
		ask: '这次要支持批量导入。参考 <button class="mention" data-note="2" aria-label="查看上次的导入验收清单">@导入验收清单</button> 写一版验收方案。',
		answer: '上次的入口测试[1]和断网续传测试[2]都保留。<br><br>这次我建议加一项。假设选了 100 个文件，漏了 A，B 却导入两次，总数仍是 100。验收时得对着原清单逐个查。',
		draft: {
			name: '批量导入验收方案',
			tag: '方案草稿',
			sections: [
				['沿用 · 入口测试', '请首次使用的同事独立完成批量导入，记录找到入口的用时和卡住的位置。'],
				['调整 · 中断恢复', '先让一部分文件导入成功，再断网。重连后检查剩下的文件能否继续导入。'],
				[
					'新增 · 核对每个文件',
					'将导入结果与原始清单逐项比对。清单里的每个文件都要出现一次，不能有遗漏或重复。',
				],
			],
		},
	},
];
// 让三个场景占用同一格，按内容最高的一页预留高度。切换时只改变可见性。
const tour = $('#review');
const tabs = all('.tab');
const slides = $('.slides');
const scenes = examples.map((ex, index) => {
	const panel = $('.workspace').cloneNode(true);
	const find = (selector) => panel.querySelector(selector);
	const items = (selector) => panel.querySelectorAll(selector);
	const names = notes.map((d) => d[0]);
	if (ex.draft) names.push(examples[0].draft.name);
	if (index === 2) names.push(ex.draft.name);
	const last = names.length - 1;
	panel.id = 'scene-' + index;
	panel.inert = true;
	tabs[index].setAttribute('aria-controls', panel.id);
	function read(file, manual = false) {
		if (file > last || file < 0) return;
		const note = find('.note');
		const d = notes[file];
		const isDraft = file >= notes.length;
		const draft = file === 2 ? examples[0].draft : examples[2].draft;
		const title = isDraft ? draft.name : d[0];
		if (!panel.inert) $('#filename').textContent = title;
		if (isDraft) {
			note.innerHTML =
				'<h3>' +
				title +
				'</h3><div class="meta"><span>Markdown</span><em># ' +
				draft.tag +
				'</em></div>' +
				draft.sections
					.map(
						([heading, body], i) =>
							'<h4>' + heading + '</h4><p>' + (i === 2 ? '<mark>' + body + '</mark>' : body) + '</p>',
					)
					.join('');
		} else {
			note.innerHTML =
				'<h3>' +
				title +
				'</h3><div class="meta"><span>' +
				d[1] +
				'</span><em># ' +
				d[2] +
				'</em></div><h4>' +
				d[3] +
				'</h4><p>' +
				d[4] +
				'<mark>' +
				d[5] +
				'</mark>' +
				d[6] +
				(english ? '</p><h4>Next steps</h4><p>' : '</p><h4>下一步</h4><p>') +
				d[7] +
				'</p>';
		}
		items('.source').forEach((el, i) => el.setAttribute('aria-pressed', i === file));
		items('.file').forEach((el, i) => {
			el.classList.toggle('chosen', i === file);
			el.setAttribute('aria-pressed', i === file);
		});
		find('.backdraft').hidden = !ex.draft || file === last;
		if (ex.draft) find('.backdraft span').textContent = (english ? 'Back to ' : '回到') + ex.draft.name;
		if (find('.mention')) find('.mention').setAttribute('aria-pressed', file === 2);
		if (manual) {
			note.classList.remove('pulse');
			void note.offsetWidth;
			note.classList.add('pulse');
			if (matchMedia('(max-width:760px)').matches) note.scrollIntoView({ block: 'nearest' });
		}
	}
	find('.question').innerHTML = ex.ask;
	find('.answers').innerHTML = ex.answer.replace(
		/([^<>[\]]{1,3})\[(\d)\]/g,
		(_, word, i) =>
			'<span class="citing">' +
			word +
			'<button class="ref" aria-label="' + (english ? 'View citation ' : '查看引用 ') +
			i +
			'" data-note="' +
			(i - 1) +
			'">' +
			i +
			'</button></span>',
	);
	find('.files').innerHTML = names
		.map(
			(name, i) =>
				'<button class="file" data-note="' +
				i +
				'">' +
				(i >= 2
					? '<svg aria-hidden="true"><use href="#icon-write"/></svg>'
					: '<svg aria-hidden="true"><use href="#icon-doc"/></svg>') +
				' ' +
				name +
				'</button>',
		)
		.join('');
	find('.sources').innerHTML = notes
		.map(
			(d, i) =>
				'<button class="source" data-note="' + i + '"><span>' + (i + 1) + '</span>' + d[0] + '</button>',
		)
		.join('');
	find('.backdraft').onclick = () => read(last, true);
	panel.onclick = (event) => {
		const button = event.target.closest('[data-note]');
		if (button) read(Number(button.dataset.note), true);
	};
	const reset = () => read(ex.draft ? last : 0);
	reset();
	return { panel, reset };
});
slides.replaceChildren(...scenes.map(({ panel }) => panel));

const dlg = $('#dialog');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const rotation = $('.rotation');
const interval = 8000;
let active = 0;
let paused = motion.matches;
let visible = false;
let timer;

function schedule() {
	window.clearTimeout(timer);
	const playing = visible && !paused && !document.hidden && !dlg.open;
	slides.setAttribute('aria-live', playing ? 'off' : 'polite');
	rotation.title = english ? (paused ? 'Play slideshow' : 'Pause slideshow') : paused ? '开始自动切换' : '暂停自动切换';
	rotation.setAttribute('aria-label', rotation.title);
	rotation.querySelector('use').setAttribute('href', paused ? '#icon-play' : '#icon-pause');
	if (playing) timer = window.setTimeout(() => show((active + 1) % scenes.length), interval);
}

function show(index) {
	active = index;
	scenes.forEach(({ panel }, i) => {
		panel.inert = i !== active;
		tabs[i].setAttribute('aria-pressed', String(i === active));
	});
	scenes[active].reset();
	schedule();
}

function pause() {
	paused = true;
	schedule();
}

rotation.onclick = () => {
	paused = !paused;
	schedule();
};
tabs.forEach((tab, index) => {
	tab.onclick = () => {
		paused = true;
		show(index);
	};
});
// 用户查看引用或用键盘进入演示时，停在当前内容，直到主动恢复。
slides.addEventListener('click', pause);
slides.addEventListener('focusin', pause);
tour.addEventListener('focusin', (event) => {
	if (event.target.matches('.tab:focus-visible')) pause();
});
motion.addEventListener('change', () => {
	if (motion.matches) pause();
});
document.addEventListener('visibilitychange', schedule);
new IntersectionObserver(([entry]) => {
	visible = entry.intersectionRatio >= 0.2;
	schedule();
}, { threshold: 0.2 }).observe(tour);
show(0);

const scenarios = new Map(all('template').map((t) => ['#' + t.id.slice(0, -5), t]));
function route() {
	const panel = scenarios.get(location.hash);
	if (!panel) {
		if (dlg.open) dlg.close();
		return;
	}
	$('#inside').replaceChildren(panel.content.cloneNode(true));
	if (!dlg.open) dlg.showModal();
	schedule();
	dlg.scrollTop = 0;
}
$('.close').onclick = () => dlg.close();
dlg.onclick = (e) => {
	if (e.target === dlg) {
		const r = dlg.getBoundingClientRect();
		if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
	}
};
dlg.addEventListener('close', () => {
	schedule();
	if (scenarios.has(location.hash)) history.replaceState(null, '', location.pathname + location.search);
});
window.addEventListener('hashchange', route);
route();
