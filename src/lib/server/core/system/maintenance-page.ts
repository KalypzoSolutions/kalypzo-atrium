import { getLocale, t } from '$lib/i18n';
import type { MaintenanceState } from './maintenance-mode';

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Eigenständige Wartungsseite (503, ohne App-Layout und ohne Modul-Bundles): funktioniert auch, während Module
 * nach einem Core-Update neu kompiliert werden. Hell/Dunkel über `prefers-color-scheme`, keine externen Dateien.
 */
export function maintenanceResponse(
	state: MaintenanceState,
	opts: { systemName: string; showLogin: boolean }
): Response {
	const system = esc(opts.systemName);
	const text =
		state.reason === 'update'
			? t('maintenance.mode.updateText', { system: opts.systemName })
			: t('maintenance.mode.manualText', { system: opts.systemName });
	const note = state.message ? `<p class="note">${esc(state.message)}</p>` : '';
	const login = opts.showLogin
		? `<a href="/login">${esc(t('maintenance.mode.staffLogin'))}</a>`
		: '';
	const html = `<!doctype html>
<html lang="${esc(getLocale())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(t('maintenance.mode.title'))} – ${system}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#18181b;--muted:#52525b;--line:#e4e4e7;--link:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--line:#27272a;--link:#93c5fd}}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--fg);
font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:32rem;margin:1.5rem;padding:2rem;border:1px solid var(--line);border-radius:.5rem}
h1{margin:0 0 .75rem;font-size:1.5rem;line-height:1.2}
p{margin:0 0 1rem;color:var(--muted)}
.note{color:var(--fg);white-space:pre-line}
nav{display:flex;flex-wrap:wrap;gap:1rem}
a{color:var(--link)}
</style>
</head>
<body>
<main>
<h1>${esc(t('maintenance.mode.title'))}</h1>
<p>${esc(text)}</p>
${note}
<nav><a href="">${esc(t('maintenance.mode.retry'))}</a>${login}</nav>
</main>
</body>
</html>`;
	return new Response(html, {
		status: 503,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'retry-after': state.reason === 'update' ? '30' : '300'
		}
	});
}
