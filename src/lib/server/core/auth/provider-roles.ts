/**
 * Rollen aus Anmelde-Anbietern (Discord-Serverrollen, GitHub-Teams, OIDC-Gruppen …). Abgleich bei jeder
 * Anmeldung bzw. Verknüpfung über den Anbieter: Die Zuordnung „Wert beim Anbieter → Rolle“ (Verwaltung) ergibt die
 * Rollen, gespeichert als Verleihung (`user_role_grant`) mit Quelle `auth:<anbieter>`. Manuelle Rollen bleiben
 * unberührt; ist der Anbieter nicht erreichbar, bleiben die bisherigen Verleihungen stehen.
 */
import { and, eq, inArray, like } from 'drizzle-orm';
import { getDb, schema } from '../database/client';
import { PROVIDER_GRANT_PREFIX } from '../permissions/grants';
import {
	type AuthProvidersConfig,
	type BuiltinProviderId,
	OIDC_PREFIX,
	type RoleMapping
} from './provider-schema';

const source = (providerId: string) => PROVIDER_GRANT_PREFIX + providerId;
const TIMEOUT_MS = 5000;

/** Werte unter einem Claim-Pfad (`groups`, `realm_access.roles`) als Liste */
export function claimValues(claims: unknown, path: string): string[] {
	let v: unknown = claims;
	for (const key of path.split('.')) {
		v = v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
	}
	const list = Array.isArray(v) ? v : v == null ? [] : [v];
	return list.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
}

/** Rollen-IDs, deren Wert in `values` vorkommt (ohne Groß-/Kleinschreibung) */
export function matchRoles(values: string[], mappings: RoleMapping[]): string[] {
	const have = new Set(values.map((v) => v.trim().toLowerCase()));
	return [
		...new Set(mappings.filter((m) => have.has(m.value.trim().toLowerCase())).map((m) => m.roleId))
	];
}

function providerConfig(cfg: AuthProvidersConfig, providerId: string) {
	return providerId.startsWith(OIDC_PREFIX)
		? cfg.oidc.find((o) => OIDC_PREFIX + o.id === providerId)
		: cfg.builtin[providerId as BuiltinProviderId];
}

/** Zuordnungen eines Anbieters (leer = Anbieter verleiht keine Rollen) */
export function providerMappings(cfg: AuthProvidersConfig, providerId: string): RoleMapping[] {
	const p = providerConfig(cfg, providerId);
	return p?.enabled ? (p.roleMappings ?? []) : [];
}

function idTokenClaims(idToken: string | null): Record<string, unknown> {
	// Signatur hat Better Auth beim Callback geprüft; hier nur lesen
	try {
		return JSON.parse(Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString());
	} catch {
		return {};
	}
}

async function getJson(url: string, token: string): Promise<{ status: number; body: unknown }> {
	const res = await fetch(url, {
		headers: {
			authorization: `Bearer ${token}`,
			accept: 'application/json',
			'user-agent': 'atrium'
		},
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	return { status: res.status, body: res.ok ? await res.json() : null };
}

async function okJson(url: string, token: string): Promise<unknown> {
	const r = await getJson(url, token);
	if (r.status !== 200) throw new Error(`${url} → ${r.status}`);
	return r.body;
}

/** Werte des Anbieters für dieses Konto; `null` = nicht ermittelbar (Verleihungen bleiben) */
async function providerValues(
	cfg: AuthProvidersConfig,
	providerId: string,
	acc: { accessToken: string | null; idToken: string | null }
): Promise<string[] | null> {
	const token = acc.accessToken ?? '';
	if (providerId.startsWith(OIDC_PREFIX)) {
		const p = cfg.oidc.find((o) => OIDC_PREFIX + o.id === providerId);
		if (!p) return null;
		const claim = p.groupsClaim || 'groups';
		const values = claimValues(idTokenClaims(acc.idToken), claim);
		const discovery = (await okJson(p.discoveryUrl, token).catch(() => null)) as {
			userinfo_endpoint?: string;
		} | null;
		if (token && discovery?.userinfo_endpoint?.startsWith('https://')) {
			values.push(...claimValues(await okJson(discovery.userinfo_endpoint, token), claim));
		}
		return values;
	}
	if (!token && providerId !== 'microsoft') return null;
	switch (providerId as BuiltinProviderId) {
		case 'discord': {
			const guildId = cfg.builtin.discord?.guildId;
			if (!guildId) return null;
			const r = await getJson(
				`https://discord.com/api/v10/users/@me/guilds/${guildId}/member`,
				token
			);
			// 404 = nicht (mehr) auf dem Server → keine Rollen; Server-ID steht für „Mitglied“
			if (r.status === 404) return [];
			if (r.status !== 200) return null;
			return [guildId, ...claimValues(r.body, 'roles')];
		}
		case 'github': {
			// shortcut: nur die ersten 100 Organisationen/Teams, bei mehr Pagination ergänzen
			const [orgs, teams] = (await Promise.all([
				okJson('https://api.github.com/user/orgs?per_page=100', token),
				okJson('https://api.github.com/user/teams?per_page=100', token)
			])) as [{ login: string }[], { slug: string; organization: { login: string } }[]];
			return [
				...orgs.map((o) => o.login),
				...teams.map((t) => `${t.organization.login}/${t.slug}`)
			];
		}
		case 'gitlab': {
			const base = cfg.builtin.gitlab?.issuer || 'https://gitlab.com';
			return claimValues(await okJson(`${base}/oauth/userinfo`, token), 'groups');
		}
		case 'microsoft': {
			// Gruppen-IDs und App-Rollen aus dem ID-Token (in Entra unter „Tokenkonfiguration“ aktivieren)
			const claims = idTokenClaims(acc.idToken);
			return [...claimValues(claims, 'groups'), ...claimValues(claims, 'roles')];
		}
		default:
			return null;
	}
}

/**
 * Darf sich diese Person über den Anbieter anmelden (bzw. registrieren)? Mit „nur passende Zuordnung“ muss ein
 * Wert passen; ist der Anbieter nicht erreichbar, wird abgelehnt.
 */
export async function providerAccessAllowed(
	cfg: AuthProvidersConfig,
	providerId: string,
	tokens: { accessToken?: string | null; idToken?: string | null }
): Promise<boolean> {
	if (!providerConfig(cfg, providerId)?.restrictToMappings) return true;
	const mappings = providerMappings(cfg, providerId);
	if (!mappings.length) return false;
	const values = await providerValues(cfg, providerId, {
		accessToken: tokens.accessToken ?? null,
		idToken: tokens.idToken ?? null
	}).catch((err) => {
		console.error(`[auth] Zugang über ${providerId} nicht prüfbar:`, (err as Error)?.message);
		return null;
	});
	return !!values && matchRoles(values, mappings).length > 0;
}

/** Rollen eines Kontos mit dem Anbieter abgleichen. Fehler nur protokollieren – die Anmeldung läuft weiter. */
export async function syncProviderRoles(
	cfg: AuthProvidersConfig,
	userId: string,
	providerId: string
): Promise<void> {
	const db = getDb();
	const where = and(
		eq(schema.userRoleGrant.userId, userId),
		eq(schema.userRoleGrant.moduleId, source(providerId))
	);
	try {
		const mappings = providerMappings(cfg, providerId);
		let roleIds: string[] = [];
		if (mappings.length) {
			const [acc] = await db
				.select({ accessToken: schema.account.accessToken, idToken: schema.account.idToken })
				.from(schema.account)
				.where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, providerId)));
			const values = acc ? await providerValues(cfg, providerId, acc) : null;
			if (!values) return;
			roleIds = matchRoles(values, mappings);
		}
		await db.transaction(async (tx) => {
			await tx.delete(schema.userRoleGrant).where(where);
			// gelöschte Rollen, die noch in der Zuordnung stehen, überspringen
			const existing = roleIds.length
				? await tx
						.select({ id: schema.role.id })
						.from(schema.role)
						.where(inArray(schema.role.id, roleIds))
				: [];
			if (existing.length) {
				await tx
					.insert(schema.userRoleGrant)
					.values(existing.map((r) => ({ userId, roleId: r.id, moduleId: source(providerId) })));
			}
		});
	} catch (err) {
		console.error(`[auth] Rollen von ${providerId} nicht abgeglichen:`, (err as Error)?.message);
	}
}

/** Verleihungen entfernen, die die aktuelle Konfiguration nicht mehr deckt (nach dem Speichern). */
export async function pruneProviderRoleGrants(cfg: AuthProvidersConfig): Promise<void> {
	const db = getDb();
	const rows = await db
		.selectDistinct({
			moduleId: schema.userRoleGrant.moduleId,
			roleId: schema.userRoleGrant.roleId
		})
		.from(schema.userRoleGrant)
		.where(like(schema.userRoleGrant.moduleId, `${PROVIDER_GRANT_PREFIX}%`));
	for (const r of rows) {
		const providerId = r.moduleId.slice(PROVIDER_GRANT_PREFIX.length);
		if (providerMappings(cfg, providerId).some((m) => m.roleId === r.roleId)) continue;
		await db
			.delete(schema.userRoleGrant)
			.where(
				and(
					eq(schema.userRoleGrant.moduleId, r.moduleId),
					eq(schema.userRoleGrant.roleId, r.roleId)
				)
			);
	}
}

/** Nach dem Trennen eines Anbieters im Profil: dessen Rollen entfallen. */
export async function dropProviderRoleGrants(userId: string, providerId: string): Promise<void> {
	await getDb()
		.delete(schema.userRoleGrant)
		.where(
			and(
				eq(schema.userRoleGrant.userId, userId),
				eq(schema.userRoleGrant.moduleId, source(providerId))
			)
		);
}
