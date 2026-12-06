/** Datenbank-Browser (`/admin/database`): Rechte, Freigabe, Whitelist der Bezeichner, Lese-/Schreib-SQL. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { registerCoreApi } from '$lib/server/core/api/endpoints';
import { contextForUser } from '$lib/server/core/auth/context';
import { bootstrapAdmin, createUser } from '$lib/server/core/auth/users';
import { getDb, schema } from '$lib/server/core/database/client';
import { rowsOf } from '$lib/server/core/database/rows';
import { syncModules } from '$lib/server/core/modules/service';
import * as page from '../../src/routes/(internal)/admin/database/+page.server';
import { useTestDatabase } from '../helpers/db';

const ORIGIN = 'http://localhost:5173';
const PW = 'correct-horse-battery';
let close: () => Promise<void>;
const ids: Record<string, string> = {};

async function locals(who: string) {
	const { ctx, user } = (await contextForUser(ids[who]!))!;
	return { ctx, user, sessionId: 's' } as unknown as App.Locals;
}

type Result = { status?: number; data?: Record<string, unknown> } & Record<string, unknown>;
async function act(name: string, who: string, form: Record<string, string>): Promise<Result> {
	const fd = new FormData();
	for (const [k, v] of Object.entries(form)) fd.append(k, v);
	const request = new Request(`${ORIGIN}/admin/database?/${name}`, { method: 'POST', body: fd });
	const fn = (page.actions as Record<string, (e: unknown) => Promise<unknown>>)[name]!;
	try {
		return (await fn({ request, locals: await locals(who), url: new URL(request.url) })) as Result;
	} catch (e) {
		return { status: (e as { status?: number }).status ?? 500 };
	}
}

const T = { schema: 'public', table: 'dbtest' };
const values = async () =>
	(await rowsOf(getDb(), sql`SELECT id, name, n FROM public.dbtest ORDER BY id`)).map((r) => ({
		id: Number(r.id),
		name: r.name,
		n: r.n == null ? null : Number(r.n)
	}));

beforeAll(async () => {
	({ close } = await useTestDatabase());
	registerCoreApi();
	await syncModules();
	await bootstrapAdmin('admin@example.test', PW);
	const [u] = await getDb()
		.select()
		.from(schema.user)
		.where(eq(schema.user.email, 'admin@example.test'));
	ids.admin = u!.id;
	const admin = (await contextForUser(u!.id))!.ctx;
	ids.plain = await createUser(admin, {
		name: 'Paula Plain',
		email: 'plain@example.test',
		password: PW,
		roleIds: []
	}).then((x) => (typeof x === 'string' ? x : (x as { id: string }).id));
	await getDb().execute(
		sql`CREATE TABLE public.dbtest (id int PRIMARY KEY, name text NOT NULL, n int, api_token text)`
	);
	await getDb().execute(
		sql`INSERT INTO public.dbtest VALUES (1, 'eins', 1, 'geheim'), (2, 'zwei', NULL, NULL)`
	);
});

afterAll(async () => close());

describe('Datenbank-Browser', () => {
	it('ohne Recht 403, auch für Actions', async () => {
		const load = page.load as unknown as (e: unknown) => Promise<unknown>;
		await expect(
			load({ locals: await locals('plain'), url: new URL(`${ORIGIN}/admin/database`) })
		).rejects.toMatchObject({ status: 403 });
		expect((await act('sql', 'plain', { sql: 'SELECT 1' })).status).toBe(403);
	});

	it('listet Tabellen, liest Zeilen und maskiert geheime Spalten', async () => {
		const load = page.load as unknown as (e: unknown) => Promise<{
			tables: { schema: string; table: string; readOnly: boolean }[];
			data: { rows: (string | null)[][]; total: number; readOnly: boolean } | null;
		}>;
		const d = await load({
			locals: await locals('admin'),
			url: new URL(`${ORIGIN}/admin/database?t=public.dbtest&sort=id`)
		});
		expect(d.tables.find((x) => x.table === 'audit_log')?.readOnly).toBe(true);
		expect(d.data?.total).toBe(2);
		expect(d.data?.readOnly).toBe(false);
		// Spalte „key“ (Primärschlüssel von `permission`) ist kein Geheimnis
		const perms = await load({
			locals: await locals('admin'),
			url: new URL(`${ORIGIN}/admin/database?t=public.permission&sort=key`)
		});
		expect(perms.data?.rows[0]?.[0]).toBe('core.ai.manage');
		expect(d.data?.rows).toEqual([
			['1', 'eins', '1', '••••'],
			['2', 'zwei', null, null]
		]);
	});

	it('Schreiben ohne Freigabe → 403, falsches Passwort → 422', async () => {
		const r = await act('update', 'admin', {
			...T,
			pk: '{"id":"1"}',
			column: 'name',
			value: '"x"'
		});
		expect(r.status).toBe(403);
		expect((await act('unlock', 'admin', { password: 'falsch' })).status).toBe(422);
	});

	it('nach Freigabe: bearbeiten, anlegen, löschen', async () => {
		expect((await act('unlock', 'admin', { password: PW })).status).toBeUndefined();
		expect(
			(await act('update', 'admin', { ...T, pk: '{"id":"1"}', column: 'n', value: '"42"' })).status
		).toBeUndefined();
		expect(
			(await act('update', 'admin', { ...T, pk: '{"id":"2"}', column: 'name', value: '"zwo"' }))
				.status
		).toBeUndefined();
		expect(
			(await act('insert', 'admin', { ...T, values: '{"id":"3","name":"drei"}' })).status
		).toBeUndefined();
		expect((await act('delete', 'admin', { ...T, pk: '{"id":"1"}' })).status).toBeUndefined();
		expect(await values()).toEqual([
			{ id: 2, name: 'zwo', n: null },
			{ id: 3, name: 'drei', n: null }
		]);
		// Typfehler kommt als 400 mit Postgres-Meldung zurück
		expect(
			(await act('update', 'admin', { ...T, pk: '{"id":"2"}', column: 'n', value: '"abc"' })).status
		).toBe(400);
		// nicht vorhandene Zeile → 409
		expect((await act('delete', 'admin', { ...T, pk: '{"id":"99"}' })).status).toBe(409);
	});

	it('lehnt geschützte Tabellen, geheime und unbekannte Spalten/Tabellen ab', async () => {
		await act('unlock', 'admin', { password: PW });
		const audit = await act('delete', 'admin', {
			schema: 'public',
			table: 'audit_log',
			pk: '{"id":"1"}'
		});
		expect(audit.status).toBe(403);
		expect(
			(await act('update', 'admin', { ...T, pk: '{"id":"2"}', column: 'api_token', value: '"x"' }))
				.status
		).toBe(403);
		expect(
			(
				await act('update', 'admin', {
					...T,
					pk: '{"id":"2"}',
					column: 'name"; DROP TABLE dbtest; --',
					value: '"x"'
				})
			).status
		).toBe(400);
		expect(
			(await act('delete', 'admin', { schema: 'public', table: 'dbtest; --', pk: '{}' })).status
		).toBe(404);
		expect((await values()).length).toBe(2);
	});

	it('SQL: lesend nur eine Anweisung in READ ONLY, schreibend mit Freigabe', async () => {
		const read = await act('sql', 'admin', {
			sql: 'SELECT id, name FROM public.dbtest ORDER BY id;'
		});
		expect(read.result).toMatchObject({
			columns: ['id', 'name'],
			rows: [
				['2', 'zwo'],
				['3', 'drei']
			]
		});
		expect((await act('sql', 'admin', { sql: 'COMMIT; DELETE FROM public.dbtest' })).status).toBe(
			400
		);
		expect((await act('sql', 'admin', { sql: 'DELETE FROM public.dbtest' })).status).toBe(400);
		expect((await values()).length).toBe(2);

		await act('unlock', 'admin', { password: PW });
		const w = await act('sql', 'admin', {
			sql: "UPDATE public.dbtest SET name = 'neu' WHERE id = 3",
			writable: '1'
		});
		expect(w.result).toMatchObject({ rowCount: 1 });
		expect((await values())[1]?.name).toBe('neu');
	});
});
