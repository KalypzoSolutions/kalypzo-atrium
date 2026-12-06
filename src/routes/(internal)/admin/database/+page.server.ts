import type { Actions } from '@sveltejs/kit';
import { z } from 'zod';
import { t } from '$lib/i18n';
import {
	DATABASE_PERMISSION,
	deleteRow,
	insertRow,
	listTables,
	lockDatabase,
	readRows,
	runSql,
	unlockDatabase,
	unlockedUntil,
	updateCell
} from '$lib/server/core/system/database-browser';
import { failWithFields, invalid, requirePerm, toFail } from '../_shared/server-utils';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	requirePerm(locals, DATABASE_PERMISSION);
	const tables = await listTables(locals.ctx);
	const [schema, table] = (url.searchParams.get('t') ?? '').split('.');
	const selected = tables.find((x) => x.schema === schema && x.table === table);
	const dir = url.searchParams.get('dir') === 'desc' ? 'desc' : 'asc';
	const data = selected
		? await readRows(locals.ctx, {
				schema: selected.schema,
				table: selected.table,
				page: Number(url.searchParams.get('page')) || 1,
				size: 50,
				sort: url.searchParams.get('sort') ?? undefined,
				dir,
				filter: url.searchParams.get('q')?.slice(0, 200) || undefined
			})
		: null;
	return {
		tables,
		data,
		q: url.searchParams.get('q') ?? '',
		sort: url.searchParams.get('sort') ?? '',
		dir,
		unlockedUntil: locals.user ? unlockedUntil(locals.user.id) : null,
		twoFactorEnabled: locals.user?.twoFactorEnabled ?? false
	};
};

const ident = z.string().min(1).max(128);
const target = { schema: ident, table: ident };
/** Formularwerte kommen als JSON (Primärschlüssel und Spaltenwerte, `null` = SQL-NULL) */
const json = <T extends z.ZodType>(schema: T) =>
	z
		.string()
		.transform((s, c) => {
			try {
				return JSON.parse(s) as unknown;
			} catch {
				c.addIssue({ code: 'custom', message: t('admin-database.server.invalidJson') });
				return z.NEVER;
			}
		})
		.pipe(schema);
const pk = json(z.record(z.string(), z.string()));

const schemas = {
	unlock: z.object({ password: z.string().max(500), totp: z.string().max(20).optional() }),
	update: z.object({
		...target,
		pk,
		column: ident,
		value: json(z.string().max(1_000_000).nullable())
	}),
	insert: z.object({ ...target, values: json(z.record(z.string(), z.string().nullable())) }),
	delete: z.object({ ...target, pk }),
	sql: z.object({ sql: z.string().max(100_000), writable: z.literal('1').optional() })
};

async function parse<K extends keyof typeof schemas>(request: Request, key: K) {
	const form = Object.fromEntries(await request.formData());
	return schemas[key].safeParse(form) as z.ZodSafeParseResult<z.output<(typeof schemas)[K]>>;
}

export const actions: Actions = {
	unlock: async ({ request, locals }) => {
		requirePerm(locals, DATABASE_PERMISSION);
		const p = await parse(request, 'unlock');
		if (!p.success) return invalid(p.error);
		try {
			return { unlockedUntil: await unlockDatabase(locals.ctx, p.data) };
		} catch (e) {
			return failWithFields(e);
		}
	},
	lock: async ({ locals }) => {
		requirePerm(locals, DATABASE_PERMISSION);
		await lockDatabase(locals.ctx);
		return { unlockedUntil: null };
	},
	update: async ({ request, locals }) => {
		requirePerm(locals, DATABASE_PERMISSION);
		const p = await parse(request, 'update');
		if (!p.success) return invalid(p.error);
		try {
			await updateCell(locals.ctx, p.data);
			return { ok: true };
		} catch (e) {
			return toFail(e);
		}
	},
	insert: async ({ request, locals }) => {
		requirePerm(locals, DATABASE_PERMISSION);
		const p = await parse(request, 'insert');
		if (!p.success) return invalid(p.error);
		try {
			await insertRow(locals.ctx, p.data);
			return { ok: true };
		} catch (e) {
			return toFail(e);
		}
	},
	delete: async ({ request, locals }) => {
		requirePerm(locals, DATABASE_PERMISSION);
		const p = await parse(request, 'delete');
		if (!p.success) return invalid(p.error);
		try {
			await deleteRow(locals.ctx, p.data);
			return { ok: true };
		} catch (e) {
			return toFail(e);
		}
	},
	sql: async ({ request, locals }) => {
		requirePerm(locals, DATABASE_PERMISSION);
		const p = await parse(request, 'sql');
		if (!p.success) return invalid(p.error);
		try {
			return {
				result: await runSql(locals.ctx, { sql: p.data.sql, writable: p.data.writable === '1' })
			};
		} catch (e) {
			return toFail(e);
		}
	}
};
