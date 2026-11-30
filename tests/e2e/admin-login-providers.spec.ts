import { expect, type Page, test } from '@playwright/test';

// Einstellungen → Anmeldung: Anbieter aktivieren → Knopf auf der Login-Seite → Start leitet zum Anbieter.

const ADMIN = { email: 'admin@example.test', password: 'e2e-admin-password-1' };

async function login(page: Page) {
	await page.goto('/login');
	await page.getByLabel('E-Mail').fill(ADMIN.email);
	await page.getByLabel('Passwort').fill(ADMIN.password);
	await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
	await page.waitForURL(/\/dashboard/);
}

test.describe.configure({ mode: 'serial' });

test('GitHub aktivieren, auf der Login-Seite anbieten und wieder ausschalten', async ({
	page,
	browser
}) => {
	await login(page);
	await page.goto('/admin/settings/login');
	await expect(page.getByRole('heading', { name: 'Anbieter', exact: true })).toBeVisible();
	const card = page.locator('form').filter({ has: page.locator('input[value="github"]') });
	await expect(card.getByText('/api/auth/callback/github')).toBeVisible();

	// Ohne Secret nicht aktivierbar
	await card.getByRole('switch').click();
	await card.getByLabel('Client-ID').fill('e2e-client');
	await card.getByRole('button', { name: 'Speichern' }).click();
	await expect(
		page.getByText('Zum Aktivieren braucht es Client-ID und Client-Secret.')
	).toBeVisible();

	await card.getByLabel('Client-Secret').fill('e2e-secret');
	await card.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByText('Gespeichert', { exact: true }).first()).toBeVisible();
	await expect(card.getByText('Gespeichert. Leer lassen, um es zu behalten.')).toBeVisible();

	// Neuer, nicht angemeldeter Browser: Knopf da, Klick führt zu GitHub
	const guest = await browser.newPage();
	await guest.route('https://github.com/**', (route) =>
		route.fulfill({ status: 200, body: 'github' })
	);
	await guest.goto('/login');
	const button = guest.getByRole('button', { name: 'Weiter mit GitHub' });
	await expect(button).toBeVisible();
	const [request] = await Promise.all([
		guest.waitForRequest((r) => r.url().startsWith('https://github.com/login/oauth/authorize')),
		button.click()
	]);
	const target = new URL(request.url());
	expect(target.searchParams.get('client_id')).toBe('e2e-client');
	expect(target.searchParams.get('redirect_uri')).toContain('/api/auth/callback/github');
	await guest.close();

	// Ausschalten → Knopf weg
	await card.getByRole('switch').click();
	await card.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByText('Gespeichert', { exact: true }).first()).toBeVisible();
	const guest2 = await browser.newPage();
	await guest2.goto('/login');
	await expect(guest2.getByRole('button', { name: 'Weiter mit GitHub' })).toHaveCount(0);
	await guest2.close();
});

test('eigener OIDC-Anbieter: anlegen und löschen', async ({ page }) => {
	await login(page);
	await page.goto('/admin/settings/login');
	await page.getByRole('button', { name: 'Anbieter hinzufügen' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Name').fill('Test-Keycloak');
	await dialog
		.getByLabel('Discovery-URL')
		.fill('https://idp.invalid/.well-known/openid-configuration');
	await dialog.getByLabel('Client-ID').fill('atrium');
	await dialog.getByRole('button', { name: 'Speichern' }).click();
	await expect(dialog).toBeHidden();
	// Nicht erreichbare Discovery → Hinweis statt Knopf auf der Login-Seite
	const row = page.getByRole('listitem').filter({ hasText: 'Test-Keycloak' });
	await expect(row.getByText('Nicht erreichbar')).toBeVisible();

	await row.getByRole('button', { name: 'Test-Keycloak löschen' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Löschen' }).click();
	await expect(page.getByText('Test-Keycloak')).toHaveCount(0);
});
