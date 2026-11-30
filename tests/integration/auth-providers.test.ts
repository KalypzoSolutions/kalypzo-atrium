/**
 * Anmeldung über einen eigenen OIDC-Anbieter (simuliert per `fetch`-Ersatz mit echtem, signiertem ID-Token):
 * nur bestehende Konten, Verknüpfung per bestätigter E-Mail, 2FA danach, Audit, Secret-Bindung.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { RequestContext } from '$lib/sdk/types';
import { registerCoreApi } from '$lib/server/core/api/endpoints';
import { getAuth } from '$lib/server/core/auth';
import { contextForUser } from '$lib/server/core/auth/context';
import {
	currentProviders,
	readProviderSettings,
	setProvidersForTests,
	updateAuthProviders
} from '$lib/server/core/auth/providers';
import { bootstrapAdmin, createUser } from '$lib/server/core/auth/users';
import { getDb, schema } from '$lib/server/core/database/client';
import { syncModules } from '$lib/server/core/modules/service';
import { resetAllForTests } from '$lib/server/core/rate-limit';
import { useTestDatabase } from '../helpers/db';

const ORIGIN = 'http://localhost:5173';
const IDP = 'https://idp.test';
const DISCOVERY = `${IDP}/.well-known/openid-configuration`;
const PW = 'correct-horse-battery';

let close: () => Promise<void>;
let admin: RequestContext;
let quinnId: string;
let realFetch: typeof fetch;
/** Was der Anbieter beim nächsten Token-Abruf über die Person meldet */
let identity = { sub: 'sub-1', email: 'quinn@example.test', email_verified: true };
/** Nonce aus der letzten Autorisierungs-URL (muss im ID-Token stehen) */
let nonce = '';
let privateKey: CryptoKey;
let jwk: Record<string, unknown>;

const oidcConfig = (over: Record<string, unknown> = {}) => ({
	builtin: {},
	oidc: [
		{
			id: 'test',
			name: 'Test-IdP',
			enabled: true,
			discoveryUrl: DISCOVERY,
			clientId: 'atrium',
			scopes: ['openid', 'email', 'profile'],
			...over
		}
	]
});

async function idToken() {
	return new SignJWT({ ...identity, nonce, name: 'Quinn' })
		.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
		.setIssuer(IDP)
		.setAudience('atrium')
		.setIssuedAt()
		.setExpirationTime('5m')
		.sign(privateKey);
}

/** Fake-IdP: Discovery, JWKS, Token, Userinfo; alles andere an das echte `fetch` */
function installFakeIdp() {
	realFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
		if (url.origin !== IDP) return realFetch(input, init);
		const json = (v: unknown) =>
			new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
		switch (url.pathname) {
			case '/.well-known/openid-configuration':
				return json({
					issuer: IDP,
					authorization_endpoint: `${IDP}/auth`,
					token_endpoint: `${IDP}/token`,
					userinfo_endpoint: `${IDP}/userinfo`,
					jwks_uri: `${IDP}/jwks`,
					id_token_signing_alg_values_supported: ['RS256']
				});
			case '/jwks':
				return json({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' }] });
			case '/token':
				return json({
					access_token: 'at',
					token_type: 'Bearer',
					expires_in: 300,
					id_token: await idToken()
				});
			case '/userinfo':
				return json(identity);
		}
		return new Response('not found', { status: 404 });
	}) as typeof fetch;
}

/** Login starten (wie die Login-Seite) und den Rückruf des Anbieters simulieren → Antwort des Rückrufs */
async function signInViaIdp(): Promise<Response> {
	const start = await getAuth().api.signInSocial({
		body: {
			provider: 'oidc-test' as 'google',
			callbackURL: '/dashboard',
			errorCallbackURL: '/login',
			disableRedirect: true
		},
		headers: new Headers({ origin: ORIGIN }),
		returnHeaders: true
	});
	const authUrl = new URL(start.response.url!);
	expect(authUrl.origin).toBe(IDP);
	nonce = authUrl.searchParams.get('nonce') ?? '';
	const state = authUrl.searchParams.get('state')!;
	const cookie = start.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');
	return getAuth().handler(
		new Request(`${ORIGIN}/api/auth/callback/oidc-test?code=abc&state=${state}`, {
			headers: { cookie }
		})
	);
}

const audits = async (action: string) =>
	getDb().select().from(schema.auditLog).where(eq(schema.auditLog.action, action));

beforeAll(async () => {
	({ close } = await useTestDatabase());
	const keys = await generateKeyPair('RS256', { extractable: true });
	privateKey = keys.privateKey;
	jwk = (await exportJWK(keys.publicKey)) as Record<string, unknown>;
	installFakeIdp();
	registerCoreApi();
	await syncModules();
	await bootstrapAdmin('admin@example.test', PW);
	const [a] = await getDb()
		.select()
		.from(schema.user)
		.where(eq(schema.user.email, 'admin@example.test'));
	admin = (await contextForUser(a!.id))!.ctx;
	quinnId = await createUser(admin, { name: 'Quinn', email: 'quinn@example.test', password: PW });
	await updateAuthProviders(admin, oidcConfig(), { 'oidc-test': 's3cret' });
});
afterAll(async () => {
	globalThis.fetch = realFetch;
	setProvidersForTests(null);
	await close();
});
beforeEach(() => {
	resetAllForTests();
	identity = { sub: 'sub-1', email: 'quinn@example.test', email_verified: true };
});

describe('Konfiguration', () => {
	it('Speichern lädt die Anbieter neu, Secret verschlüsselt', async () => {
		expect(currentProviders().buttons).toEqual([
			{ id: 'oidc-test', name: 'Test-IdP', icon: 'key-round' }
		]);
		const [row] = await getDb()
			.select()
			.from(schema.setting)
			.where(eq(schema.setting.key, 'core.auth.providerSecrets'));
		expect(JSON.stringify(row?.value)).not.toContain('s3cret');
		expect((await readProviderSettings()).secrets).toEqual({ 'oidc-test': 's3cret' });
	});

	it('nur mit core.auth.manage (privilegiert), nicht mit core.settings.manage', async () => {
		const id = await createUser(admin, { name: 'Sam', email: 'sam@example.test', password: PW });
		const base = (await contextForUser(id))!.ctx;
		const ctx = { ...base, permissions: new Set([...base.permissions, 'core.settings.manage']) };
		await expect(updateAuthProviders(ctx, oidcConfig())).rejects.toMatchObject({ status: 403 });
	});
});

describe('Anmeldung über OIDC', () => {
	it('verknüpft ein bestehendes Konto per bestätigter E-Mail und meldet an', async () => {
		const res = await signInViaIdp();
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/dashboard');
		expect(res.headers.getSetCookie().some((c) => c.includes('session_token='))).toBe(true);
		const accounts = await getDb()
			.select()
			.from(schema.account)
			.where(eq(schema.account.userId, quinnId));
		expect(accounts.map((a) => a.providerId).sort()).toEqual(['credential', 'oidc-test']);
		const logins = await audits('core.auth.login');
		expect(logins.some((l) => (l.metadata as { method?: string }).method === 'oidc-test')).toBe(
			true
		);
	});

	it('unbekannte E-Mail: kein neues Konto, Fehler auf der Login-Seite', async () => {
		identity = { sub: 'sub-x', email: 'stranger@example.test', email_verified: true };
		const res = await signInViaIdp();
		expect(res.headers.get('location')).toContain('/login?error=signup_disabled');
		const [u] = await getDb()
			.select()
			.from(schema.user)
			.where(eq(schema.user.email, 'stranger@example.test'));
		expect(u).toBeUndefined();
		expect((await audits('core.auth.login_failed')).length).toBeGreaterThan(0);
	});

	it('nicht bestätigte E-Mail verknüpft kein fremdes Konto', async () => {
		identity = { sub: 'sub-2', email: 'admin@example.test', email_verified: false };
		const res = await signInViaIdp();
		expect(res.headers.get('location')).toContain('error=account_not_linked');
		expect(res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))).toBe(false);
	});

	it('mit aktiver 2FA: keine Session, Code-Schritt auf der Login-Seite', async () => {
		await getDb()
			.update(schema.user)
			.set({ twoFactorEnabled: true })
			.where(eq(schema.user.id, quinnId));
		const before = (
			await getDb().select().from(schema.session).where(eq(schema.session.userId, quinnId))
		).length;
		const res = await signInViaIdp();
		expect(res.headers.get('location')).toBe('/login?twoFactor=1');
		const cookies = res.headers.getSetCookie();
		expect(cookies.some((c) => c.includes('two_factor='))).toBe(true);
		const after = (
			await getDb().select().from(schema.session).where(eq(schema.session.userId, quinnId))
		).length;
		expect(after).toBe(before);
		await getDb()
			.update(schema.user)
			.set({ twoFactorEnabled: false })
			.where(eq(schema.user.id, quinnId));
	});

	it('geänderte Discovery-URL verwirft das Secret', async () => {
		const { dropped } = await updateAuthProviders(
			admin,
			oidcConfig({ discoveryUrl: `${IDP}/other/.well-known/openid-configuration` })
		);
		expect(dropped).toEqual(['oidc-test']);
		expect((await readProviderSettings()).secrets).toEqual({});
	});
});
