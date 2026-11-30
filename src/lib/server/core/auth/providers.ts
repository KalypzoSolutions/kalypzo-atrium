/**
 * Anmeldung über externe Anbieter (Google, Microsoft, Discord, GitHub, GitLab und eigene OIDC-Anbieter).
 *
 * Konfiguration in zwei Einstellungen: `core.auth.providers` (JSON ohne Geheimnisse) und
 * `core.auth.providerSecrets` (verschlüsseltes JSON `{ <providerId>: <clientSecret> }`). Better Auth liest die
 * Anbieter nur beim Erzeugen der Instanz – `reloadAuthProviders()` lädt sie neu und erhöht `providersVersion()`,
 * `getAuth()` baut daraufhin eine neue Instanz.
 */
import type { RequestContext } from '$lib/sdk/types';
import { env } from '../env';
import { getSetting, setSettings } from '../settings/service';
import {
	type AuthProvidersConfig,
	authProvidersSchema,
	buildProviders,
	EMPTY_PROVIDERS,
	OIDC_PREFIX,
	parseProviderSecrets,
	planProviderSecrets,
	type ResolvedProviders
} from './provider-schema';

export * from './provider-schema';

/** Rückruf-URL, die beim Anbieter eingetragen werden muss */
export function callbackUrl(providerId: string): string {
	return `${env().ORIGIN.replace(/\/$/, '')}/api/auth/callback/${providerId}`;
}

/** Discovery-Dokument mit Zeitlimit prüfen (Better Auth selbst wartet ohne Limit). */
async function discoveryReachable(url: string): Promise<boolean> {
	try {
		const res = await fetch(url, {
			signal: AbortSignal.timeout(5000),
			headers: { accept: 'application/json' }
		});
		if (!res.ok) return false;
		const doc = (await res.json()) as { authorization_endpoint?: unknown; jwks_uri?: unknown };
		return typeof doc.authorization_endpoint === 'string' && typeof doc.jwks_uri === 'string';
	} catch {
		return false;
	}
}

const EMPTY_RESOLVED: ResolvedProviders = { social: {}, oidc: [], buttons: [] };
let resolved: ResolvedProviders = EMPTY_RESOLVED;
let version = 0;
/** Anbieter, deren Discovery beim letzten Laden nicht erreichbar war (Anzeige in der Verwaltung) */
let unreachable = new Set<string>();

/** Aktuelle, geladene Konfiguration (synchron für `createAuth`). */
export function currentProviders(): ResolvedProviders {
	return resolved;
}

export function providersVersion(): number {
	return version;
}

export function unreachableProviders(): ReadonlySet<string> {
	return unreachable;
}

/** Gespeicherte Konfiguration lesen (tolerant: ungültig → leer) */
export async function readProviderSettings(): Promise<{
	config: AuthProvidersConfig;
	secrets: Record<string, string>;
}> {
	const [raw, rawSecrets] = await Promise.all([
		getSetting('core.auth.providers'),
		getSetting('core.auth.providerSecrets')
	]);
	const parsed = authProvidersSchema.safeParse(raw ?? EMPTY_PROVIDERS);
	return {
		config: parsed.success ? parsed.data : EMPTY_PROVIDERS,
		secrets: parseProviderSecrets(rawSecrets)
	};
}

/**
 * Konfiguration speichern (Recht `core.auth.manage`, Prüfung in `setSettings`). `entered`: neu eingegebene
 * Secrets je Anbieter-ID (`null` = löschen). Secrets eines Anbieters mit geändertem Ziel (Client-ID, Discovery-URL,
 * Tenant, Instanz) werden verworfen, wenn nicht neu eingegeben. Liefert die verworfenen IDs.
 */
export async function updateAuthProviders(
	ctx: RequestContext,
	next: AuthProvidersConfig,
	entered: Record<string, string | null> = {}
): Promise<{ dropped: string[] }> {
	const before = await readProviderSettings();
	const plan = planProviderSecrets(before.config, next, before.secrets, entered);
	await setSettings(ctx, {
		'core.auth.providers': next,
		'core.auth.providerSecrets': Object.keys(plan.secrets).length
			? JSON.stringify(plan.secrets)
			: null
	});
	return { dropped: plan.dropped };
}

/**
 * Einstellungen lesen, eigene OIDC-Anbieter auf Erreichbarkeit prüfen und die Better-Auth-Instanz neu bauen lassen.
 * Fehler lassen die bisherige Konfiguration stehen.
 */
export async function reloadAuthProviders(): Promise<void> {
	try {
		const { config, secrets } = await readProviderSettings();
		const enabledOidc = config.oidc.filter((p) => p.enabled);
		const checks = await Promise.all(
			enabledOidc.map(
				async (p) => [OIDC_PREFIX + p.id, await discoveryReachable(p.discoveryUrl)] as const
			)
		);
		// shortcut: ein beim Laden nicht erreichbarer Anbieter bleibt bis zum nächsten Speichern/Neustart aus
		unreachable = new Set(checks.filter(([, ok]) => !ok).map(([id]) => id));
		for (const id of unreachable) {
			console.error(`[auth] Discovery für Anbieter ${id} nicht erreichbar – Anbieter vorerst aus.`);
		}
		resolved = buildProviders(config, secrets, (id) => !unreachable.has(id));
		version++;
	} catch (err) {
		console.error('[auth] Anmelde-Anbieter konnten nicht geladen werden:', err);
	}
}

/** Nur Tests: Konfiguration direkt setzen (ohne Netz) */
export function setProvidersForTests(next: ResolvedProviders | null): void {
	resolved = next ?? EMPTY_RESOLVED;
	unreachable = new Set();
	version++;
}
