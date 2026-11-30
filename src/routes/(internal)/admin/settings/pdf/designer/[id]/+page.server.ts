import { type Actions, error, fail, redirect } from '@sveltejs/kit';
import { t } from '$lib/i18n';
import { emptyDesign } from '$lib/pdf-designer/schema';
import { isCoreError } from '$lib/server/core/errors';
import {
	deleteCustomTemplate,
	getCustomTemplate,
	isReservedTemplateId,
	saveCustomTemplate
} from '$lib/server/core/pdf';
import { requirePerm } from '../../../../_shared/server-utils';
import type { PageServerLoad } from './$types';

/** Pfadteile der Designer-Routen dürfen keine Vorlagen-ID werden */
const ROUTE_WORDS = new Set(['new', 'preview']);

export const load: PageServerLoad = async ({ locals, params }) => {
	requirePerm(locals, 'core.pdf.manage');
	if (params.id === 'new') {
		return { id: null, label: '', description: '', design: emptyDesign() };
	}
	const rec = await getCustomTemplate(params.id);
	if (!rec) throw error(404, t('pdf.errors.templateNotFound'));
	return { id: rec.id, label: rec.label, description: rec.description, design: rec.design };
};

function failOf(e: unknown) {
	if (!isCoreError(e)) throw e;
	return fail(e.status, { error: e.message });
}

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		requirePerm(locals, 'core.pdf.manage');
		let payload: unknown;
		try {
			payload = JSON.parse(String((await request.formData()).get('payload') ?? ''));
		} catch {
			return fail(400, { error: t('pdf.errors.customInvalid') });
		}
		try {
			const saved = await saveCustomTemplate(
				locals.ctx,
				params.id === 'new' ? null : (params.id ?? null),
				payload,
				(id) => ROUTE_WORDS.has(id) || isReservedTemplateId(id)
			);
			return { id: saved.id };
		} catch (e) {
			return failOf(e);
		}
	},
	delete: async ({ locals, params }) => {
		requirePerm(locals, 'core.pdf.manage');
		try {
			await deleteCustomTemplate(locals.ctx, params.id ?? '');
		} catch (e) {
			return failOf(e);
		}
		throw redirect(303, '/admin/settings/pdf');
	}
};
