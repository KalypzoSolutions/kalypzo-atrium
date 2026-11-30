/**
 * Wartungsmodus: von Hand (Einstellung `core.maintenance.enabled`) oder automatisch, solange der Supervisor nach
 * einem Core-Update Module neu kompiliert (`anyModulePreparing`). Währenddessen dürfen nur Konten mit
 * `core.maintenance.access` sich anmelden und die App/API nutzen (Durchsetzung in `hooks.server.ts`, API-Router
 * und Better-Auth-Hook beim Anlegen einer Session).
 */
import { anyModulePreparing } from '../modules/registry';
import { getSetting } from '../settings/service';

export const MAINTENANCE_PERMISSION = 'core.maintenance.access';

export type MaintenanceReason = 'manual' | 'update';

export interface MaintenanceState {
	active: boolean;
	/** `manual` gewinnt, wenn beides zutrifft */
	reason: MaintenanceReason | null;
	/** Hinweistext der Verwaltung (leer = Standardtext) */
	message: string;
}

// shortcut: Zwischenspeicher je Prozess (läuft bei jedem Request), nach dem Speichern sofort per
// `invalidateMaintenanceCache`; Änderungen über andere Wege (REST, zweite Instanz) greifen erst nach TTL_MS.
const TTL_MS = 3000;
let cache: { at: number; enabled: boolean; message: string } | null = null;

export function invalidateMaintenanceCache(): void {
	cache = null;
}

async function manualSetting(): Promise<{ enabled: boolean; message: string }> {
	if (cache && Date.now() - cache.at < TTL_MS) return cache;
	try {
		const [enabled, message] = await Promise.all([
			getSetting<boolean>('core.maintenance.enabled'),
			getSetting<string>('core.maintenance.message')
		]);
		cache = { at: Date.now(), enabled: enabled === true, message: String(message ?? '').trim() };
	} catch (e) {
		// Datenbank kurz weg: letzten bekannten Stand behalten statt alle auszusperren oder hereinzulassen
		console.error('[core] Wartungsmodus nicht lesbar:', (e as Error)?.message);
		cache = { at: Date.now(), enabled: cache?.enabled ?? false, message: cache?.message ?? '' };
	}
	return cache;
}

export async function maintenanceState(): Promise<MaintenanceState> {
	const manual = await manualSetting();
	const reason: MaintenanceReason | null = manual.enabled
		? 'manual'
		: anyModulePreparing()
			? 'update'
			: null;
	return { active: reason !== null, reason, message: manual.message };
}

/** Darf trotz Wartungsmodus arbeiten (Rechte-Menge des Kontexts bzw. des Kontos) */
export function canBypassMaintenance(permissions: ReadonlySet<string>): boolean {
	return permissions.has(MAINTENANCE_PERMISSION);
}
