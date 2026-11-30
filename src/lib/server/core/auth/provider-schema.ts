/** Reine Schemas und Logik der Anmelde-Anbieter (ohne DB/Netz; auch vom Einstellungskatalog importiert). */
import { z } from 'zod';

export const BUILTIN_PROVIDER_IDS = ['google', 'microsoft', 'discord', 'github', 'gitlab'] as const;
export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[number];

/** Zusätzliche Scopes, damit der Anbieter Gruppen/Rollen herausgibt (nur mit Rollen-Zuordnung) */
export const ROLE_SCOPES: Partial<Record<BuiltinProviderId, string[]>> = {
	discord: ['guilds.members.read'],
	github: ['read:org'],
	gitlab: ['openid']
};

/** Präfix der Better-Auth-ID eigener OIDC-Anbieter (keine Kollision mit den festen) */
export const OIDC_PREFIX = 'oidc-';

const https = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.refine((v) => {
			try {
				return new URL(v).protocol === 'https:';
			} catch {
				return false;
			}
		}, 'https://…');

/** Wert beim Anbieter (Gruppe, Team, Discord-Rollen-ID …) → Rolle in Atrium */
const roleMappingSchema = z.object({
	value: z.string().trim().min(1).max(200),
	roleId: z.string().min(1).max(100)
});
export type RoleMapping = z.infer<typeof roleMappingSchema>;
const roleMappings = z.array(roleMappingSchema).max(50).optional();
/** Anmeldung nur, wenn eine Rollen-Zuordnung passt (z. B. Discord-Server/-Rolle) */
const restrictToMappings = z.boolean().optional();
/** Unbekannte Personen bekommen beim ersten Anmelden ein Konto (siehe `signUpAllowed`) */
const allowSignUp = z.boolean().optional();

const builtinSchema = z.object({
	enabled: z.boolean().default(false),
	clientId: z.string().trim().max(500).default(''),
	/** Nur Microsoft: Tenant-ID, `common`, `organizations` oder `consumers` */
	tenantId: z
		.string()
		.trim()
		.max(100)
		.regex(/^[A-Za-z0-9.-]*$/)
		.optional(),
	/** Nur GitLab: eigene Instanz (leer = gitlab.com) */
	issuer: z.union([z.literal(''), https(300)]).optional(),
	/** Nur Discord: Server, dessen Rollen zählen */
	guildId: z.union([z.literal(''), z.string().regex(/^\d{5,25}$/)]).optional(),
	roleMappings,
	restrictToMappings,
	allowSignUp
});

const oidcSchema = z.object({
	id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
	name: z.string().trim().min(1).max(60),
	enabled: z.boolean().default(true),
	discoveryUrl: https(500),
	clientId: z.string().trim().min(1).max(500),
	scopes: z
		.array(z.string().regex(/^[\w.:/-]{1,100}$/))
		.max(20)
		.default(['openid', 'email', 'profile']),
	/** Lucide-Icon-Name für den Knopf auf der Anmeldeseite */
	icon: z
		.string()
		.regex(/^[a-z0-9-]{1,60}$/)
		.optional(),
	/** Eigene Beschriftung des Knopfs (leer = „Weiter mit {name}“) */
	buttonLabel: z.string().trim().max(60).optional(),
	/** Claim mit Gruppen/Rollen, auch verschachtelt (`realm_access.roles`); leer = `groups` */
	groupsClaim: z
		.union([z.literal(''), z.string().regex(/^[\w:-]{1,60}(\.[\w:-]{1,60}){0,4}$/)])
		.optional(),
	roleMappings,
	restrictToMappings,
	allowSignUp
});

export const authProvidersSchema = z.object({
	builtin: z.partialRecord(z.enum(BUILTIN_PROVIDER_IDS), builtinSchema).default({}),
	oidc: z
		.array(oidcSchema)
		.max(20)
		.default([])
		.refine((l) => new Set(l.map((p) => p.id)).size === l.length, 'duplicate id')
});

export type AuthProvidersConfig = z.infer<typeof authProvidersSchema>;
export type BuiltinProviderConfig = z.infer<typeof builtinSchema>;
export type OidcProviderConfig = z.infer<typeof oidcSchema>;

export const EMPTY_PROVIDERS: AuthProvidersConfig = { builtin: {}, oidc: [] };

/** Gespeichertes Secret-JSON lesen; Kaputtes zählt als leer. */
export function parseProviderSecrets(raw: unknown): Record<string, string> {
	if (typeof raw !== 'string' || !raw) return {};
	try {
		const v = JSON.parse(raw);
		if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
		return Object.fromEntries(
			Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1])
		);
	} catch {
		return {};
	}
}

/** Ziel eines Anbieters: ändert es sich, wird das gespeicherte Secret verworfen (wie bei SMTP/KI). */
function targetOf(id: string, cfg: AuthProvidersConfig): string | null {
	if (id.startsWith(OIDC_PREFIX)) {
		const p = cfg.oidc.find((o) => OIDC_PREFIX + o.id === id);
		return p ? JSON.stringify([p.discoveryUrl, p.clientId]) : null;
	}
	const b = cfg.builtin[id as BuiltinProviderId];
	return b ? JSON.stringify([b.clientId, b.tenantId ?? '', b.issuer ?? '']) : null;
}

/**
 * Neue Secrets berechnen: alte bleiben nur, wenn der Anbieter noch existiert und sein Ziel gleich ist;
 * `entered` (nicht leer) überschreibt, `null` löscht.
 */
export function planProviderSecrets(
	before: AuthProvidersConfig,
	after: AuthProvidersConfig,
	oldSecrets: Record<string, string>,
	entered: Record<string, string | null>
): { secrets: Record<string, string>; dropped: string[] } {
	const secrets: Record<string, string> = {};
	const dropped: string[] = [];
	for (const [id, value] of Object.entries(oldSecrets)) {
		const t = targetOf(id, after);
		if (t !== null && t === targetOf(id, before)) secrets[id] = value;
		else if (!(id in entered)) dropped.push(id);
	}
	for (const [id, value] of Object.entries(entered)) {
		if (value === null) delete secrets[id];
		else if (value.trim() && targetOf(id, after) !== null) secrets[id] = value.trim();
	}
	return { secrets, dropped };
}

/** Fertig aufgelöste Konfiguration für Better Auth und die Login-Seite */
export interface ResolvedProviders {
	/** `socialProviders` für Better Auth */
	social: Record<string, Record<string, unknown>>;
	/** `genericOAuth`-Konfigurationen */
	oidc: {
		providerId: string;
		name: string;
		discoveryUrl: string;
		clientId: string;
		clientSecret?: string;
		scopes: string[];
		disableSignUp: boolean;
		requireIdTokenVerification: true;
	}[];
	/** Knöpfe auf der Login-Seite (Reihenfolge wie in der Verwaltung) */
	buttons: { id: string; name: string; icon: string; label?: string }[];
}

const BUILTIN_NAMES: Record<BuiltinProviderId, string> = {
	google: 'Google',
	microsoft: 'Microsoft',
	discord: 'Discord',
	github: 'GitHub',
	gitlab: 'GitLab'
};

export function builtinName(id: BuiltinProviderId): string {
	return BUILTIN_NAMES[id];
}

/**
 * Registrierung über den Anbieter: bei festen Anbietern (Discord, GitHub … – dort kann jede*r ein Konto haben)
 * nur zusammen mit „nur passende Zuordnung“, bei eigenen OIDC-Anbietern auch ohne.
 */
export function signUpAllowed(
	p: Pick<BuiltinProviderConfig, 'allowSignUp' | 'restrictToMappings' | 'roleMappings'>,
	oidc: boolean
): boolean {
	return !!p.allowSignUp && (oidc || (!!p.restrictToMappings && !!p.roleMappings?.length));
}

/** Rein (ohne DB/Netz): aus Einstellungen die Better-Auth-Konfiguration bauen. */
export function buildProviders(
	cfg: AuthProvidersConfig,
	secrets: Record<string, string>,
	usableOidc: (id: string) => boolean = () => true
): ResolvedProviders {
	const out: ResolvedProviders = { social: {}, oidc: [], buttons: [] };
	for (const id of BUILTIN_PROVIDER_IDS) {
		const b = cfg.builtin[id];
		const secret = secrets[id];
		if (!b?.enabled || !b.clientId || !secret) continue;
		out.social[id] = {
			clientId: b.clientId,
			clientSecret: secret,
			// Ohne Registrierung legt nur die Verwaltung Konten an: Anmeldung verknüpft höchstens ein bestehendes
			disableSignUp: !signUpAllowed(b, false),
			disableImplicitSignUp: !signUpAllowed(b, false),
			...(id === 'microsoft' ? { tenantId: b.tenantId || 'common' } : {}),
			...(id === 'gitlab' && b.issuer ? { issuer: b.issuer } : {}),
			// Rollen-Zuordnung braucht Zugriff auf Gruppen/Serverrollen
			...(b.roleMappings?.length && ROLE_SCOPES[id] ? { scope: ROLE_SCOPES[id] } : {})
		};
		out.buttons.push({ id, name: BUILTIN_NAMES[id], icon: id });
	}
	for (const p of cfg.oidc) {
		const providerId = OIDC_PREFIX + p.id;
		if (!p.enabled || !usableOidc(providerId)) continue;
		const secret = secrets[providerId];
		out.oidc.push({
			providerId,
			name: p.name,
			discoveryUrl: p.discoveryUrl,
			clientId: p.clientId,
			...(secret ? { clientSecret: secret } : {}),
			scopes: p.scopes,
			disableSignUp: !signUpAllowed(p, true),
			requireIdTokenVerification: true
		});
		out.buttons.push({
			id: providerId,
			name: p.name,
			icon: p.icon || 'key-round',
			...(p.buttonLabel ? { label: p.buttonLabel } : {})
		});
	}
	return out;
}
