import { fail } from '@sveltejs/kit';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import QRCode from 'qrcode';
import { z } from 'zod';
import { resolveTheme, THEME_PRESETS } from '$lib/appearance/presets';
import { FAVORITES_MAX, THEMES_MAX, userThemeSchema } from '$lib/appearance/schema';
import { t } from '$lib/i18n';
import { logAudit } from '$lib/server/core/audit/service';
import { getAuth } from '$lib/server/core/auth';
import { clearMustChangePassword } from '$lib/server/core/auth/admin/password';
import { type AuthLimitKind, limitAuthAction } from '$lib/server/core/auth/auth-limits';
import { clientAddress, withClientIp } from '$lib/server/core/auth/client-ip';
import { maskEmail } from '$lib/server/core/auth/mask-email';
import {
	AVATAR_MAX_BYTES,
	removeOwnAvatar,
	requestEmailChange,
	setOwnAvatar,
	updateOwnName
} from '$lib/server/core/auth/profile';
import { dropProviderRoleGrants } from '$lib/server/core/auth/provider-roles';
import { currentProviders } from '$lib/server/core/auth/providers';
import { getDb, schema } from '$lib/server/core/database/client';
import { isCoreError } from '$lib/server/core/errors';
import { invalidateUserLocale, userLocale } from '$lib/server/core/i18n/locale';
import { navigationFor } from '$lib/server/core/modules/service';
import { enabledModuleIds } from '$lib/server/core/modules/state';
import { roleIdsForUser } from '$lib/server/core/permissions/roles';
import { setSetting } from '$lib/server/core/settings/service';
import { loadUserPrefs, resolveStartPage } from '$lib/server/core/settings/user-prefs';
import { authErrorMessage } from '../../login/auth-error';
import { setLocaleCookie } from '../../login/locale-cookie';
import type { Actions, PageServerLoad } from './$types';

/**
 * Aktive Sitzungen des Benutzers direkt aus der Datenbank. `api.listSessions` verlangt eine
 * *frische* Sitzung (`freshAge`, Standard 1 Tag) und wirft sonst „Session is not fresh“ – die
 * Seite würde für jede ältere Anmeldung mit 500 abbrechen.
 */
function listOwnSessions(userId: string) {
	return getDb()
		.select({
			id: schema.session.id,
			token: schema.session.token,
			ipAddress: schema.session.ipAddress,
			userAgent: schema.session.userAgent,
			createdAt: schema.session.createdAt,
			expiresAt: schema.session.expiresAt
		})
		.from(schema.session)
		.where(and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date())))
		.orderBy(desc(schema.session.createdAt));
}

export const load: PageServerLoad = async ({ locals }) => {
	const userId = locals.user!.id;
	const canApiKeys = locals.ctx.permissions.has('core.api.manage');
	const [sessions, prefs, nav, enabled, [dbUser], roles, apiKeys, locale, accounts] =
		await Promise.all([
			listOwnSessions(userId),
			loadUserPrefs(userId),
			navigationFor(locals.ctx),
			enabledModuleIds(),
			getDb()
				.select({
					createdAt: schema.user.createdAt,
					emailVerified: schema.user.emailVerified,
					mustChangePassword: schema.user.mustChangePassword
				})
				.from(schema.user)
				.where(eq(schema.user.id, userId)),
			// Manuelle Rollen plus von Modulen verliehene (z. B. über Ämter)
			roleIdsForUser(userId).then((ids) =>
				ids.length
					? getDb()
							.select({ name: schema.role.name })
							.from(schema.role)
							.where(inArray(schema.role.id, ids))
							.orderBy(schema.role.name)
					: []
			),
			canApiKeys
				? getDb()
						.select({
							name: schema.apiKey.name,
							prefix: schema.apiKey.prefix,
							lastUsedAt: schema.apiKey.lastUsedAt
						})
						.from(schema.apiKey)
						.where(and(eq(schema.apiKey.ownerId, userId), isNull(schema.apiKey.revokedAt)))
						.orderBy(desc(schema.apiKey.createdAt))
						.limit(3)
				: Promise.resolve([]),
			userLocale(userId),
			getDb()
				.select({ providerId: schema.account.providerId, createdAt: schema.account.createdAt })
				.from(schema.account)
				.where(eq(schema.account.userId, userId))
		]);
	const providers = currentProviders().buttons;
	const startPage = resolveStartPage(
		prefs.startPage,
		nav.map((n) => n.path)
	);
	const userPrefs = {
		theme: prefs.theme,
		pageSize: prefs.pageSize,
		accentColor: prefs.accentColor,
		density: prefs.density,
		startPage,
		/** Eigene Sprache (`''` = wie das System) */
		locale: locale ?? ''
	};
	const themes = {
		own: prefs.themes,
		presets: THEME_PRESETS,
		activeId: prefs.activeThemeId,
		favorites: prefs.favorites.map((f) => f.id)
	};
	return {
		profile: locals.user!,
		createdAt: dbUser?.createdAt ?? null,
		emailVerified: dbUser?.emailVerified ?? false,
		/** Passwort von der Verwaltung gesetzt: erst ändern (Hinweis im Reiter Sicherheit) */
		mustChangePassword: (dbUser?.mustChangePassword ?? false) && !locals.impersonation,
		/** Konto-Sicherheit ist gesperrt, während die Verwaltung als diese Person handelt */
		impersonating: !!locals.impersonation,
		roles: roles.map((r) => r.name),
		// Session-Tokens verlassen den Server nie; Widerruf erfolgt über die Session-ID
		sessions: sessions.map((s) => ({
			id: s.id,
			current: s.id === locals.sessionId,
			ipAddress: s.ipAddress ?? null,
			userAgent: s.userAgent ?? null,
			createdAt: s.createdAt,
			expiresAt: s.expiresAt
		})),
		/** Anmeldung über externe Anbieter: aktive Anbieter und verbundene Konten */
		hasPassword: accounts.some((a) => a.providerId === 'credential'),
		linkedAccounts: accounts
			.filter((a) => a.providerId !== 'credential')
			.map((a) => ({
				providerId: a.providerId,
				name: providers.find((p) => p.id === a.providerId)?.name ?? a.providerId,
				icon: providers.find((p) => p.id === a.providerId)?.icon,
				createdAt: a.createdAt
			})),
		providers,
		/** Eigene, nicht widerrufene API-Keys (höchstens 3; leer ohne Recht `core.api.manage`) */
		apiKeys,
		/** Einstellungen (Alias `settings` für ältere Aufrufer) */
		userPrefs,
		settings: userPrefs,
		/** Persönliche Themes, Vorschläge und aktive Auswahl */
		themes,
		/** Auswahl für die Startseite: Dashboard, Profil und Modul-Navigation (nach Rechten) */
		startPageOptions: [
			{ value: '/dashboard', label: t('profile.startPage.dashboard') },
			{ value: '/profile', label: t('profile.startPage.profile') },
			...nav.map((n) => ({ value: n.path, label: n.label }))
		],
		/** IDs aktiver Module (für `profileSections` in `+page.ts`) */
		activeModules: [...enabled].sort(),
		permissions: [...locals.ctx.permissions].sort()
	};
};

/** Funktion statt Konstante: die Meldung folgt der Sprache des Requests */
const passwordSchema = () => z.string().min(12, t('profile.errors.passwordTooShort')).max(128);

const THEME_COOKIE_AGE = 60 * 60 * 24 * 365;

/**
 * Passwort-/2FA-Actions je IP und je Konto begrenzen (gleiche Werte wie die Better-Auth-Regeln, die
 * hier nicht greifen). Liefert die Header mit gesetzter Client-IP oder `null` bei Überschreitung.
 */
function limitedHeaders(
	event: { request: Request; locals: App.Locals; getClientAddress(): string },
	kind: AuthLimitKind
): Headers | null {
	const ip = clientAddress(event);
	if (!limitAuthAction(kind, { ip, target: event.locals.user?.id ?? null }).allowed) return null;
	return withClientIp(event.request.headers, ip);
}

/**
 * Während „Als Person handeln“ gehören Better-Auth-Aufrufe mit den Request-Headern zur Sitzung der **Admin-Person**:
 * Passwort, 2FA und Sitzungen bleiben deshalb gesperrt (sonst träfe die Änderung das Admin-Konto).
 */
function impersonationBlock(locals: App.Locals, section: string) {
	return locals.impersonation
		? fail(403, { section, error: t('admin-users.server.blockedWhileImpersonating') })
		: null;
}

export const actions: Actions = {
	changePassword: async (event) => {
		const blocked = impersonationBlock(event.locals, 'password');
		if (blocked) return blocked;
		const f = await event.request.formData();
		const current = String(f.get('currentPassword') ?? '');
		const next = String(f.get('newPassword') ?? '');
		if (next !== String(f.get('confirm') ?? '')) {
			return fail(400, { section: 'password', error: t('profile.errors.passwordMismatch') });
		}
		const p = passwordSchema().safeParse(next);
		if (!p.success) return fail(400, { section: 'password', error: p.error.issues[0]?.message });
		const headers = limitedHeaders(event, 'changePassword');
		if (!headers) return fail(429, { section: 'password', error: t('profile.errors.tooMany') });
		try {
			await getAuth().api.changePassword({
				body: {
					currentPassword: current,
					newPassword: next,
					revokeOtherSessions: f.get('revokeOthers') === 'on'
				},
				headers
			});
		} catch (e) {
			return fail(400, {
				section: 'password',
				error: authErrorMessage(e, t('profile.errors.passwordChangeFailed'))
			});
		}
		// Von der Verwaltung gesetztes Passwort ist damit ersetzt
		await clearMustChangePassword(event.locals.user!.id);
		return { section: 'password', success: t('profile.success.passwordChanged') };
	},

	enable2fa: async (event) => {
		const blocked = impersonationBlock(event.locals, '2fa');
		if (blocked) return blocked;
		const f = await event.request.formData();
		const headers = limitedHeaders(event, 'enableTwoFactor');
		if (!headers) return fail(429, { section: '2fa', error: t('profile.errors.tooMany') });
		try {
			const res = await getAuth().api.enableTwoFactor({
				body: { password: String(f.get('password') ?? ''), method: 'totp' },
				headers
			});
			if (!('totpURI' in res)) {
				return fail(400, { section: '2fa', error: t('profile.errors.enableFailed') });
			}
			return {
				section: '2fa',
				setup: {
					qr: await QRCode.toDataURL(res.totpURI, { margin: 1, width: 200 }),
					backupCodes: res.backupCodes as string[]
				}
			};
		} catch (e) {
			return fail(400, {
				section: '2fa',
				error: authErrorMessage(e, t('profile.errors.enableFailed'))
			});
		}
	},

	verify2fa: async (event) => {
		const blocked = impersonationBlock(event.locals, '2fa');
		if (blocked) return blocked;
		const f = await event.request.formData();
		const headers = limitedHeaders(event, 'verifyTotp');
		if (!headers) return fail(429, { section: '2fa', error: t('profile.errors.tooMany') });
		try {
			await getAuth().api.verifyTOTP({
				body: { code: String(f.get('code') ?? '').replace(/\s+/g, '') },
				headers
			});
		} catch (e) {
			return fail(400, {
				section: '2fa',
				error: authErrorMessage(e, t('profile.errors.codeInvalid'))
			});
		}
		return { section: '2fa', success: t('profile.success.twoFactorEnabled') };
	},

	disable2fa: async (event) => {
		const blocked = impersonationBlock(event.locals, '2fa');
		if (blocked) return blocked;
		const f = await event.request.formData();
		const headers = limitedHeaders(event, 'disableTwoFactor');
		if (!headers) return fail(429, { section: '2fa', error: t('profile.errors.tooMany') });
		try {
			await getAuth().api.disableTwoFactor({
				body: { password: String(f.get('password') ?? '') },
				headers
			});
		} catch (e) {
			return fail(400, {
				section: '2fa',
				error: authErrorMessage(e, t('profile.errors.disableFailed'))
			});
		}
		return { section: '2fa', success: t('profile.success.twoFactorDisabled') };
	},

	revokeSession: async ({ request, locals }) => {
		const blocked = impersonationBlock(locals, 'sessions');
		if (blocked) return blocked;
		const f = await request.formData();
		const id = String(f.get('id') ?? '');
		const auth = getAuth();
		const sessions = await listOwnSessions(locals.user!.id);
		const target = sessions.find((s) => s.id === id);
		if (!target || id === locals.sessionId) {
			return fail(400, { section: 'sessions', error: t('profile.errors.sessionNotFound') });
		}
		await auth.api.revokeSession({ body: { token: target.token }, headers: request.headers });
		return { section: 'sessions', success: t('profile.success.sessionRevoked') };
	},

	/** Externes Konto verbinden: Weiterleitung zum Anbieter macht der Browser (`ssoUrl`, CSP form-action) */
	linkProvider: async ({ request, locals }) => {
		const blocked = impersonationBlock(locals, 'accounts');
		if (blocked) return blocked;
		const provider = String((await request.formData()).get('provider') ?? '');
		if (!currentProviders().buttons.some((b) => b.id === provider)) {
			return fail(400, { section: 'accounts', error: t('profile.errors.providerUnknown') });
		}
		try {
			const res = await getAuth().api.linkSocialAccount({
				body: {
					provider: provider as 'google',
					callbackURL: '/profile?tab=security',
					errorCallbackURL: '/profile?tab=security&linkError=1',
					disableRedirect: true
				},
				headers: request.headers
			});
			return { section: 'accounts', ssoUrl: res.url };
		} catch (e) {
			return fail(400, {
				section: 'accounts',
				error: authErrorMessage(e, t('profile.errors.providerLinkFailed'))
			});
		}
	},

	unlinkProvider: async ({ request, locals }) => {
		const blocked = impersonationBlock(locals, 'accounts');
		if (blocked) return blocked;
		const providerId = String((await request.formData()).get('providerId') ?? '');
		const user = locals.user!;
		const accounts = await getDb()
			.select({ id: schema.account.id, providerId: schema.account.providerId })
			.from(schema.account)
			.where(eq(schema.account.userId, user.id));
		const account = accounts.find((a) => a.providerId === providerId);
		if (providerId === 'credential' || !account) {
			return fail(400, { section: 'accounts', error: t('profile.errors.providerUnknown') });
		}
		// Ohne Passwort und ohne weiteren Anbieter wäre keine Anmeldung mehr möglich
		if (accounts.length < 2) {
			return fail(400, { section: 'accounts', error: t('profile.errors.providerLastLogin') });
		}
		try {
			await getAuth().api.unlinkAccount({
				body: { accountId: account.id },
				headers: request.headers
			});
		} catch (e) {
			return fail(400, {
				section: 'accounts',
				error: authErrorMessage(e, t('profile.errors.providerUnlinkFailed'))
			});
		}
		await dropProviderRoleGrants(user.id, providerId);
		await logAudit({
			action: 'core.auth.provider_unlinked',
			actor: { type: 'user', id: user.id, name: maskEmail(user.email) },
			target: user.id,
			ip: locals.ctx.ip,
			metadata: { provider: providerId }
		});
		return { section: 'accounts', success: t('profile.success.providerUnlinked') };
	},

	revokeOtherSessions: async ({ request, locals }) => {
		const blocked = impersonationBlock(locals, 'sessions');
		if (blocked) return blocked;
		try {
			await getAuth().api.revokeOtherSessions({ headers: request.headers });
		} catch (e) {
			return fail(400, {
				section: 'sessions',
				error: authErrorMessage(e, t('profile.errors.sessionsRevokeFailed'))
			});
		}
		return { section: 'sessions', success: t('profile.success.otherSessionsRevoked') };
	},

	saveSettings: async ({ request, locals, cookies, url }) => {
		const f = await request.formData();
		try {
			// Nur mitgesendete Felder werden gespeichert (jede Karte sendet ihre eigenen)
			if (f.has('theme')) {
				const theme = String(f.get('theme'));
				await setSetting(locals.ctx, 'core.user.theme', theme);
				cookies.set('theme', theme, {
					path: '/',
					maxAge: THEME_COOKIE_AGE,
					sameSite: 'lax',
					httpOnly: false,
					secure: url.protocol === 'https:'
				});
			}
			if (f.has('pageSize')) {
				await setSetting(locals.ctx, 'core.user.pageSize', Number(f.get('pageSize')));
			}
			if (f.has('accentColor')) {
				await setSetting(locals.ctx, 'core.user.accentColor', String(f.get('accentColor')));
			}
			if (f.has('density')) {
				await setSetting(locals.ctx, 'core.user.density', String(f.get('density')));
			}
			if (f.has('startPage')) {
				// Nur erlaubte Seiten (Dashboard, Profil, Modul-Navigation); sonst Dashboard
				const nav = await navigationFor(locals.ctx);
				const page = resolveStartPage(
					String(f.get('startPage')),
					nav.map((n) => n.path)
				);
				await setSetting(locals.ctx, 'core.user.startPage', page);
			}
			if (f.has('locale')) {
				// '' = wie das System; zusätzlich Cookie, damit auch Login/öffentliche Seiten passen
				const raw = String(f.get('locale'));
				const locale = raw === 'de' || raw === 'en' ? raw : '';
				await setSetting(locals.ctx, 'core.user.locale', locale);
				// `setSettings` leert den Cache schon; hier zusätzlich für den eigenen Request
				invalidateUserLocale(locals.user!.id);
				setLocaleCookie(cookies, locale, url.protocol === 'https:');
			}
		} catch (e) {
			return fail(400, {
				section: 'settings',
				error: isCoreError(e) ? e.message : t('profile.errors.settingsSaveFailed')
			});
		}
		return { section: 'settings', success: t('profile.success.settingsSaved') };
	},

	saveTheme: async ({ request, locals }) => {
		const f = await request.formData();
		let raw: unknown = null;
		try {
			raw = JSON.parse(String(f.get('theme') ?? ''));
		} catch {
			// unten als ungültig gemeldet
		}
		const parsed = userThemeSchema.safeParse(raw);
		if (!parsed.success) {
			return fail(400, {
				section: 'themes',
				error: parsed.error.issues[0]?.message ?? t('profile.errors.invalidThemeData')
			});
		}
		const theme = parsed.data;
		const prefs = await loadUserPrefs(locals.user!.id);
		const exists = prefs.themes.some((t) => t.id === theme.id);
		if (!exists && prefs.themes.length >= THEMES_MAX) {
			return fail(400, {
				section: 'themes',
				error: t('profile.errors.themesMax', { max: THEMES_MAX })
			});
		}
		const list = exists
			? prefs.themes.map((t) => (t.id === theme.id ? theme : t))
			: [...prefs.themes, theme];
		try {
			await setSetting(locals.ctx, 'core.user.themes', list);
			// Neue Themes landen direkt in der Schnellwahl der Kopfzeile (solange Platz ist)
			const favs = prefs.favorites.map((t) => t.id);
			if (!exists && favs.length < FAVORITES_MAX) {
				await setSetting(locals.ctx, 'core.user.themeFavorites', [...favs, theme.id]);
			}
			if (f.get('activate') === '1') {
				await setSetting(locals.ctx, 'core.user.activeTheme', theme.id);
			}
		} catch (e) {
			return fail(400, {
				section: 'themes',
				error: isCoreError(e) ? e.message : t('profile.errors.themeSaveFailed')
			});
		}
		return {
			section: 'themes',
			success: t('profile.success.themeSaved', { name: theme.name }),
			id: theme.id
		};
	},

	deleteTheme: async ({ request, locals }) => {
		const id = String((await request.formData()).get('id') ?? '');
		const prefs = await loadUserPrefs(locals.user!.id);
		const theme = prefs.themes.find((t) => t.id === id);
		if (!theme) return fail(404, { section: 'themes', error: t('profile.errors.themeNotFound') });
		try {
			await setSetting(
				locals.ctx,
				'core.user.themes',
				prefs.themes.filter((t) => t.id !== id)
			);
			if (prefs.activeThemeId === id) await setSetting(locals.ctx, 'core.user.activeTheme', '');
			if (prefs.favorites.some((t) => t.id === id)) {
				await setSetting(
					locals.ctx,
					'core.user.themeFavorites',
					prefs.favorites.filter((t) => t.id !== id).map((t) => t.id)
				);
			}
		} catch (e) {
			return fail(400, {
				section: 'themes',
				error: isCoreError(e) ? e.message : t('profile.errors.themeDeleteFailed')
			});
		}
		return { section: 'themes', success: t('profile.success.themeDeleted', { name: theme.name }) };
	},

	toggleFavorite: async ({ request, locals }) => {
		const f = await request.formData();
		const id = String(f.get('id') ?? '');
		const on = f.get('on') === '1';
		const prefs = await loadUserPrefs(locals.user!.id);
		if (!id || !resolveTheme(id, prefs.themes)) {
			return fail(400, { section: 'themes', error: t('profile.errors.unknownThemeDot') });
		}
		const current = prefs.favorites.map((t) => t.id).filter((x) => x !== id);
		if (on && current.length >= FAVORITES_MAX) {
			return fail(400, {
				section: 'themes',
				error: t('profile.errors.favoritesMax', { max: FAVORITES_MAX })
			});
		}
		try {
			await setSetting(locals.ctx, 'core.user.themeFavorites', on ? [...current, id] : current);
		} catch (e) {
			return fail(400, {
				section: 'themes',
				error: isCoreError(e) ? e.message : t('profile.errors.favoriteSaveFailed')
			});
		}
		return { section: 'themes' };
	},

	activateTheme: async ({ request, locals }) => {
		const id = String((await request.formData()).get('id') ?? '');
		const prefs = await loadUserPrefs(locals.user!.id);
		if (id && !resolveTheme(id, prefs.themes)) {
			return fail(400, { section: 'themes', error: t('profile.errors.unknownThemeDot') });
		}
		try {
			await setSetting(locals.ctx, 'core.user.activeTheme', id);
		} catch (e) {
			return fail(400, {
				section: 'themes',
				error: isCoreError(e) ? e.message : t('profile.errors.themeActivateFailed')
			});
		}
		return { section: 'themes' };
	},

	updateName: async ({ request, locals }) => {
		const f = await request.formData();
		try {
			await updateOwnName(locals.ctx, String(f.get('name') ?? ''));
		} catch (e) {
			return fail(400, {
				section: 'account',
				error: isCoreError(e) ? e.message : t('profile.errors.nameSaveFailed')
			});
		}
		return { section: 'account', success: t('profile.success.nameSaved') };
	},

	changeEmail: async ({ request, locals }) => {
		const blocked = impersonationBlock(locals, 'email');
		if (blocked) return blocked;
		const f = await request.formData();
		const parsed = z
			.object({
				newEmail: z
					.string()
					.trim()
					.toLowerCase()
					.max(255)
					.pipe(z.email(t('profile.errors.invalidEmail'))),
				password: z.string().min(1, t('profile.errors.passwordRequired')).max(128)
			})
			.safeParse({ newEmail: f.get('newEmail'), password: f.get('password') });
		if (!parsed.success) {
			return fail(400, { section: 'email', error: parsed.error.issues[0]?.message });
		}
		try {
			await requestEmailChange(locals.ctx, request.headers, parsed.data);
		} catch (e) {
			return fail(400, {
				section: 'email',
				error: isCoreError(e)
					? e.message
					: authErrorMessage(e, t('profile.errors.emailChangeFailed'))
			});
		}
		// Neutrale Antwort: unabhängig davon, ob die Adresse bereits vergeben ist
		return {
			section: 'email',
			success: t('profile.success.emailChangeRequested')
		};
	},

	setAvatar: async ({ request, locals }) => {
		const f = await request.formData();
		const file = f.get('avatar');
		if (!(file instanceof File) || file.size === 0) {
			return fail(400, { section: 'avatar', error: t('profile.errors.avatarRequired') });
		}
		// Größe vor dem Einlesen prüfen (kein Puffern überlanger Uploads)
		if (file.size > AVATAR_MAX_BYTES) {
			return fail(413, { section: 'avatar', error: t('profile.errors.avatarTooLarge') });
		}
		try {
			await setOwnAvatar(locals.ctx, {
				data: new Uint8Array(await file.arrayBuffer()),
				contentType: file.type
			});
		} catch (e) {
			return fail(isCoreError(e) ? e.status : 400, {
				section: 'avatar',
				error: isCoreError(e) ? e.message : t('profile.errors.avatarSaveFailed')
			});
		}
		return { section: 'avatar', success: t('profile.success.avatarSaved') };
	},

	removeAvatar: async ({ locals }) => {
		try {
			await removeOwnAvatar(locals.ctx);
		} catch (e) {
			return fail(400, {
				section: 'avatar',
				error: isCoreError(e) ? e.message : t('profile.errors.avatarRemoveFailed')
			});
		}
		return { section: 'avatar', success: t('profile.success.avatarRemoved') };
	}
};
