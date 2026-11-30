import type { Actions, RequestEvent } from '@sveltejs/kit';
import { anyModulePreparing } from '$lib/server/core/modules/registry';
import {
	canBypassMaintenance,
	invalidateMaintenanceCache
} from '$lib/server/core/system/maintenance-mode';
import { loadCoreFields, loadCoreTab, saveAction } from '../../_shared/settings-actions.server';
import type { PageServerLoad } from './$types';

/** System (Name, Sprache), Organisation (inkl. Bezeichnung für „alle“, `core.org.*`) und rechtliche Links */
const MATCH = /^core\.(system|org|organization|legal)\./;
const RETENTION = /^core\.retention\./;
const MAINTENANCE = /^core\.maintenance\./;
const SAVE = /^core\.(system|org|organization|legal|retention|maintenance)\./;

export const load: PageServerLoad = async ({ locals }) => ({
	...(await loadCoreTab(locals, MATCH)),
	retentionFields: await loadCoreFields(RETENTION),
	maintenanceFields: await loadCoreFields(MAINTENANCE),
	// Schreiben prüft `setSettings` je Schlüssel (`writePermission`); hier nur für die Oberfläche
	canEditMaintenance:
		locals.ctx.permissions.has('core.settings.manage') &&
		canBypassMaintenance(locals.ctx.permissions),
	updating: anyModulePreparing()
});

const save = saveAction(SAVE);

export const actions: Actions = {
	save: async (event: RequestEvent) => {
		const result = await save(event);
		// Wartungsmodus sofort wirksam (sonst erst nach dem Zwischenspeicher)
		invalidateMaintenanceCache();
		return result;
	}
};
