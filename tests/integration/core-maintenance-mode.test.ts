/**
 * Wartungsmodus (`core/system/maintenance-mode.ts`): von Hand über `core.maintenance.enabled` oder automatisch,
 * solange nach einem Core-Update Module neu kompiliert werden. Nur Konten mit `core.maintenance.access` melden sich
 * an und nutzen die API; der Health-Check bleibt offen (Supervisor/Docker).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '$lib/sdk/types';
import { registerCoreApi } from '$lib/server/core/api/endpoints';
import { createApiKey } from '$lib/server/core/api/keys';
import { handleApiRequest } from '$lib/server/core/api/router';
import { getAuth } from '$lib/server/core/auth';
import { contextForUser } from '$lib/server/core/auth/context';
import { bootstrapAdmin, createUser } from '$lib/server/core/auth/users';
import { getDb, schema } from '$lib/server/core/database/client';
import {
	markModuleBroken,
	PREPARING_REASON,
	resetBrokenModulesForTests
} from '$lib/server/core/modules/registry';
import { syncModules } from '$lib/server/core/modules/service';
import { createRole } from '$lib/server/core/permissions/roles';
import { resetAllForTests } from '$lib/server/core/rate-limit';
import { setSettings } from '$lib/server/core/settings/service';
import {
	invalidateMaintenanceCache,
	maintenanceState
} from '$lib/server/core/system/maintenance-mode';
import { useTestDatabase } from '../helpers/db';

const ORIGIN = 'http://localhost:5173';
const PW = 'correct-horse-battery';
let close: () => Promise<void>;
let admin: RequestContext;
let settingsManager: RequestContext;
const keys: Record<string, string> = {};

async function api(key: string | null, path: string) {
	resetAllForTests();
	const url = new URL(`${ORIGIN}/api/v1${path}`);
	const headers = new Headers(key ? { authorization: `Bearer ${key}` } : {});
	const res = await handleApiRequest({
		request: new Request(url, { headers }),
		url,
		ip: '127.0.0.1'
	});
	return { status: res.status, body: await res.json(), retryAfter: res.headers.get('retry-after') };
}

async function signIn(email: string) {
	resetAllForTests();
	return getAuth().api.signInEmail({ body: { email, password: PW } });
}

async function setMaintenance(on: boolean) {
	await setSettings(admin, { 'core.maintenance.enabled': on });
	invalidateMaintenanceCache();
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
	const role = await createRole(admin, {
		name: 'Einstellungen',
		permissions: ['core.api.manage', 'core.users.view', 'core.settings.manage']
	});
	const id = await createUser(admin, {
		name: 'Sina Settings',
		email: 'settings@example.test',
		password: PW,
		roleIds: [role]
	});
	settingsManager = (await contextForUser(id))!.ctx;
	keys.admin = (await createApiKey(admin, { name: 'a', scopes: ['core.users.view'] })).key;
	keys.adminMaint = (
		await createApiKey(admin, { name: 'm', scopes: ['core.users.view', 'core.maintenance.access'] })
	).key;
	keys.user = (await createApiKey(settingsManager, { name: 'u', scopes: ['core.users.view'] })).key;
});

afterEach(async () => {
	resetBrokenModulesForTests();
	await setMaintenance(false);
});

afterAll(async () => {
	await close();
});

describe('Wartungsmodus', () => {
	it('Standard aus: Anmelden und API wie gewohnt', async () => {
		expect((await maintenanceState()).active).toBe(false);
		expect((await api(keys.user!, '/users')).status).toBe(200);
		expect((await signIn('settings@example.test')).token).toBeTruthy();
	});

	it('Administrator-Rolle hat das neue Recht automatisch', () => {
		expect(admin.permissions.has('core.maintenance.access')).toBe(true);
		expect(settingsManager.permissions.has('core.maintenance.access')).toBe(false);
	});

	it('von Hand an: Anmelden nur mit Recht, Fehlercode MAINTENANCE', async () => {
		await setMaintenance(true);
		expect(await maintenanceState()).toMatchObject({ active: true, reason: 'manual' });
		const err = await signIn('settings@example.test').catch((e) => e);
		expect(err?.body?.code).toBe('MAINTENANCE');
		expect((await signIn('admin@example.test')).token).toBeTruthy();
	});

	it('falsches Passwort bleibt „falsche Zugangsdaten“ (verrät nichts über den Wartungsmodus je Konto)', async () => {
		await setMaintenance(true);
		resetAllForTests();
		const err = await getAuth()
			.api.signInEmail({ body: { email: 'settings@example.test', password: 'falsch-falsch-1' } })
			.catch((e) => e);
		expect(err?.body?.code).toBe('INVALID_EMAIL_OR_PASSWORD');
	});

	it('API: 503 ohne Recht (auch Admin-Key ohne Scope), mit Scope erlaubt, Health immer offen', async () => {
		await setMaintenance(true);
		const blocked = await api(keys.user!, '/users');
		expect(blocked.status).toBe(503);
		expect(blocked.body.error.code).toBe('unavailable');
		expect(blocked.retryAfter).toBe('60');
		// Der Key bekommt nur seine Scopes – das Recht der Besitzer*in allein reicht nicht
		expect((await api(keys.admin!, '/users')).status).toBe(503);
		expect((await api(keys.adminMaint!, '/users')).status).toBe(200);
		expect((await api(null, '/health')).status).toBe(200);
	});

	it('nur mit `core.maintenance.access` schaltbar (Schutz vor Selbstaussperrung)', async () => {
		await expect(
			setSettings(settingsManager, { 'core.maintenance.enabled': true })
		).rejects.toMatchObject({ code: 'forbidden' });
		// Übrige allgemeine Einstellungen darf dieselbe Person weiter ändern
		await setSettings(settingsManager, { 'core.system.name': 'Testsystem' });
	});

	it('automatisch, solange nach einem Core-Update ein Modul neu kompiliert wird', async () => {
		markModuleBroken({
			id: 'fx-pending',
			name: 'Pending',
			version: '1.0.0',
			reason: { key: PREPARING_REASON, params: {} }
		});
		invalidateMaintenanceCache();
		expect(await maintenanceState()).toMatchObject({ active: true, reason: 'update' });
		expect((await api(keys.user!, '/users')).status).toBe(503);
		const err = await signIn('settings@example.test').catch((e) => e);
		expect(err?.body?.code).toBe('MAINTENANCE');
	});
});
