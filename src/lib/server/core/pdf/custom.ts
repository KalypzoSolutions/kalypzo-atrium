/**
 * Eigene PDF-Vorlagen aus dem Online-Designer (Tabelle `pdf_custom_template`, Migration 0015). Eine Vorlage ist eine
 * Liste frei platzierter Elemente (Text, Bild, Linie, Kasten) in mm plus Textränder; gerendert wird sie wie die
 * Briefvorlagen (`parts/letter.ts`): Elemente als fixierte Ebene (jede Seite) bzw. absolute Ebene (nur Seite 1).
 */
import { desc, eq } from 'drizzle-orm';
import { t } from '$lib/i18n';
import { formatDate } from '$lib/i18n/intl';
import {
	type CustomTemplateInput,
	customTemplateInputSchema,
	type DesignElement,
	FONT_STACKS,
	type PdfDesign,
	pdfDesignSchema
} from '$lib/pdf-designer/schema';
import { slugify } from '$lib/sdk/slug';
import type { RequestContext } from '$lib/sdk/types';
import { auditFromContext } from '../audit/service';
import { getDb, schema } from '../database/client';
import { errors } from '../errors';
import { requirePermission } from '../permissions/service';
import {
	addressField,
	flowOpen,
	foldMarks,
	letterCss,
	letterTitle,
	PART_META,
	pageLayer
} from './parts/letter';
import {
	escapeHtml,
	type PdfLayoutData,
	type PdfTemplate,
	type PdfTemplateInput,
	TEMPLATE_ALIASES
} from './templates';

export interface CustomTemplateRecord {
	id: string;
	label: string;
	description: string;
	design: PdfDesign;
	updatedAt: string;
}

const mm = (v: number) => `${Math.round(v * 100) / 100}mm`;

/** Platzhalter `{organization}` … mit Werten des Dokuments; unbekannte bleiben stehen. */
export function fillPlaceholders(text: string, d: PdfLayoutData): string {
	const values: Record<string, string> = {
		organization: d.organization.name,
		address: d.organization.address,
		email: d.organization.email,
		phone: d.organization.phone,
		title: d.title,
		date: formatDate(d.createdAt, '', d.locale.startsWith('en') ? 'en' : 'de')
	};
	return text.replace(/\{([a-z]+)\}/g, (all, key: string) => values[key] ?? all);
}

/** HTML eines Elements (absolut zur Seitenecke); alle Nutzerwerte escaped bzw. vom Schema geprüft. */
export function elementHtml(e: DesignElement, d: PdfLayoutData): string {
	const box = `position:absolute;left:${mm(e.x)};top:${mm(e.y)};width:${mm(e.w)};height:${mm(e.h)};`;
	switch (e.type) {
		case 'text':
			return `<div style="${box}overflow:hidden;white-space:pre-wrap;line-height:1.25;font-family:${escapeHtml(FONT_STACKS[e.font])};font-size:${e.sizePt}pt;font-weight:${e.bold ? 700 : 400};font-style:${e.italic ? 'italic' : 'normal'};color:${e.color};text-align:${e.align};">${escapeHtml(fillPlaceholders(e.text, d))}</div>`;
		case 'image':
			return `<img alt="" src="${escapeHtml(e.src)}" style="${box}object-fit:${e.fit};" />`;
		case 'line':
			return e.orientation === 'horizontal'
				? `<div style="position:absolute;left:${mm(e.x)};top:${mm(e.y)};width:${mm(e.w)};height:0;border-top:${mm(e.stroke)} solid ${e.color};"></div>`
				: `<div style="position:absolute;left:${mm(e.x)};top:${mm(e.y)};width:0;height:${mm(e.h)};border-left:${mm(e.stroke)} solid ${e.color};"></div>`;
		case 'rect':
			return `<div style="${box}border:${e.stroke > 0 ? `${mm(e.stroke)} solid ${e.color}` : 'none'};background:${e.fill ?? 'transparent'};border-radius:${mm(e.radius)};"></div>`;
	}
}

const ORIGIN = { left: 0, top: 0 };
const NO_MARGINS = { top: '0mm', right: '0mm', bottom: '0mm', left: '0mm' };

/** `PdfTemplate` aus einer gespeicherten (oder im Editor gezeigten) Vorlage. */
export function buildCustomTemplate(rec: {
	id: string;
	label: string;
	description: string;
	design: PdfDesign;
}): PdfTemplate {
	const { design } = rec;
	const margin = design.margins;
	return {
		id: rec.id,
		label: rec.label,
		description: rec.description || undefined,
		parts: design.withAddress ? [PART_META.falzmarken, PART_META.adressfeld] : [],
		page: { format: 'A4', orientation: design.orientation, margins: NO_MARGINS },
		css: (d) => letterCss(d, margin),
		header: () => '<span></span>',
		footer: () => '<span></span>',
		overlay: (d: PdfLayoutData, input?: PdfTemplateInput) => {
			const only = input?.only;
			const html = (first: boolean) =>
				only
					? ''
					: design.elements
							.filter((e) => e.firstPageOnly === first)
							.map((e) => elementHtml(e, d))
							.join('');
			let firstPage = html(true);
			if (design.withAddress) {
				if (!only || only === 'falzmarken') firstPage += foldMarks();
				if (!only || only === 'adressfeld') firstPage += addressField(input?.recipient ?? []);
			}
			return (
				flowOpen(margin) +
				pageLayer(html(false), ORIGIN, true) +
				pageLayer(firstPage, ORIGIN, false)
			);
		},
		titleBlock: (d) => letterTitle(d, design.withAddress, margin.top)
	};
}

// ---------------------------------------------------------------------------
// Speicher
// ---------------------------------------------------------------------------

/** IDs/Namen für `listTemplates` (synchron): wird bei Start, Liste, Speichern und Löschen aufgefrischt. */
let cache: { id: string; label: string }[] = [];

export function cachedCustomTemplates(): { id: string; label: string }[] {
	return cache;
}

function toRecord(row: typeof schema.pdfCustomTemplate.$inferSelect): CustomTemplateRecord | null {
	const design = pdfDesignSchema.safeParse(row.design);
	if (!design.success) {
		console.error(`[pdf] Eigene Vorlage ${row.id} ist ungültig und wird übersprungen.`);
		return null;
	}
	return {
		id: row.id,
		label: row.label,
		description: row.description,
		design: design.data,
		updatedAt: row.updatedAt.toISOString()
	};
}

export async function listCustomTemplates(): Promise<CustomTemplateRecord[]> {
	const rows = await getDb()
		.select()
		.from(schema.pdfCustomTemplate)
		.orderBy(desc(schema.pdfCustomTemplate.updatedAt));
	const out = rows.map(toRecord).filter((r): r is CustomTemplateRecord => r !== null);
	cache = out.map((r) => ({ id: r.id, label: r.label }));
	return out;
}

/** Lädt den Cache beim Start; ohne Tabelle (z. B. Unit-Tests ohne DB) bleibt er leer. */
export async function refreshCustomTemplateCache(): Promise<void> {
	await listCustomTemplates();
}

export async function getCustomTemplate(id: string): Promise<CustomTemplateRecord | null> {
	const [row] = await getDb()
		.select()
		.from(schema.pdfCustomTemplate)
		.where(eq(schema.pdfCustomTemplate.id, id));
	return row ? toRecord(row) : null;
}

/** Freie ID aus dem Namen (`eigene-vorlage`, `eigene-vorlage-2` …), nie die einer Core-/Modul-Vorlage. */
async function freeId(label: string, taken: (id: string) => boolean): Promise<string> {
	let base = slugify(label, 32);
	if (!/^[a-z]/.test(base)) base = `t-${base}`.replace(/-+$/, '');
	for (let n = 1; n < 1000; n++) {
		const id = n === 1 ? base : `${base}-${n}`;
		if (!taken(id) && !(await getCustomTemplate(id))) return id;
	}
	throw errors.conflict(t('pdf.errors.customIdTaken'));
}

/**
 * Legt eine Vorlage an (`id` = `null`) oder ändert sie. `reservedId` meldet IDs, die Core oder Module schon belegen
 * (die eigene Vorlage würde sonst verdeckt bzw. verdecken).
 */
export async function saveCustomTemplate(
	ctx: RequestContext,
	id: string | null,
	input: unknown,
	reservedId: (id: string) => boolean
): Promise<CustomTemplateRecord> {
	await requirePermission(ctx, 'core.pdf.manage');
	const parsed = customTemplateInputSchema.safeParse(input);
	if (!parsed.success) {
		throw errors.validation(
			parsed.error.issues.map((i) => ({
				path: i.path.map((p) => (typeof p === 'number' ? p : String(p))),
				message: i.message
			})),
			t('pdf.errors.customInvalid')
		);
	}
	const data: CustomTemplateInput = parsed.data;
	const db = getDb();
	let targetId = id;
	if (targetId) {
		if (!(await getCustomTemplate(targetId)))
			throw errors.notFound(t('pdf.errors.templateNotFound'));
		await db
			.update(schema.pdfCustomTemplate)
			.set({ ...data, updatedAt: new Date(), updatedBy: ctx.userId })
			.where(eq(schema.pdfCustomTemplate.id, targetId));
	} else {
		targetId = await freeId(data.label, (x) => reservedId(x) || x in TEMPLATE_ALIASES);
		await db
			.insert(schema.pdfCustomTemplate)
			.values({ id: targetId, ...data, updatedBy: ctx.userId });
	}
	await auditFromContext(ctx, id ? 'core.pdf.template_updated' : 'core.pdf.template_created', {
		target: targetId,
		metadata: { label: data.label, elements: data.design.elements.length }
	});
	await refreshCustomTemplateCache();
	const saved = await getCustomTemplate(targetId);
	if (!saved) throw errors.notFound(t('pdf.errors.templateNotFound'));
	return saved;
}

export async function deleteCustomTemplate(ctx: RequestContext, id: string): Promise<void> {
	await requirePermission(ctx, 'core.pdf.manage');
	const removed = await getDb()
		.delete(schema.pdfCustomTemplate)
		.where(eq(schema.pdfCustomTemplate.id, id))
		.returning({ id: schema.pdfCustomTemplate.id });
	if (!removed.length) throw errors.notFound(t('pdf.errors.templateNotFound'));
	await auditFromContext(ctx, 'core.pdf.template_deleted', { target: id });
	await refreshCustomTemplateCache();
}
