/** Public homepage. Never append vault or account information. */
export const RATEL_WEBSITE = 'https://golddream-y.github.io/obsidian-ratel/';

export function openRatelWebsite(): void {
	window.open(RATEL_WEBSITE, '_blank', 'noopener,noreferrer');
}
