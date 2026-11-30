import { z } from 'zod';

/**
 * Eigene PDF-Vorlagen aus dem Online-Designer (`/admin/settings/pdf/designer`): Seitenelemente in mm von der oberen
 * linken Seitenecke (A4), gespeichert in `pdf_custom_template`. Rein – Client (Editor) und Server (Validierung, Rendern).
 */

export const DESIGN_FONTS = ['carlito', 'sans', 'serif', 'mono'] as const;
export type DesignFont = (typeof DESIGN_FONTS)[number];

/** Schriftstapel: Carlito ist eingebettet, die übrigen sind im Container installiert (Liberation, Playwright-Abhängigkeit). */
export const FONT_STACKS: Readonly<Record<DesignFont, string>> = {
	carlito: "'Carlito', Calibri, Arial, sans-serif",
	sans: "'Liberation Sans', Arial, Helvetica, sans-serif",
	serif: "'Liberation Serif', 'Times New Roman', Times, serif",
	mono: "'Liberation Mono', 'Courier New', Courier, monospace"
};

/** Platzhalter in Textelementen, z. B. `{organization}` */
export const DESIGN_PLACEHOLDERS = [
	'organization',
	'address',
	'email',
	'phone',
	'title',
	'date'
] as const;
export type DesignPlaceholder = (typeof DESIGN_PLACEHOLDERS)[number];

/** Seitengröße A4 in mm */
export function pageSize(orientation: 'portrait' | 'landscape'): { width: number; height: number } {
	return orientation === 'landscape' ? { width: 297, height: 210 } : { width: 210, height: 297 };
}

/** Bilder nur als Data-URL (das PDF-Dokument lädt nichts nach); SVG bewusst nicht. */
export const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
/** Höchstlänge einer Bild-Data-URL (≈ 3 MB Bild) und aller Bilder einer Vorlage zusammen */
export const IMAGE_MAX_CHARS = 4_000_000;
// unter `client_max_body_size 10m` des mitgelieferten nginx (deploy/nginx/nginx.conf, location /)
export const IMAGES_TOTAL_MAX_CHARS = 8_000_000;
export const ELEMENTS_MAX = 100;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const mm = (min: number, max: number) => z.number().finite().min(min).max(max);

const base = {
	id: z.string().min(1).max(40),
	x: mm(-50, 400),
	y: mm(-50, 400),
	w: mm(0.5, 420),
	h: mm(0.5, 420),
	/** Nur auf Seite 1 statt auf jeder Seite */
	firstPageOnly: z.boolean()
};

export const designElementSchema = z.discriminatedUnion('type', [
	z.object({
		...base,
		type: z.literal('text'),
		text: z.string().max(2000),
		font: z.enum(DESIGN_FONTS),
		sizePt: mm(4, 144),
		bold: z.boolean(),
		italic: z.boolean(),
		color: hex,
		align: z.enum(['left', 'center', 'right'])
	}),
	z.object({
		...base,
		type: z.literal('image'),
		src: z.string().max(IMAGE_MAX_CHARS).regex(IMAGE_DATA_URL),
		fit: z.enum(['contain', 'cover'])
	}),
	z.object({
		...base,
		type: z.literal('line'),
		/** Waagerecht entlang der Oberkante bzw. senkrecht entlang der linken Kante des Rahmens */
		orientation: z.enum(['horizontal', 'vertical']),
		stroke: mm(0.05, 10),
		color: hex
	}),
	z.object({
		...base,
		type: z.literal('rect'),
		/** Rahmenstärke in mm (0 = ohne Rahmen) */
		stroke: mm(0, 10),
		color: hex,
		fill: hex.nullable(),
		radius: mm(0, 50)
	})
]);

export type DesignElement = z.infer<typeof designElementSchema>;
export type DesignElementType = DesignElement['type'];

export const pdfDesignSchema = z
	.object({
		orientation: z.enum(['portrait', 'landscape']),
		/** Textbereich des Dokumentinhalts (Ränder in mm) */
		margins: z.object({
			top: mm(0, 150),
			right: mm(0, 100),
			bottom: mm(0, 150),
			left: mm(0, 100)
		}),
		/** Falzmarken und Adressfeld nach DIN 5008 (nur hochkant) */
		withAddress: z.boolean(),
		elements: z.array(designElementSchema).max(ELEMENTS_MAX)
	})
	.superRefine((d, ctx) => {
		if (d.withAddress && d.orientation === 'landscape') {
			ctx.addIssue({ code: 'custom', path: ['withAddress'], message: 'portrait only' });
		}
		const ids = new Set<string>();
		let images = 0;
		d.elements.forEach((e, i) => {
			if (ids.has(e.id))
				ctx.addIssue({ code: 'custom', path: ['elements', i, 'id'], message: 'duplicate' });
			ids.add(e.id);
			if (e.type === 'image') images += e.src.length;
		});
		if (images > IMAGES_TOTAL_MAX_CHARS) {
			ctx.addIssue({ code: 'custom', path: ['elements'], message: 'images too large' });
		}
	});

export type PdfDesign = z.infer<typeof pdfDesignSchema>;

export const customTemplateInputSchema = z.object({
	label: z.string().trim().min(1).max(80),
	description: z.string().trim().max(300),
	design: pdfDesignSchema
});
export type CustomTemplateInput = z.infer<typeof customTemplateInputSchema>;

/** Startzustand einer neuen Vorlage: Ränder wie die Briefvorlagen, keine Elemente */
export function emptyDesign(): PdfDesign {
	return {
		orientation: 'portrait',
		margins: { top: 45, right: 25, bottom: 25, left: 25 },
		withAddress: false,
		elements: []
	};
}
