import { error } from '@sveltejs/kit';
import { t } from '$lib/i18n';
import { customTemplateInputSchema } from '$lib/pdf-designer/schema';
import { isCoreError } from '$lib/server/core/errors';
import { buildCustomTemplate, renderTemplatePreview } from '$lib/server/core/pdf';
import type { RequestHandler } from './$types';

/** Vorschau (PNG der ersten Seite) eines noch nicht gespeicherten Entwurfs aus dem Designer */
export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) throw error(401, t('admin-pdf.errors.unauthenticated'));
	if (!locals.ctx.permissions.has('core.pdf.manage'))
		throw error(403, t('admin-pdf.errors.forbidden'));
	const parsed = customTemplateInputSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(422, t('pdf.errors.customInvalid'));
	try {
		const png = await renderTemplatePreview({
			template: buildCustomTemplate({ id: 'draft', ...parsed.data })
		});
		return new Response(Buffer.from(png), {
			headers: { 'content-type': 'image/png', 'cache-control': 'no-store' }
		});
	} catch (e) {
		if (isCoreError(e)) throw error(e.status, e.message);
		throw e;
	}
};
