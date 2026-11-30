import { describe, expect, it } from 'bun:test';
import { claimValues, matchRoles, providerMappings } from '$lib/server/core/auth/provider-roles';
import { buildProviders } from '$lib/server/core/auth/provider-schema';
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
});
