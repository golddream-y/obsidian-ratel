// 在样式生效前恢复选择，禁用站点存储时仍允许切换。
try {
	document.documentElement.classList.toggle('dark', localStorage.getItem('ratel-theme') === 'dark');
} catch {
	/* 隐私窗口可禁止存储。 */
}
