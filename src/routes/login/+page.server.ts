import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { t } from '$lib/i18n';
import { getAuth } from '$lib/server/core/auth';
import { limitAuthAction } from '$lib/server/core/auth/auth-limits';
import { clientAddress, withClientIp } from '$lib/server/core/auth/client-ip';
import { currentProviders } from '$lib/server/core/auth/providers';
import { getSettings } from '$lib/server/core/settings/service';
import type { Actions, PageServerLoad } from './$types';
import { authErrorMessage, safeRedirect } from './auth-error';
import { setLocaleCookie } from './locale-cookie';

/** Ohne `redirectTo` geht es auf `/` (leitet auf die persönliche Startseite). */
function target(url: URL): string {
	const r = url.searchParams.get('redirectTo');
	return r ? safeRedirect(r) : '/';
}

/** Fehlercodes von Better Auth nach dem Rückruf eines Anbieters (`/login?error=…`) → Meldung */
function providerError(code: string | null): string | null {
	if (!code) return null;
	if (code === 'signup_disabled') return t('login.errors.providerNoAccount');
	if (code === 'provider_access_denied') return t('login.errors.providerAccessDenied');
	if (code === 'account_not_linked') return t('login.errors.providerNotLinked');
	// Wartungsmodus sperrt das Anlegen der Session (`session.create.before`), Better Auth leitet mit dem Code zurück
	if (code === 'MAINTENANCE') return t('login.errors.maintenance');
	return t('login.errors.providerFailed');
}

export const load: PageServerLoad = async ({ locals, url }) => {
	if (locals.user) throw redirect(303, target(url));
	// Rechtliche Links für die Fußzeile (Issue #28)
	const legal = await getSettings(['core.legal.privacyUrl', 'core.legal.imprintUrl']);
	const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
	return {
		redirectTo: safeRedirect(url.searchParams.get('redirectTo')),
		providers: currentProviders().buttons,
		// Nach dem Anbieter-Login mit aktiver 2FA (Hook in `core/auth`): Code-Schritt
		twoFactor: url.searchParams.get('twoFactor') === '1',
		providerError: providerError(url.searchParams.get('error')),
		legal: {
			privacyUrl: text(legal['core.legal.privacyUrl']),
			imprintUrl: text(legal['core.legal.imprintUrl'])
		}
	};
};

const credentials = z.object({
	email: z.string().trim().email().max(255),
	password: z.string().min(1).max(128)
});

/** Kennung der laufenden 2FA-Anmeldung (signiertes Cookie von Better Auth) als Ziel fürs Limit. */
function twoFactorCookie(headers: Headers): string | null {
	const m = /(?:^|;\s*)(?:__Secure-)?better-auth\.two_factor=([^;]+)/.exec(
		headers.get('cookie') ?? ''
	);
	return m?.[1]?.slice(0, 200) ?? null;
}

export const actions: Actions = {
	login: async (event) => {
		const { request, url } = event;
		const form = await request.formData();
		const parsed = credentials.safeParse({
			email: form.get('email'),
			password: form.get('password')
		});
		const email = String(form.get('email') ?? '');
		if (!parsed.success) return fail(400, { error: t('login.errors.missingCredentials'), email });
		// Form-Actions umgehen den Limiter von Better Auth: gleiche Werte je IP (Sperre je
		// E-Mail+IP und die globale Kontosperre prüft der Better-Auth-Hook)
		const ip = clientAddress(event);
		if (!limitAuthAction('signIn', { ip }).allowed) {
			return fail(429, { error: t('login.errors.tooMany'), email });
		}
		try {
			const res = await getAuth().api.signInEmail({
				body: parsed.data,
				headers: withClientIp(request.headers, ip)
			});
			if (res && 'twoFactorRedirect' in res && res.twoFactorRedirect) {
				return { twoFactor: true, email };
			}
		} catch (e) {
			return fail(400, { error: authErrorMessage(e, t('login.errors.loginFailed')), email });
		}
		throw redirect(303, target(url));
	},

	/**
	 * Anmeldung über einen externen Anbieter starten. Die Weiterleitung zum Anbieter macht der Browser selbst
	 * (`ssoUrl`), weil die CSP `form-action 'self'` eine Weiterleitung nach einem Formular-POST sperrt.
	 */
	sso: async (event) => {
		const { request, url } = event;
		const provider = String((await request.formData()).get('provider') ?? '');
		if (!currentProviders().buttons.some((b) => b.id === provider)) {
			return fail(400, { error: t('login.errors.providerFailed') });
		}
		const ip = clientAddress(event);
		if (!limitAuthAction('signIn', { ip }).allowed) {
			return fail(429, { error: t('login.errors.tooMany') });
		}
		try {
			const res = await getAuth().api.signInSocial({
				body: {
					// Eigene OIDC-Anbieter sind zur Laufzeit registriert (Typ kennt nur die festen)
					provider: provider as 'google',
					callbackURL: target(url),
					errorCallbackURL: '/login',
					disableRedirect: true
				},
				headers: withClientIp(request.headers, ip)
			});
			if (!res?.url) return fail(502, { error: t('login.errors.providerFailed') });
			return { ssoUrl: res.url };
		} catch (e) {
			return fail(400, { error: authErrorMessage(e, t('login.errors.providerFailed')) });
		}
	},

	verify: async (event) => {
		const { request, url } = event;
		const form = await request.formData();
		const code = String(form.get('code') ?? '').replace(/\s+/g, '');
		if (!/^\d{6}$/.test(code)) {
			return fail(400, { twoFactor: true, error: t('login.errors.codeRequired') });
		}
		const ip = clientAddress(event);
		const limited = limitAuthAction('verifyTotp', {
			ip,
			target: twoFactorCookie(request.headers)
		});
		if (!limited.allowed) return fail(429, { twoFactor: true, error: t('login.errors.tooMany') });
		try {
			await getAuth().api.verifyTOTP({
				body: { code },
				headers: withClientIp(request.headers, ip)
			});
		} catch (e) {
			return fail(400, {
				twoFactor: true,
				error: authErrorMessage(e, t('login.errors.codeInvalid'))
			});
		}
		throw redirect(303, target(url));
	},

	/**
	 * Sprache wählen (Fußzeile, ohne Konto): nur Cookie `locale`. Form-Action → Origin-Prüfung von SvelteKit.
	 */
	locale: async ({ request, cookies, url }) => {
		const form = await request.formData();
		setLocaleCookie(cookies, form.get('locale'), url.protocol === 'https:');
		const r = url.searchParams.get('redirectTo');
		throw redirect(303, r ? `/login?redirectTo=${encodeURIComponent(safeRedirect(r))}` : '/login');
	}
};
