import { describe, expect, it } from 'bun:test';
import { maintenanceResponse, UPDATE_REFRESH_SEC } from '$lib/server/core/system/maintenance-page';

const page = async (
	reason: 'manual' | 'update',
	o: { message?: string; loginHref?: string | null; systemName?: string } = {}
) => {
	const res = maintenanceResponse(
		{ active: true, reason, message: o.message ?? '' },
		{
			systemName: o.systemName ?? 'Testsystem',
			loginHref: o.loginHref === undefined ? '/login' : o.loginHref
		}
	);
	return { res, html: await res.text() };
};

describe('Wartungsseite', () => {
	it('von Hand: große Meldung, Hinweis, Login-Link unten, kein Selbst-Neuladen', async () => {
		const { res, html } = await page('manual', { message: 'Bis 18 Uhr' });
		expect(res.status).toBe(503);
		expect(res.headers.get('retry-after')).toBe('300');
		expect(html).toContain('<h1>Wartungsarbeiten</h1>');
		expect(html).toContain('<p class="note">Bis 18 Uhr</p>');
		expect(html).toMatch(/<footer>[\s\S]*href="\/login"[\s\S]*<\/footer>/);
		expect(html).not.toContain('http-equiv="refresh"');
	});

	it('Aktualisierung: eigene Überschrift, lädt sich selbst neu', async () => {
		const { res, html } = await page('update');
		expect(res.headers.get('retry-after')).toBe('30');
		expect(html).toContain('<h1>Gleich wieder da</h1>');
		expect(html).toContain(`<meta http-equiv="refresh" content="${UPDATE_REFRESH_SEC}">`);
		expect(html).not.toContain('class="note"');
	});

	it('ohne Login-Link (bereits angemeldet) keine Fußzeile', async () => {
		const { html } = await page('manual', { loginHref: null });
		expect(html).not.toContain('<footer>');
		expect(html).not.toContain('href="/login"');
	});

	it('escaped Systemname und Hinweis, kein Skript, Animation abschaltbar', async () => {
		const { html } = await page('manual', {
			systemName: '<b>"X"</b>',
			message: '<script>alert(1)</script>'
		});
		expect(html).toContain('&lt;b&gt;&quot;X&quot;&lt;/b&gt;');
		expect(html).not.toContain('<script');
		expect(html).toContain('prefers-reduced-motion:reduce');
	});
});
