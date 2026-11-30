import { registerCoreApi } from './api/endpoints';
import { reloadAuthProviders } from './auth/providers';
import { bootstrapAdmin } from './auth/users';
import { getDb } from './database/client';
import { runCoreMigrations } from './database/migrate';
import { env } from './env';
import { installServerLocale, setSystemLocaleCache } from './i18n/locale';
import { loadBundleModules } from './modules/bundles';
import { syncInstallsFromLock } from './modules/install/manage';
import { reconcileInstallEvents } from './modules/install/supervisor-link';
import { loadBuiltInModules } from './modules/load';
import { syncModules } from './modules/service';
import { refreshCustomTemplateCache } from './pdf/custom';
import { seedSettingsFromEnv } from './settings/env-seed';
import { getSetting } from './settings/service';
// Host-Registry für separat kompilierte Modul-Bundles (nur Lazy-Loader, lädt beim Import nichts)
import 'virtual:atrium-host/server';

let started: Promise<void> | undefined;
let apiRegistered = false;

/** Führt die Startsequenz genau einmal aus. */
export function initCore(opts: { migrate?: boolean } = {}): Promise<void> {
	started ??= (async () => {
		const e = env();
		await installServerLocale();
		if (opts.migrate ?? true) await runCoreMigrations(getDb());
		if (!apiRegistered) {
			registerCoreApi();
			apiRegistered = true;
		}
		await loadBuiltInModules();
		// Vorkompilierte Bundles (ATRIUM_DATA_DIR/bundles) nach den eingebauten Modulen
		await loadBundleModules();
		await syncModules();
		if (e.INITIAL_ADMIN_EMAIL && e.INITIAL_ADMIN_PASSWORD) {
			const created = await bootstrapAdmin(e.INITIAL_ADMIN_EMAIL, e.INITIAL_ADMIN_PASSWORD);
			if (created) console.info('[core] Initialer Administrator wurde angelegt.');
		}
		// Ergebnisse von Neubauten des Supervisors übernehmen (Verlauf, Wunschzustand)
		const reconciled = await reconcileInstallEvents().catch((err) => {
			console.error('[core] Abgleich der Modul-Installationen fehlgeschlagen:', err);
			return 0;
		});
		if (reconciled) console.info(`[core] ${reconciled} Modul-Installation(en) abgeschlossen.`);
		// Module aus der Lock-Datei (z. B. Seed eines frischen Deployments) als Wunschzustand übernehmen
		await syncInstallsFromLock().catch((err) =>
			console.error('[core] Übernahme der Lock-Datei fehlgeschlagen:', err)
		);
		setSystemLocaleCache(await getSetting('core.system.locale').catch(() => 'auto'));
		const seeded = await seedSettingsFromEnv();
		if (seeded.length)
			console.info(`[core] Einstellungen aus Umgebung vorbelegt: ${seeded.join(', ')}`);
		// Eigene PDF-Vorlagen für `core.pdf.listTemplates` (synchron) vorladen
		await refreshCustomTemplateCache().catch((err) =>
			console.error('[core] Eigene PDF-Vorlagen konnten nicht geladen werden:', err)
		);
		// Anmelde-Anbieter (Google, OIDC …) vor der ersten Anmeldung laden
		await reloadAuthProviders();
	})().catch((err) => {
		started = undefined;
		throw err;
	});
	return started;
}
