import { describe, expect, it } from 'bun:test';
import {
	claimValues,
	matchRoles,
	providerAccessAllowed,
	providerMappings
} from '$lib/server/core/auth/provider-roles';
import { buildProviders, signUpAllowed } from '$lib/server/core/auth/provider-schema';
import { grantActive } from '$lib/server/core/permissions/grants';

describe('Rollen aus Anmelde-Anbietern', () => {
	it('liest Claims auch verschachtelt, einzeln oder als Liste', () => {
		const c = { groups: ['a', 'b', 3, null], realm_access: { roles: ['admin'] }, one: 'x' };
		expect(claimValues(c, 'groups')).toEqual(['a', 'b', '3']);
		expect(claimValues(c, 'realm_access.roles')).toEqual(['admin']);
		expect(claimValues(c, 'one')).toEqual(['x']);
		expect(claimValues(c, 'missing.deep')).toEqual([]);
	});

	it('ordnet ohne Groß-/Kleinschreibung zu, ohne doppelte Rollen', () => {
		const maps = [
			{ value: 'Org/Vorstand', roleId: 'r1' },
			{ value: 'org', roleId: 'r1' },
			{ value: 'other', roleId: 'r2' }
		];
		expect(matchRoles(['org/vorstand', 'ORG'], maps)).toEqual(['r1']);
		expect(matchRoles([], maps)).toEqual([]);
	});

	it('nur aktive Anbieter verleihen; Scopes nur mit Zuordnung', () => {
		const maps = [{ value: '1', roleId: 'r' }];
		const cfg = {
			builtin: {
				discord: { enabled: true, clientId: 'x', guildId: '12345', roleMappings: maps },
				github: { enabled: false, clientId: 'y', roleMappings: maps }
			},
			oidc: []
		};
		expect(providerMappings(cfg, 'discord')).toEqual(maps);
		expect(providerMappings(cfg, 'github')).toEqual([]);
		expect(providerMappings(cfg, 'oidc-gone')).toEqual([]);
		const r = buildProviders(cfg, { discord: 's', github: 's' });
		expect(r.social.discord?.scope).toEqual(['guilds.members.read']);
	});

	it('Anbieter-Verleihungen gelten unabhängig vom Modulstatus', () => {
		expect(grantActive('auth:discord', new Set())).toBe(true);
		expect(grantActive('offices', new Set())).toBe(false);
		expect(grantActive('offices', new Set(['offices']))).toBe(true);
	});

	it('Registrierung bei festen Anbietern nur mit Einschränkung und Zuordnung', () => {
		const maps = [{ value: '12345', roleId: 'r' }];
		expect(signUpAllowed({ allowSignUp: true }, false)).toBe(false);
		expect(signUpAllowed({ allowSignUp: true, restrictToMappings: true }, false)).toBe(false);
		expect(
			signUpAllowed({ allowSignUp: true, restrictToMappings: true, roleMappings: maps }, false)
		).toBe(true);
		expect(signUpAllowed({ allowSignUp: true }, true)).toBe(true);
		const cfg = {
			builtin: {
				discord: {
					enabled: true,
					clientId: 'x',
					guildId: '12345',
					roleMappings: maps,
					restrictToMappings: true,
					allowSignUp: true
				}
			},
			oidc: []
		};
		expect(buildProviders(cfg, { discord: 's' }).social.discord).toMatchObject({
			disableSignUp: false,
			disableImplicitSignUp: false
		});
	});

	it('lässt mit Einschränkung nur passende Discord-Mitglieder herein', async () => {
		const cfg = (restrictToMappings: boolean) => ({
			builtin: {
				discord: {
					enabled: true,
					clientId: 'x',
					guildId: '12345',
					roleMappings: [{ value: '777', roleId: 'r' }],
					restrictToMappings
				}
			},
			oidc: []
		});
		const realFetch = globalThis.fetch;
		let member: { status: number; roles: string[] } = { status: 200, roles: ['777'] };
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ roles: member.roles }), {
				status: member.status
			})) as unknown as typeof fetch;
		try {
			const tokens = { accessToken: 't' };
			expect(await providerAccessAllowed(cfg(false), 'discord', tokens)).toBe(true);
			expect(await providerAccessAllowed(cfg(true), 'discord', tokens)).toBe(true);
			member = { status: 200, roles: ['other'] };
			expect(await providerAccessAllowed(cfg(true), 'discord', tokens)).toBe(false);
			member = { status: 404, roles: [] };
			expect(await providerAccessAllowed(cfg(true), 'discord', tokens)).toBe(false);
			member = { status: 500, roles: [] };
			expect(await providerAccessAllowed(cfg(true), 'discord', tokens)).toBe(false);
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});
