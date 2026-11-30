import { describe, expect, it } from 'bun:test';
import {
	type AuthProvidersConfig,
	authProvidersSchema,
	buildProviders,
	parseProviderSecrets,
	planProviderSecrets
} from '$lib/server/core/auth/provider-schema';

const oidc = (over: Partial<AuthProvidersConfig['oidc'][number]> = {}) => ({
	id: 'kc',
	name: 'Keycloak',
	enabled: true,
	discoveryUrl: 'https://id.example.org/.well-known/openid-configuration',
	clientId: 'atrium',
	scopes: ['openid', 'email'],
	...over
});

const cfg = (over: Partial<AuthProvidersConfig> = {}): AuthProvidersConfig => ({
	builtin: { google: { enabled: true, clientId: 'g-id' } },
	oidc: [oidc()],
	...over
});

describe('authProvidersSchema', () => {
	it('verlangt https für Discovery und GitLab-Instanz', () => {
		expect(authProvidersSchema.safeParse(cfg()).success).toBe(true);
		expect(
			authProvidersSchema.safeParse(
				cfg({ oidc: [oidc({ discoveryUrl: 'http://id.example.org' })] })
			).success
		).toBe(false);
		expect(
			authProvidersSchema.safeParse({
				builtin: { gitlab: { enabled: true, clientId: 'x', issuer: 'http://git.local' } }
			}).success
		).toBe(false);
	});

	it('lehnt doppelte und ungültige IDs ab', () => {
		expect(authProvidersSchema.safeParse(cfg({ oidc: [oidc(), oidc()] })).success).toBe(false);
		expect(authProvidersSchema.safeParse(cfg({ oidc: [oidc({ id: 'Bad_Id' })] })).success).toBe(
			false
		);
	});
});

describe('parseProviderSecrets', () => {
	it('liest nur nicht leere Texte, Kaputtes = leer', () => {
		expect(parseProviderSecrets('{"google":"s","x":"","y":3}')).toEqual({ google: 's' });
		expect(parseProviderSecrets('nope')).toEqual({});
		expect(parseProviderSecrets('[1]')).toEqual({});
		expect(parseProviderSecrets(null)).toEqual({});
	});
});

describe('planProviderSecrets', () => {
	const old = { google: 'g-secret', 'oidc-kc': 'kc-secret' };

	it('behält Secrets bei unverändertem Ziel', () => {
		const r = planProviderSecrets(cfg(), cfg(), old, {});
		expect(r).toEqual({ secrets: old, dropped: [] });
	});

	it('verwirft das Secret, wenn Client-ID oder Discovery-URL wechselt', () => {
		const next = cfg({
			builtin: { google: { enabled: true, clientId: 'other' } },
			oidc: [oidc({ discoveryUrl: 'https://evil.example/.well-known/openid-configuration' })]
		});
		const r = planProviderSecrets(cfg(), next, old, {});
		expect(r.secrets).toEqual({});
		expect(r.dropped.sort()).toEqual(['google', 'oidc-kc']);
	});

	it('neu eingegebenes Secret gilt auch bei geändertem Ziel; null löscht', () => {
		const next = cfg({ builtin: { google: { enabled: true, clientId: 'other' } } });
		const r = planProviderSecrets(cfg(), next, old, { google: ' new ', 'oidc-kc': null });
		expect(r).toEqual({ secrets: { google: 'new' }, dropped: [] });
	});

	it('entfernt Secrets gelöschter Anbieter und nimmt keine für unbekannte an', () => {
		const r = planProviderSecrets(cfg(), cfg({ oidc: [] }), old, { 'oidc-ghost': 'x' });
		expect(r).toEqual({ secrets: { google: 'g-secret' }, dropped: ['oidc-kc'] });
	});
});

describe('buildProviders', () => {
	it('nur aktive Anbieter mit Client-ID und Secret, immer ohne Selbstregistrierung', () => {
		const r = buildProviders(
			cfg({
				builtin: {
					google: { enabled: true, clientId: 'g' },
					github: { enabled: true, clientId: 'gh' },
					microsoft: { enabled: true, clientId: 'm', tenantId: '' },
					discord: { enabled: false, clientId: 'd' }
				}
			}),
			{ google: 's', microsoft: 'ms', discord: 'ds' }
		);
		expect(Object.keys(r.social).sort()).toEqual(['google', 'microsoft']);
		expect(r.social.google).toMatchObject({ disableSignUp: true, disableImplicitSignUp: true });
		expect(r.social.microsoft?.tenantId).toBe('common');
		expect(r.oidc).toHaveLength(1);
		expect(r.oidc[0]).toMatchObject({
			providerId: 'oidc-kc',
			disableSignUp: true,
			requireIdTokenVerification: true
		});
		expect(r.oidc[0]!.clientSecret).toBeUndefined();
		expect(r.buttons.map((b) => b.id)).toEqual(['google', 'microsoft', 'oidc-kc']);
	});

	it('lässt nicht erreichbare OIDC-Anbieter weg', () => {
		const r = buildProviders(cfg(), {}, (id) => id !== 'oidc-kc');
		expect(r.oidc).toHaveLength(0);
		expect(r.buttons).toHaveLength(0);
	});

	it('übernimmt Icon und eigene Knopf-Beschriftung', () => {
		const r = buildProviders(
			cfg({ oidc: [oidc({ icon: 'school', buttonLabel: 'Schulkonto' })] }),
			{}
		);
		expect(r.buttons.at(-1)).toMatchObject({ icon: 'school', label: 'Schulkonto' });
		expect(authProvidersSchema.safeParse(cfg({ oidc: [oidc({ icon: '<svg>' })] })).success).toBe(
			false
		);
	});
});
