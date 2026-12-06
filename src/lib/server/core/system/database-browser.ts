/**
 * Datenbank-Browser (Verwaltung → Datenbank): Tabellen und Zeilen ansehen, nach einmaliger Freigabe
 * (Passwort + ggf. TOTP, 30 Minuten) Felder bearbeiten, Zeilen anlegen/löschen und SQL schreibend ausführen.
 * Tabellen-, Spalten- und Typnamen kommen nur aus `pg_catalog` (`loadTableInfo`), Werte immer als Parameter.
 */
import { createHash } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { t } from '$lib/i18n';
import type { RequestContext } from '$lib/sdk/types';
import { auditFromContext } from '../audit/service';
import { loadTableInfo } from '../backup/introspect';
import type { TableInfo } from '../backup/types';
import { getDb } from '../database/client';
import { type Row, rowsOf } from '../database/rows';
import { errors, isCoreError } from '../errors';
import { requirePermission } from '../permissions/service';
import { verifyReauth } from './maintenance';

export const DATABASE_PERMISSION = 'core.system.database';
export const UNLOCK_TTL_MS = 30 * 60_000;
export const MAX_PAGE_SIZE = 200;
export const SQL_MAX_ROWS = 500;
export const MASK = '••••';

/** Nur lesbar: Anmeldedaten, Sitzungen, Schlüssel und das unveränderliche Protokoll */
const PROTECTED = new Set([
	'public.audit_log',
	'public.session',
	'public.account',
	'public.verification',
	'public.two_factor',
	'public.api_key',
	'public.login_qr_request',
	'public.user_impersonation'
]);
/** Spalten mit Geheimnissen werden im Raster nie im Klartext gezeigt */
const SENSITIVE = /password|secret|token|hash|private/i;

export interface TableSummary {
	schema: string;
	table: string;
	readOnly: boolean;
	hasPrimaryKey: boolean;
}

export interface TableColumn {
	name: string;
	type: string;
	nullable: boolean;
	primaryKey: boolean;
	sensitive: boolean;
}

export interface RowPage {
	schema: string;
	table: string;
	columns: TableColumn[];
	foreignKeys: TableInfo['foreignKeys'];
	readOnly: boolean;
	/** Werte als Text (`::text`), `null` = SQL-NULL, geheime Spalten maskiert */
	rows: (string | null)[][];
	total: number;
	page: number;
	size: number;
}

export interface SqlResult {
	columns: string[];
	rows: (string | null)[][];
	rowCount: number;
	truncated: boolean;
}

// shortcut: Freigabe im Prozessspeicher – nach Neustart oder auf weiteren Instanzen erneut freigeben;
// auf eine DB-Tabelle umstellen, sobald Atrium horizontal skaliert.
const unlocks = new Map<string, number>();

const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;
const qualified = (info: TableInfo) => sql.raw(`${ident(info.schema)}.${ident(info.table)}`);
const isReadOnly = (info: TableInfo) =>
	PROTECTED.has(`${info.schema}.${info.table}`) || info.primaryKey.length === 0;

async function requireUser(ctx: RequestContext): Promise<string> {
	await requirePermission(ctx, DATABASE_PERMISSION);
	if (ctx.actor.type !== 'user' || !ctx.userId)
		throw errors.forbidden(t('admin-database.server.onlyUsers'));
	return ctx.userId;
}

/** Bis wann die Freigabe gilt (ms seit Epoch) oder `null` */
export function unlockedUntil(userId: string): number | null {
	const until = unlocks.get(userId);
	if (!until || until <= Date.now()) {
		unlocks.delete(userId);
		return null;
	}
	return until;
}

async function requireUnlock(ctx: RequestContext): Promise<string> {
	const userId = await requireUser(ctx);
	if (!unlockedUntil(userId)) throw errors.forbidden(t('admin-database.server.locked'));
	return userId;
}

export async function unlockDatabase(
	ctx: RequestContext,
	input: { password: string; totp?: string }
): Promise<number> {
	const userId = await requireUser(ctx);
	await verifyReauth(userId, input, 'database:');
	const until = Date.now() + UNLOCK_TTL_MS;
	unlocks.set(userId, until);
	await auditFromContext(ctx, 'core.system.database_unlocked', {
		metadata: { minutes: UNLOCK_TTL_MS / 60_000 }
	});
	return until;
}

export async function lockDatabase(ctx: RequestContext): Promise<void> {
	unlocks.delete(await requireUser(ctx));
}

async function allTables(): Promise<TableInfo[]> {
	const schemas = await rowsOf(
		getDb(),
		sql`SELECT nspname::text AS name FROM pg_catalog.pg_namespace
			WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'`
	);
	return loadTableInfo(
		getDb(),
		schemas.map((r) => String(r.name))
	);
}

async function findTable(schemaName: string, table: string): Promise<TableInfo> {
	const info = (await allTables()).find((x) => x.schema === schemaName && x.table === table);
	if (!info) throw errors.notFound(t('admin-database.server.tableNotFound'));
	return info;
}

async function findWritable(schemaName: string, table: string): Promise<TableInfo> {
	const info = await findTable(schemaName, table);
	if (isReadOnly(info)) throw errors.forbidden(t('admin-database.server.tableReadOnly'));
	return info;
}

export async function listTables(ctx: RequestContext): Promise<TableSummary[]> {
	await requireUser(ctx);
	return (await allTables()).map((x) => ({
		schema: x.schema,
		table: x.table,
		readOnly: isReadOnly(x),
		hasPrimaryKey: x.primaryKey.length > 0
	}));
}

function columnsOf(info: TableInfo): TableColumn[] {
	return info.columns.map((c) => ({
		...c,
		primaryKey: info.primaryKey.includes(c.name),
		// Primärschlüssel nie maskieren: sie identifizieren die Zeile beim Bearbeiten
		sensitive: !info.primaryKey.includes(c.name) && SENSITIVE.test(c.name)
	}));
}

export async function readRows(
	ctx: RequestContext,
	q: {
		schema: string;
		table: string;
		page?: number;
		size?: number;
		sort?: string;
		dir?: 'asc' | 'desc';
		filter?: string;
	}
): Promise<RowPage> {
	await requireUser(ctx);
	const info = await findTable(q.schema, q.table);
	const columns = columnsOf(info);
	const size = Math.min(Math.max(1, q.size ?? 50), MAX_PAGE_SIZE);
	const page = Math.max(1, q.page ?? 1);
	const sortCol = columns.find((c) => c.name === q.sort)?.name ?? info.primaryKey[0];
	const order = sortCol
		? sql.raw(` ORDER BY ${ident(sortCol)} ${q.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`)
		: sql``;
	// Ganze Zeile als Text durchsuchen (Spaltenwerte inkl. maskierter – Recht reicht ohnehin für SQL)
	const where = q.filter ? sql` WHERE t::text ILIKE ${`%${q.filter}%`}` : sql``;
	const select = sql.raw(
		columns
			.map((c, i) => `${c.sensitive ? 'NULL' : `t.${ident(c.name)}::text`} AS c${i}`)
			.join(', ')
	);
	const notNullSensitive = sql.raw(
		columns
			.map((c, i) => (c.sensitive ? `(t.${ident(c.name)} IS NULL) AS n${i}` : 'NULL'))
			.join(', ')
	);
	const db = getDb();
	const [count] = await rowsOf(
		db,
		sql`SELECT count(*)::int AS n FROM ${qualified(info)} t${where}`
	);
	const rows = await rowsOf(
		db,
		sql`SELECT ${select}, ${notNullSensitive} FROM ${qualified(info)} t${where}${order}
			LIMIT ${size} OFFSET ${(page - 1) * size}`
	);
	return {
		schema: info.schema,
		table: info.table,
		columns,
		foreignKeys: info.foreignKeys,
		readOnly: isReadOnly(info),
		rows: rows.map((r) => columns.map((c, i) => cellOf(r, c, i))),
		total: Number(count?.n ?? 0),
		page,
		size
	};
}

function cellOf(r: Row, c: TableColumn, i: number): string | null {
	if (!c.sensitive) return r[`c${i}`] == null ? null : String(r[`c${i}`]);
	const isNull = r[`n${i}`] === true || r[`n${i}`] === 't';
	return isNull ? null : MASK;
}

/** `"spalte" = $wert::typ` für alle Primärschlüsselspalten */
function pkWhere(info: TableInfo, pk: Record<string, string>): SQL {
	const parts = info.primaryKey.map((col) => {
		const v = pk[col];
		if (v === undefined) throw errors.badRequest(t('admin-database.server.pkMissing'));
		return sql`${sql.raw(ident(col))} = ${v}::${sql.raw(typeOf(info, col))}`;
	});
	return sql.join(parts, sql` AND `);
}

function typeOf(info: TableInfo, col: string): string {
	const c = info.columns.find((x) => x.name === col);
	if (!c) throw errors.badRequest(t('admin-database.server.columnNotFound', { column: col }));
	return c.type;
}

/** Wert als Text an Postgres übergeben und dort in den Spaltentyp umwandeln lassen */
const cast = (info: TableInfo, col: string, v: string | null) =>
	v === null ? sql`NULL` : sql`${v}::${sql.raw(typeOf(info, col))}`;

/** Postgres-Fehler (Typumwandlung, Constraint …) als 400 mit lesbarer Meldung */
async function friendly<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (e) {
		if (isCoreError(e)) throw e;
		const cause = (e as { cause?: { message?: string } }).cause;
		throw errors.badRequest(cause?.message ?? (e as Error).message ?? t('errors.badRequest'));
	}
}

function exactlyOne(result: unknown) {
	const n =
		(result as { rowCount?: number; affectedRows?: number }).rowCount ??
		(result as { affectedRows?: number }).affectedRows;
	if (n !== 1) throw errors.conflict(t('admin-database.server.rowChanged'));
}

export async function updateCell(
	ctx: RequestContext,
	input: {
		schema: string;
		table: string;
		pk: Record<string, string>;
		column: string;
		value: string | null;
	}
): Promise<void> {
	await requireUnlock(ctx);
	const info = await findWritable(input.schema, input.table);
	if (SENSITIVE.test(input.column))
		throw errors.forbidden(t('admin-database.server.columnSensitive'));
	const set = sql`${sql.raw(ident(input.column))} = ${cast(info, input.column, input.value)}`;
	await friendly(() =>
		getDb().transaction(async (tx) => {
			exactlyOne(
				await tx.execute(sql`UPDATE ${qualified(info)} SET ${set} WHERE ${pkWhere(info, input.pk)}`)
			);
			await auditFromContext(
				ctx,
				'core.system.database_row_updated',
				{
					target: `${info.schema}.${info.table}`,
					metadata: { pk: input.pk, column: input.column }
				},
				tx
			);
		})
	);
}

export async function insertRow(
	ctx: RequestContext,
	input: { schema: string; table: string; values: Record<string, string | null> }
): Promise<void> {
	await requireUnlock(ctx);
	const info = await findWritable(input.schema, input.table);
	const cols = Object.keys(input.values);
	for (const c of cols) typeOf(info, c);
	const q = cols.length
		? sql`INSERT INTO ${qualified(info)} (${sql.raw(cols.map(ident).join(', '))}) VALUES (${sql.join(
				cols.map((c) => cast(info, c, input.values[c] ?? null)),
				sql`, `
			)})`
		: sql`INSERT INTO ${qualified(info)} DEFAULT VALUES`;
	await friendly(() =>
		getDb().transaction(async (tx) => {
			await tx.execute(q);
			await auditFromContext(
				ctx,
				'core.system.database_row_inserted',
				{ target: `${info.schema}.${info.table}`, metadata: { columns: cols } },
				tx
			);
		})
	);
}

export async function deleteRow(
	ctx: RequestContext,
	input: { schema: string; table: string; pk: Record<string, string> }
): Promise<void> {
	await requireUnlock(ctx);
	const info = await findWritable(input.schema, input.table);
	await friendly(() =>
		getDb().transaction(async (tx) => {
			exactlyOne(
				await tx.execute(sql`DELETE FROM ${qualified(info)} WHERE ${pkWhere(info, input.pk)}`)
			);
			await auditFromContext(
				ctx,
				'core.system.database_row_deleted',
				{ target: `${info.schema}.${info.table}`, metadata: { pk: input.pk } },
				tx
			);
		})
	);
}

function display(v: unknown): string | null {
	if (v == null) return null;
	if (v instanceof Date) return v.toISOString();
	if (typeof v === 'object') return JSON.stringify(v);
	return String(v);
}

/**
 * Freies SQL. Ohne `writable` in einer READ-ONLY-Transaktion und nur eine Anweisung (sonst könnte
 * `COMMIT; …` die Transaktion verlassen). Schreibend nur mit Freigabe; alles mit 10 s Zeitlimit.
 */
export async function runSql(
	ctx: RequestContext,
	input: { sql: string; writable: boolean }
): Promise<SqlResult> {
	if (input.writable) await requireUnlock(ctx);
	else await requireUser(ctx);
	const text = input.sql.trim().replace(/;\s*$/, '');
	if (!text) throw errors.badRequest(t('admin-database.server.sqlEmpty'));
	// shortcut: verbietet auch `;` in Strings/Kommentaren – reicht für eine Lese-Konsole
	if (!input.writable && text.includes(';'))
		throw errors.badRequest(t('admin-database.server.sqlSingle'));

	const result = await friendly(() =>
		getDb().transaction(async (tx) => {
			if (!input.writable) await tx.execute(sql`SET TRANSACTION READ ONLY`);
			await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
			const res = await tx.execute(sql.raw(text));
			if (input.writable) {
				await auditFromContext(
					ctx,
					'core.system.database_sql_executed',
					{
						metadata: {
							length: text.length,
							sha256: createHash('sha256').update(text).digest('hex')
						}
					},
					tx
				);
			}
			return res;
		})
	);
	// Mehrere Anweisungen (nur schreibend möglich) → `pg` liefert ein Array, angezeigt wird die letzte
	const last = (Array.isArray(result) ? result.at(-1) : result) as {
		rows?: Row[];
		fields?: { name: string }[];
		rowCount?: number | null;
		affectedRows?: number;
	};
	const rows = last?.rows ?? [];
	const columns = last?.fields?.map((f) => f.name) ?? Object.keys(rows[0] ?? {});
	return {
		columns,
		rows: rows.slice(0, SQL_MAX_ROWS).map((r) => columns.map((c) => display(r[c]))),
		rowCount: last?.rowCount ?? last?.affectedRows ?? rows.length,
		truncated: rows.length > SQL_MAX_ROWS
	};
}
