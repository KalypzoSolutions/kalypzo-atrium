import { type Actions, fail } from '@sveltejs/kit';
import { t } from '$lib/i18n';
import { pruneProviderRoleGrants } from '$lib/server/core/auth/provider-roles';
import type { RoleMapping } from '$lib/server/core/auth/provider-schema';
import {
	type AuthProvidersConfig,
	authProvidersSchema,
	BUILTIN_PROVIDER_IDS,
	type BuiltinProviderId,
	builtinName,
	callbackUrl,
	OIDC_PREFIX,
	readProviderSettings,
	unreachableProviders,
	updateAuthProviders
} from '$lib/server/core/auth/providers';
import { assertCanGrantRoles } from '$lib/server/core/permissions/grants';
import { roleDirectory } from '$lib/server/core/permissions/roles';
import { requirePerm, toFail } from '../../_shared/server-utils';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requirePerm(locals, 'core.settings.view');
	const { config, secrets } = await readProviderSettings();
	const unreachable = unreachableProviders();
	return {
		canEdit: locals.ctx.permissions.has('core.auth.manage'),
		roles: await roleDirectory(locals.ctx, { all: true }),
		builtin: BUILTIN_PROVIDER_IDS.map((id) => {
			const b = config.builtin[id];
			return {
				id,
				name: builtinName(id),
				enabled: b?.enabled ?? false,
				clientId: b?.clientId ?? '',
				tenantId: b?.tenantId ?? '',
				issuer: b?.issuer ?? '',
				guildId: b?.guildId ?? '',
				roleMappings: b?.roleMappings ?? [],
				restrictToMappings: b?.restrictToMappings ?? false,
				allowSignUp: b?.allowSignUp ?? false,
				secretSet: !!secrets[id],
				callbackUrl: callbackUrl(id)
			};
		}),
		oidc: config.oidc.map((p) => ({
			...p,
			providerId: OIDC_PREFIX + p.id,
			secretSet: !!secrets[OIDC_PREFIX + p.id],
			unreachable: unreachable.has(OIDC_PREFIX + p.id),
			callbackUrl: callbackUrl(OIDC_PREFIX + p.id)
		}))
	};
};

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

/** Zuordnungen „Wert beim Anbieter → Rolle“ aus den Formularzeilen (leere Zeilen entfallen) */
function roleMappings(form: FormData): RoleMapping[] {
	const roles = form.getAll('mapRole').map(String);
	return form
		.getAll('mapValue')
		.map((v, i) => ({ value: String(v).trim(), roleId: roles[i] ?? '' }))
		.filter((m) => m.value && m.roleId);
}

/** Zugang: nur passende Zuordnung, Registrierung erlauben */
const access = (form: FormData) => ({
	restrictToMappings: form.get('restrictToMappings') === 'on',
	allowSignUp: form.get('allowSignUp') === 'on'
});

/** Prüfen und speichern; Zod-Fehler als 422 mit Meldung. `before`/`after`: Zuordnungen des Anbieters */
async function save(
	locals: App.Locals,
	next: AuthProvidersConfig,
	entered: Record<string, string | null>,
	mappings: { before?: RoleMapping[]; after?: RoleMapping[] } = {}
) {
	const parsed = authProvidersSchema.safeParse(next);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(422, {
			message: t('admin-settings.login.invalid', { field: issue?.path.join('.') ?? '' })
		});
	}
	try {
		// Neu zugeordnete Rollen: nur, wer deren Rechte selbst hat (keine Rechteausweitung über den Anbieter)
		const had = new Set((mappings.before ?? []).map((m) => m.roleId));
		await assertCanGrantRoles(
			locals.ctx,
			(mappings.after ?? []).map((m) => m.roleId).filter((id) => !had.has(id))
		);
		const { dropped } = await updateAuthProviders(locals.ctx, parsed.data, entered);
		await pruneProviderRoleGrants(parsed.data);
		return {
			success: true,
			message: dropped.length ? t('admin-settings.login.savedSecretDropped') : t('admin.form.saved')
		};
	} catch (e) {
		return toFail(e);
	}
}

/** Secret aus dem Formular: leer = unverändert, Haken „entfernen“ = löschen */
function enteredSecret(form: FormData, id: string): Record<string, string | null> {
	if (form.get('clearSecret') === 'on') return { [id]: null };
	const secret = text(form, 'clientSecret');
	return secret ? { [id]: secret } : {};
}

export const actions: Actions = {
	saveBuiltin: async ({ request, locals }) => {
		requirePerm(locals, 'core.auth.manage');
		const form = await request.formData();
		const id = text(form, 'id') as BuiltinProviderId;
		if (!BUILTIN_PROVIDER_IDS.includes(id)) return fail(400, { message: t('admin.form.failed') });
		const { config, secrets } = await readProviderSettings();
		const entry = {
			enabled: form.get('enabled') === 'on',
			clientId: text(form, 'clientId'),
			...(id === 'microsoft' ? { tenantId: text(form, 'tenantId') } : {}),
			...(id === 'gitlab' ? { issuer: text(form, 'issuer') } : {}),
			...(id === 'discord' ? { guildId: text(form, 'guildId') } : {}),
			roleMappings: roleMappings(form),
			...access(form)
		};
		const secret = enteredSecret(form, id);
		const hasSecret = id in secret ? secret[id] !== null : !!secrets[id];
		if (entry.enabled && (!entry.clientId || !hasSecret)) {
			return fail(422, { message: t('admin-settings.login.missingCredentials') });
		}
		return save(locals, { ...config, builtin: { ...config.builtin, [id]: entry } }, secret, {
			before: config.builtin[id]?.roleMappings,
			after: entry.roleMappings
		});
	},

	saveOidc: async ({ request, locals }) => {
		requirePerm(locals, 'core.auth.manage');
		const form = await request.formData();
		const { config } = await readProviderSettings();
		const existing = text(form, 'id');
		const id =
			existing ||
			`${
				text(form, 'name')
					.toLowerCase()
					.normalize('NFKD')
					.replace(/[^a-z0-9]+/g, '-')
					.replace(/^-+|-+$/g, '')
					.slice(0, 24) || 'oidc'
			}-${crypto.randomUUID().slice(0, 6)}`;
		if (existing && !config.oidc.some((p) => p.id === existing)) {
			return fail(404, { message: t('admin-settings.login.notFound') });
		}
		const scopes = text(form, 'scopes')
			.split(/[\s,]+/)
			.filter(Boolean);
		const entry = {
			id,
			name: text(form, 'name'),
			enabled: form.get('enabled') === 'on',
			discoveryUrl: text(form, 'discoveryUrl'),
			clientId: text(form, 'clientId'),
			scopes: scopes.length ? scopes : ['openid', 'email', 'profile'],
			icon: text(form, 'icon') || undefined,
			buttonLabel: text(form, 'buttonLabel') || undefined,
			groupsClaim: text(form, 'groupsClaim') || undefined,
			roleMappings: roleMappings(form),
			...access(form)
		};
		const oidc = existing
			? config.oidc.map((p) => (p.id === existing ? entry : p))
			: [...config.oidc, entry];
		return save(locals, { ...config, oidc }, enteredSecret(form, OIDC_PREFIX + id), {
			before: config.oidc.find((p) => p.id === existing)?.roleMappings,
			after: entry.roleMappings
		});
	},

	deleteOidc: async ({ request, locals }) => {
		requirePerm(locals, 'core.auth.manage');
		const id = text(await request.formData(), 'id');
		const { config } = await readProviderSettings();
		if (!config.oidc.some((p) => p.id === id)) {
			return fail(404, { message: t('admin-settings.login.notFound') });
		}
		return save(locals, { ...config, oidc: config.oidc.filter((p) => p.id !== id) }, {});
	}
};
