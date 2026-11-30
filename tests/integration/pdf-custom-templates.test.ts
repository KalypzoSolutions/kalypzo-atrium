/**
 * Eigene PDF-Vorlagen aus dem Online-Designer: Speichern (Schema, freie ID, Recht `core.pdf.manage`), Auflösen über
 * `resolveTemplate`/`listTemplates`, Rendern (Elemente escaped, Platzhalter, nur Seite 1) und Löschen.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { emptyDesign, type PdfDesign } from '$lib/pdf-designer/schema';
import type { RequestContext } from '$lib/sdk/types';
import { registerCoreApi } from '$lib/server/core/api/endpoints';
import { contextForUser } from '$lib/server/core/auth/context';
import { bootstrapAdmin } from '$lib/server/core/auth/users';
import { getDb, schema } from '$lib/server/core/database/client';
import { syncModules } from '$lib/server/core/modules/service';
import {
	buildDocumentHtml,
	deleteCustomTemplate,
	generate,
	isReservedTemplateId,
	listTemplates,
	resolveTemplate,
	saveCustomTemplate,
	setPdfRendererForTests
} from '$lib/server/core/pdf';
import { fillPlaceholders } from '$lib/server/core/pdf/custom';
import type { PdfLayoutData } from '$lib/server/core/pdf/templates';
import { useTestDatabase } from '../helpers/db';

const PW = 'correct-horse-battery';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
let admin: RequestContext;
let close: () => Promise<void>;
let rendered = '';

const layout: PdfLayoutData = {
	title: 'Brief <1>',
	organization: { name: 'Verein <A&B>', address: 'Weg 1', email: 'a@b.c', phone: '123' },
	logoDataUrl: null,
	headerText: '',
	footerText: '',
	accentColor: '#2563eb',
	createdAt: new Date('2026-03-07T10:00:00Z'),
	locale: 'de-DE'
};

function design(): PdfDesign {
	return {
		...emptyDesign(),
		withAddress: true,
		elements: [
			{
				id: 'a',
				type: 'text',
				x: 20,
				y: 10,
				w: 100,
				h: 10,
				firstPageOnly: false,
				text: '<b>{organization}</b> {date}',
				font: 'serif',
				sizePt: 18,
				bold: true,
				italic: false,
				color: '#112233',
				align: 'center'
			},
			{
				id: 'b',
				type: 'image',
				x: 150,
				y: 10,
				w: 40,
				h: 20,
				firstPageOnly: true,
				src: PNG,
				fit: 'contain'
			},
			{
				id: 'c',
				type: 'line',
				x: 20,
				y: 30,
				w: 170,
				h: 1,
				firstPageOnly: false,
				orientation: 'horizontal',
				stroke: 0.3,
				color: '#333333'
			},
			{
				id: 'd',
				type: 'rect',
				x: 20,
				y: 250,
				w: 50,
				h: 20,
				firstPageOnly: false,
				stroke: 0,
				color: '#333333',
				fill: '#eeeeee',
				radius: 2
			}
		]
	};
}

beforeAll(async () => {
	({ close } = await useTestDatabase());
	registerCoreApi();
	await syncModules();
	await bootstrapAdmin('admin@example.test', PW);
	const [u] = await getDb()
		.select()
		.from(schema.user)
		.where(eq(schema.user.email, 'admin@example.test'));
	admin = (await contextForUser(u!.id))!.ctx;
	setPdfRendererForTests(async (html) => {
		rendered = html;
		return new TextEncoder().encode('%PDF-1.4 test');
	});
});
afterAll(async () => {
	setPdfRendererForTests(undefined);
	await close();
});

describe('Eigene PDF-Vorlagen', () => {
	it('Platzhalter werden ersetzt, unbekannte bleiben stehen', () => {
		expect(fillPlaceholders('{organization} · {title} · {date} · {x}', layout)).toBe(
			'Verein <A&B> · Brief <1> · 07.03.2026 · {x}'
		);
	});

	it('legt an mit freier ID aus dem Namen, nie mit belegter Core-ID', async () => {
		const reserved = (id: string) => id === 'new' || isReservedTemplateId(id);
		expect(isReservedTemplateId('brief')).toBe(true);
		expect(isReservedTemplateId('stamm-brief')).toBe(true);
		const a = await saveCustomTemplate(
			admin,
			null,
			{ label: 'Brief', description: '', design: design() },
			reserved
		);
		expect(a.id).toBe('brief-2');
		const b = await saveCustomTemplate(
			admin,
			null,
			{ label: 'Übersicht März', description: 'x', design: emptyDesign() },
			reserved
		);
		expect(b.id).toBe('uebersicht-maerz');
		expect(listTemplates().map((t) => t.id)).toContain('uebersicht-maerz');
	});

	it('lehnt ungültige Entwürfe ab (Bild-URL, Quer mit Adressfeld, Name)', async () => {
		const bad = [
			{ label: 'x', description: '', design: { ...design(), orientation: 'landscape' } },
			{ label: '', description: '', design: emptyDesign() },
			{
				label: 'x',
				description: '',
				design: {
					...emptyDesign(),
					elements: [{ ...design().elements[1]!, src: 'https://example.com/a.png' }]
				}
			}
		];
		for (const input of bad) {
			await expect(saveCustomTemplate(admin, null, input, () => false)).rejects.toMatchObject({
				status: 422
			});
		}
	});

	it('ohne Recht core.pdf.manage: 403', async () => {
		const ctx = { ...admin, permissions: new Set<string>() };
		await expect(
			saveCustomTemplate(
				ctx,
				null,
				{ label: 'x', description: '', design: emptyDesign() },
				() => false
			)
		).rejects.toMatchObject({ status: 403 });
	});

	it('rendert Elemente escaped, Bild nur auf Seite 1, mit Adressfeld', async () => {
		const r = await resolveTemplate('brief-2');
		expect(r?.custom).toBe(true);
		const html = buildDocumentHtml(r!.template, layout, [], { recipient: ['Max <M>'] });
		expect(html).toContain('&lt;b&gt;Verein &lt;A&amp;B&gt;&lt;/b&gt; 07.03.2026');
		expect(html).not.toContain('<b>Verein');
		expect(html).toContain('font-size:18pt;font-weight:700');
		expect(html).toContain('&#39;Liberation Serif&#39;');
		expect(html).toContain('border-top:0.3mm solid #333333');
		expect(html).toContain('background:#eeeeee');
		expect(html).toContain('data-part="adressfeld"');
		expect(html).toContain('Max &lt;M&gt;');
		// Bild in der Ebene „nur Seite 1“ (absolut), Text in der fixierten Ebene
		const fixed = html.slice(
			html.indexOf('data-repeat="true"'),
			html.indexOf('data-repeat="false"')
		);
		expect(fixed).toContain('Verein');
		expect(fixed).not.toContain(PNG);
		expect(html.slice(html.indexOf('data-repeat="false"'))).toContain(PNG);
	});

	it('core.pdf.generate nutzt die eigene Vorlage', async () => {
		const pdf = await generate(admin, {
			template: 'brief-2',
			title: 'Test',
			content: [{ type: 'paragraph', text: 'Hallo' }]
		});
		expect(pdf.contentType).toBe('application/pdf');
		expect(rendered).toContain('Hallo');
		expect(rendered).toContain('data-part="falzmarken"');
	});

	it('ändern und löschen (danach unbekannt)', async () => {
		const upd = await saveCustomTemplate(
			admin,
			'brief-2',
			{ label: 'Brief neu', description: '', design: emptyDesign() },
			() => false
		);
		expect(upd.label).toBe('Brief neu');
		expect(upd.design.elements).toEqual([]);
		await deleteCustomTemplate(admin, 'brief-2');
		expect(await resolveTemplate('brief-2')).toBeUndefined();
		expect(listTemplates().map((t) => t.id)).not.toContain('brief-2');
		await expect(deleteCustomTemplate(admin, 'brief-2')).rejects.toMatchObject({ status: 404 });
	});
});
