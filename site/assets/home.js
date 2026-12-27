const $ = (s) => document.querySelector(s),
	all = (s) => Array.from(document.querySelectorAll(s));
const notes = [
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
const examples = [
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
let active = 0;
function lastFile() {
	return [2, 1, 3][active];
}
function read(index, manual) {
	const ex = examples[active],
		note = $('#note'),
		d = notes[index];
	const isDraft = index >= notes.length;
	const draft = index === 2 ? examples[0].draft : examples[2].draft;
	if (index > lastFile() || index < 0) return;
	const title = isDraft ? draft.name : d[0];
	$('#filename').textContent = title;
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
			'</p><h4>下一步</h4><p>' +
			d[7] +
			'</p>';
	}
	all('.source').forEach((el, i) => el.setAttribute('aria-pressed', i === index));
	all('.file').forEach((el, i) => {
		el.classList.toggle('chosen', i === index);
		el.setAttribute('aria-pressed', i === index);
	});
	$('.backdraft').hidden = !ex.draft || index === lastFile();
	if (ex.draft) $('.backdraft span').textContent = '回到' + ex.draft.name;
	if ($('.mention')) $('.mention').setAttribute('aria-pressed', index === 2);
	if (manual) {
		note.classList.remove('pulse');
		void note.offsetWidth;
		note.classList.add('pulse');
		if (matchMedia('(max-width:760px)').matches) note.scrollIntoView({ block: 'nearest' });
	}
}
function show(index) {
	active = index;
	const ex = examples[index];
	all('.tab').forEach((el, i) => el.setAttribute('aria-pressed', i === index));
	$('#folder').textContent = $('.folders span').textContent = '产品设计';
	$('.question').innerHTML = ex.ask;
	$('.answers').innerHTML = ex.answer.replace(
		/([^<>[\]]{1,3})\[(\d)\]/g,
		(_, word, i) =>
			'<span class="citing">' +
			word +
			'<button class="ref" aria-label="查看引用 ' +
			i +
			'" data-note="' +
			(i - 1) +
			'">' +
			i +
			'</button></span>',
	);
	const names = notes.map((d) => d[0]);
	if (ex.draft) names.push(examples[0].draft.name);
	if (index === 2) names.push(ex.draft.name);
	$('#files').innerHTML = names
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
	$('.sources').innerHTML = notes
		.map(
			(d, i) =>
				'<button class="source" data-note="' + i + '"><span>' + (i + 1) + '</span>' + d[0] + '</button>',
		)
		.join('');
	read(ex.draft ? lastFile() : 0, false);
}
$('.backdraft').onclick = () => read(lastFile(), true);
all('.tab').forEach((t, i) => (t.onclick = () => show(i)));

$('.workspace').onclick = (e) => {
	const b = e.target.closest('[data-note]');
	if (b) read(Number(b.dataset.note), true);
};
show(0);

const dlg = $('#dialog');
const scenarios = new Map(all('template').map((t) => ['#' + t.id.slice(0, -5), t]));
function route() {
	const panel = scenarios.get(location.hash);
	if (!panel) {
		if (dlg.open) dlg.close();
		return;
	}
	$('#inside').replaceChildren(panel.content.cloneNode(true));
	if (!dlg.open) dlg.showModal();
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
	if (scenarios.has(location.hash)) history.replaceState(null, '', location.pathname + location.search);
});
window.addEventListener('hashchange', route);
route();
