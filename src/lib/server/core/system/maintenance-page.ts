import { getLocale, t } from '$lib/i18n';
import type { MaintenanceState } from './maintenance-mode';

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Während einer Aktualisierung lädt die Seite sich selbst neu (ohne Skript, per `<meta http-equiv="refresh">`) */
export const UPDATE_REFRESH_SEC = 20;

// Zwei Zahnräder (Umriss), drehen gegeneinander; Formen wie im Mockup „Wartungsseite“
const GEARS = `<svg class="gears" width="300" height="200" viewBox="0 0 300 200" aria-hidden="true">
<g class="gear-a">
<path d="M110 40 l10 0 4 16 a56 56 0 0 1 14 6 l14 -9 14 14 -9 14 a56 56 0 0 1 6 14 l16 4 0 20 -16 4 a56 56 0 0 1 -6 14 l9 14 -14 14 -14 -9 a56 56 0 0 1 -14 6 l-4 16 -20 0 -4 -16 a56 56 0 0 1 -14 -6 l-14 9 -14 -14 9 -14 a56 56 0 0 1 -6 -14 l-16 -4 0 -20 16 -4 a56 56 0 0 1 6 -14 l-9 -14 14 -14 14 9 a56 56 0 0 1 14 -6 l4 -16 z"/>
<circle cx="110" cy="110" r="20"/>
</g>
<g class="gear-b">
<path d="M220 30 l12 0 3 11 a36 36 0 0 1 9 4 l10 -6 9 9 -6 10 a36 36 0 0 1 4 9 l11 3 0 12 -11 3 a36 36 0 0 1 -4 9 l6 10 -9 9 -10 -6 a36 36 0 0 1 -9 4 l-3 11 -12 0 -3 -11 a36 36 0 0 1 -9 -4 l-10 6 -9 -9 6 -10 a36 36 0 0 1 -4 -9 l-11 -3 0 -12 11 -3 a36 36 0 0 1 4 -9 l-6 -10 9 -9 10 6 a36 36 0 0 1 9 -4 z"/>
<circle cx="226" cy="76" r="12"/>
</g>
</svg>`;

const ARROW = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>`;

const STYLE = `
:root{color-scheme:light dark;--bg:#fafafa;--fg:#18181b;--muted:#52525b;--line:#e4e4e7;--accent:#2563eb;--link:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--line:#27272a;--accent:#60a5fa;--link:#93c5fd}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:flex;flex-direction:column;background:var(--bg);color:var(--fg);
font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:32px;padding:40px 24px 24px;text-align:center}
.gears{width:220px;max-width:60%;height:auto;animation:float 5s ease-in-out infinite}
.gears path,.gears circle{fill:none;stroke-linejoin:round}
.gear-a{transform-origin:110px 110px;animation:cw 9s linear infinite;stroke:var(--accent);stroke-width:6}
.gear-b{transform-origin:226px 76px;animation:ccw 6s linear infinite;stroke:var(--muted);stroke-width:5}
.text{display:flex;flex-direction:column;align-items:center;gap:20px;max-width:1100px}
.kicker{margin:0;font-size:15px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--accent)}
h1{margin:0;font-size:clamp(32px,8vw,96px);line-height:.95;font-weight:800;letter-spacing:-.03em;hyphens:auto;overflow-wrap:break-word}
.lead{margin:0;max-width:620px;font-size:clamp(18px,2.2vw,22px);line-height:1.5;color:var(--muted)}
.status{width:100%;max-width:420px;display:flex;flex-direction:column;gap:12px}
.bar{position:relative;height:6px;border-radius:999px;overflow:hidden;background:var(--line)}
.bar span{position:absolute;inset:0 auto 0 0;width:40%;border-radius:999px;background:var(--accent);animation:shimmer 2.4s ease-in-out infinite}
.note{margin:0;font-size:16px;line-height:1.5;white-space:pre-line}
footer{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:12px 24px;padding:24px;border-top:1px solid var(--line);font-size:15px;color:var(--muted)}
footer a{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 4px;font-weight:600;color:var(--link);text-decoration:none}
footer a:hover{text-decoration:underline}
footer a:focus-visible{outline:2px solid currentColor;outline-offset:4px;border-radius:4px}
@keyframes cw{to{transform:rotate(360deg)}}
@keyframes ccw{to{transform:rotate(-360deg)}}
@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}
@keyframes shimmer{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
@media (prefers-reduced-motion:reduce){.gears,.gear-a,.gear-b,.bar span{animation:none}}
`;

/**
 * Eigenständige Wartungsseite (503, ohne App-Layout, Modul-Bundles, Skripte und externe Dateien): funktioniert auch,
 * während Module nach einem Core-Update neu kompiliert werden. Große Meldung mit animierten Zahnrädern
 * (bei „Bewegung reduzieren“ still), Hell/Dunkel über `prefers-color-scheme`, Anmeldelink in der Fußzeile.
 */
export function maintenanceResponse(
	state: MaintenanceState,
	/** `loginHref`: Ziel des Anmeldelinks in der Fußzeile, `null` = keine Fußzeile (schon angemeldet) */
	opts: { systemName: string; loginHref: string | null }
): Response {
	const update = state.reason === 'update';
	const system = esc(opts.systemName);
	const title = esc(t(update ? 'maintenance.mode.updateTitle' : 'maintenance.mode.title'));
	const lead = esc(
		t(update ? 'maintenance.mode.updateText' : 'maintenance.mode.manualText', {
			system: opts.systemName
		})
	);
	const note = state.message ? `<p class="note">${esc(state.message)}</p>` : '';
	const footer = opts.loginHref
		? `<footer><span>${esc(t('maintenance.mode.staffQuestion'))}</span><a href="${esc(opts.loginHref)}">${esc(
				t('maintenance.mode.staffLogin')
			)}${ARROW}</a></footer>`
		: '';
	const refresh = update ? `<meta http-equiv="refresh" content="${UPDATE_REFRESH_SEC}">\n` : '';
	const html = `<!doctype html>
<html lang="${esc(getLocale())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${refresh}<title>${title} – ${system}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${GEARS}
<div class="text">
<p class="kicker">${system}</p>
<h1>${title}</h1>
<p class="lead">${lead}</p>
</div>
<div class="status" role="status">
<div class="bar" aria-hidden="true"><span></span></div>
${note}
</div>
</main>
${footer}
</body>
</html>`;
	return new Response(html, {
		status: 503,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'retry-after': update ? '30' : '300'
		}
	});
}
