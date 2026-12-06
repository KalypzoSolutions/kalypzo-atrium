<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import Minus from '@lucide/svelte/icons/minus';
	import Play from '@lucide/svelte/icons/play';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Search from '@lucide/svelte/icons/search';
	import Table2 from '@lucide/svelte/icons/table-2';
	import { tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { deserialize } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { ConfirmDialog, FormField, PageHeader } from '$lib/components/layout';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import { Textarea } from '$lib/components/ui/textarea';
	import { t } from '$lib/i18n';
	import { formatNumber } from '$lib/i18n/intl';
	import AccountFields from '../backup/AccountFields.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// SQL ist keine Übersetzung
	const SQL_EXAMPLE = 'SELECT * FROM public.user LIMIT 10';
	const NULL_TEXT = '<null>';

	type Outcome =
		| { ok: true; data: Record<string, unknown> }
		| { ok: false; message: string; fields?: Record<string, string> };

	async function call(name: string, body: Record<string, string>): Promise<Outcome> {
		const fd = new FormData();
		for (const [k, v] of Object.entries(body)) fd.append(k, v);
		const res = await fetch(`?/${name}`, {
			method: 'POST',
			body: fd,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const r = deserialize(await res.text());
		if (r.type === 'success') return { ok: true, data: (r.data ?? {}) as Record<string, unknown> };
		if (r.type === 'failure') {
			const d = (r.data ?? {}) as { message?: string; fields?: Record<string, string> };
			return { ok: false, message: d.message ?? t('admin-database.failed'), fields: d.fields };
		}
		return { ok: false, message: t('admin-database.failed') };
	}

	// --- Freigabe ---------------------------------------------------------
	let now = $state(Date.now());
	$effect(() => {
		const id = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(id);
	});
	const remaining = $derived(data.unlockedUntil ? Math.max(0, data.unlockedUntil - now) : 0);
	const unlocked = $derived(remaining > 0);
	const remainingText = $derived(
		`${Math.floor(remaining / 60_000)}:${String(Math.floor(remaining / 1000) % 60).padStart(2, '0')}`
	);

	let unlockOpen = $state(false);
	let password = $state('');
	let totp = $state('');
	let unlockErrors = $state<Record<string, string>>({});
	let busy = $state(false);

	async function unlock(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		const r = await call('unlock', { password, ...(totp ? { totp } : {}) });
		busy = false;
		if (!r.ok) {
			unlockErrors = r.fields ?? {};
			if (!r.fields) toast.error(r.message);
			return;
		}
		password = totp = '';
		unlockErrors = {};
		unlockOpen = false;
		toast.success(t('admin-database.unlocked'));
		await invalidateAll();
	}

	async function lock() {
		await call('lock', {});
		await invalidateAll();
	}

	// --- Tabellenliste ----------------------------------------------------
	let tableFilter = $state('');
	const selectedKey = $derived(data.data ? `${data.data.schema}.${data.data.table}` : '');
	const grouped = $derived.by(() => {
		const f = tableFilter.trim().toLowerCase();
		const m = new Map<string, PageData['tables']>();
		for (const x of data.tables) {
			if (f && !`${x.schema}.${x.table}`.includes(f)) continue;
			m.set(x.schema, [...(m.get(x.schema) ?? []), x]);
		}
		return [...m];
	});

	let view = $state<'data' | 'structure' | 'sql'>('data');

	// --- Daten ------------------------------------------------------------
	const d = $derived(data.data);
	const editable = $derived(unlocked && !!d && !d.readOnly);
	const firstRow = $derived(d ? (d.page - 1) * d.size : 0);
	const lastPage = $derived(d ? Math.max(1, Math.ceil(d.total / d.size)) : 1);

	function hrefWith(params: Record<string, string | null>) {
		const url = new URL(page.url);
		for (const [k, v] of Object.entries(params)) {
			if (v === null) url.searchParams.delete(k);
			else url.searchParams.set(k, v);
		}
		return `${url.pathname}${url.search}`;
	}

	const sortHref = (col: string) =>
		hrefWith({
			sort: col,
			dir: data.sort === col && data.dir === 'asc' ? 'desc' : 'asc',
			page: null
		});

	// svelte-ignore state_referenced_locally
	let rowFilter = $state(data.q);
	function applyFilter(e: SubmitEvent) {
		e.preventDefault();
		goto(hrefWith({ q: rowFilter.trim() || null, page: null }), { keepFocus: true });
	}

	function pkOf(row: (string | null)[]) {
		const pk: Record<string, string> = {};
		d?.columns.forEach((c, i) => {
			if (c.primaryKey) pk[c.name] = row[i] ?? '';
		});
		return JSON.stringify(pk);
	}

	const target = $derived({ schema: d?.schema ?? '', table: d?.table ?? '' });

	// Auswahl und Bearbeiten im Raster (wie DataGrip: Klick wählt, Doppelklick/Enter/F2 bearbeitet)
	let sel = $state<{ row: number; col: number } | null>(null);
	let editing = $state<{ row: number; col: number; value: string; original: string } | null>(null);
	let grid = $state<HTMLElement>();

	$effect(() => {
		// Neue Tabelle → Auswahl zurücksetzen
		void selectedKey;
		sel = null;
		editing = null;
	});

	const selColumn = $derived(sel && d ? d.columns[sel.col] : undefined);
	const selValue = $derived(sel && d ? (d.rows[sel.row]?.[sel.col] ?? null) : null);
	const canEdit = (col: number) => editable && !!d && !d.columns[col]?.sensitive;

	function select(row: number, col: number) {
		if (!d) return;
		sel = {
			row: Math.min(Math.max(0, row), d.rows.length - 1),
			col: Math.min(Math.max(0, col), d.columns.length - 1)
		};
		void tick().then(() =>
			grid
				?.querySelector(`[data-cell="${sel?.row}:${sel?.col}"]`)
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		);
	}

	function startEdit(row: number, col: number) {
		if (!canEdit(col) || !d) return;
		const v = d.rows[row]?.[col] ?? '';
		sel = { row, col };
		editing = { row, col, value: v, original: v };
	}

	async function saveCell(row: number, col: number, value: string | null) {
		if (!d) return;
		const r = await call('update', {
			...target,
			pk: pkOf(d.rows[row] ?? []),
			column: d.columns[col]?.name ?? '',
			value: JSON.stringify(value)
		});
		if (!r.ok) {
			toast.error(r.message);
			return false;
		}
		await invalidateAll();
		return true;
	}

	async function commitEdit() {
		const e = editing;
		if (!e) return;
		editing = null;
		grid?.focus();
		if (e.value !== e.original) await saveCell(e.row, e.col, e.value);
	}

	async function setNull() {
		if (!sel || !selColumn?.nullable || !canEdit(sel.col)) return;
		await saveCell(sel.row, sel.col, null);
	}

	function gridKey(e: KeyboardEvent) {
		// Tasten aus dem Eingabefeld (Enter beim Speichern) nicht erneut auswerten
		if (e.target !== grid || editing || !d || d.rows.length === 0) return;
		const s = sel ?? { row: 0, col: 0 };
		const moves: Record<string, [number, number]> = {
			ArrowUp: [-1, 0],
			ArrowDown: [1, 0],
			ArrowLeft: [0, -1],
			ArrowRight: [0, 1],
			Tab: [0, e.shiftKey ? -1 : 1]
		};
		const m = moves[e.key];
		if (m) {
			e.preventDefault();
			select(s.row + m[0], s.col + m[1]);
		} else if ((e.key === 'Enter' || e.key === 'F2') && sel) {
			e.preventDefault();
			startEdit(sel.row, sel.col);
		}
	}

	function editKey(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			void commitEdit();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			editing = null;
			grid?.focus();
		} else if (e.key === 'Tab') {
			e.preventDefault();
			const next = editing ? { row: editing.row, col: editing.col + (e.shiftKey ? -1 : 1) } : null;
			void commitEdit().then(() => next && select(next.row, next.col));
		}
	}

	const focusInput = (node: HTMLInputElement) => {
		node.focus();
		node.select();
	};

	let deleteOpen = $state(false);
	async function confirmDelete() {
		if (!sel || !d) return;
		const r = await call('delete', { ...target, pk: pkOf(d.rows[sel.row] ?? []) });
		if (!r.ok) {
			toast.error(r.message);
			return;
		}
		toast.success(t('admin-database.deleted'));
		sel = null;
		await invalidateAll();
	}

	let insertOpen = $state(false);
	let insertValues = $state<Record<string, string>>({});
	async function insert(e: SubmitEvent) {
		e.preventDefault();
		// Leere Felder weglassen → Standardwert der Spalte
		const values = Object.fromEntries(Object.entries(insertValues).filter(([, v]) => v !== ''));
		busy = true;
		const r = await call('insert', { ...target, values: JSON.stringify(values) });
		busy = false;
		if (!r.ok) {
			toast.error(r.message);
			return;
		}
		insertOpen = false;
		insertValues = {};
		toast.success(t('admin-database.inserted'));
		await invalidateAll();
	}

	// --- SQL --------------------------------------------------------------
	let sqlText = $state('');
	let writable = $state(false);
	let sqlResult = $state<{
		columns: string[];
		rows: (string | null)[][];
		rowCount: number;
		truncated: boolean;
	} | null>(null);
	let sqlError = $state('');

	async function runSql() {
		if (!sqlText.trim() || busy) return;
		busy = true;
		sqlError = '';
		const r = await call('sql', {
			sql: sqlText,
			...(writable && unlocked ? { writable: '1' } : {})
		});
		busy = false;
		if (!r.ok) {
			sqlError = r.message;
			sqlResult = null;
			return;
		}
		sqlResult = r.data.result as typeof sqlResult;
		if (writable) await invalidateAll();
	}

	function sqlKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void runSql();
		}
	}

	// Gemeinsame Klassen des Rasters
	const th =
		'sticky top-0 z-10 border-r border-b border-border bg-muted px-2 py-1 text-left font-medium whitespace-nowrap';
	const td = 'border-r border-b border-border px-2 py-0.5 whitespace-nowrap';
	const rowNum =
		'sticky left-0 z-[5] w-10 border-r border-b border-border bg-muted px-2 py-0.5 text-right text-muted-foreground tabular-nums select-none';
	const tool = 'h-7 rounded-sm';
</script>

{#snippet value(v: string | null)}
	{#if v === null}
		<span class="text-muted-foreground italic">{NULL_TEXT}</span>
	{:else}
		<span class="block max-w-[28rem] truncate">{v}</span>
	{/if}
{/snippet}

{#snippet plainGrid(columns: string[], rows: (string | null)[][], label: string)}
	<table class="border-separate border-spacing-0 font-mono text-xs" aria-label={label}>
		<thead>
			<tr>
				<th class="{rowNum} top-0 z-20"></th>
				{#each columns as c, i (i)}
					<th class={th}>{c}</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each rows as row, ri (ri)}
				<tr class="hover:bg-muted/40">
					<td class={rowNum}>{ri + 1}</td>
					{#each row as v, ci (ci)}
						<td class={td} title={v ?? undefined}>{@render value(v)}</td>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
{/snippet}

<PageHeader title={t('admin-database.title')} description={t('admin-database.description')} />

<p class="mb-3 text-xs text-warning">{t('admin-database.warning')}</p>

<div
	class="flex h-[calc(100dvh-14rem)] min-h-[28rem] flex-col overflow-hidden rounded-sm border border-border bg-card lg:flex-row"
>
	<!-- Tabellen -->
	<aside
		class="flex max-h-48 shrink-0 flex-col border-b border-border lg:max-h-none lg:w-60 lg:border-r lg:border-b-0"
	>
		<div class="border-b border-border p-1.5">
			<Input
				bind:value={tableFilter}
				class="h-7 rounded-sm text-xs"
				placeholder={t('admin-database.filterTables')}
				aria-label={t('admin-database.filterTables')}
			/>
		</div>
		<nav aria-label={t('admin-database.tables')} class="flex-1 overflow-y-auto py-1 text-xs">
			{#each grouped as [schemaName, tables] (schemaName)}
				<div class="px-2 pt-1.5 pb-0.5 font-medium text-muted-foreground">{schemaName}</div>
				<ul>
					{#each tables as x (x.table)}
						{@const key = `${x.schema}.${x.table}`}
						<li>
							<a
								href="?t={key}"
								class="flex items-center gap-1.5 py-0.5 pr-2 pl-4 hover:bg-muted aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground"
								aria-current={key === selectedKey ? 'page' : undefined}
							>
								<Table2 class="size-3.5 shrink-0 opacity-70" />
								<span class="truncate">{x.table}</span>
								{#if x.readOnly}
									<Lock
										class="ml-auto size-3 shrink-0 opacity-60"
										aria-label={t('admin-database.readOnly')}
									/>
								{/if}
							</a>
						</li>
					{/each}
				</ul>
			{/each}
		</nav>
	</aside>

	<section class="flex min-h-0 min-w-0 flex-1 flex-col">
		<!-- Werkzeugleiste -->
		<div class="flex flex-wrap items-center gap-1 border-b border-border bg-muted/40 px-1.5 py-1">
			<div role="tablist" class="flex items-center" aria-label={t('admin-database.views')}>
				{#each [
					['data', t('admin-database.tabData')],
					['structure', t('admin-database.tabStructure')],
					['sql', t('admin-database.tabSql')]
				] as [id, label] (id)}
					<button
						type="button"
						role="tab"
						aria-selected={view === id}
						class="h-7 rounded-sm px-2.5 text-xs hover:bg-muted aria-selected:bg-background aria-selected:font-medium aria-selected:shadow-xs"
						onclick={() => (view = id as typeof view)}
						>{label}</button
					>
				{/each}
			</div>
			<span class="mx-1 h-5 w-px bg-border"></span>

			{#if view === 'data' && d}
				<Button
					variant="ghost"
					size="icon-sm"
					class={tool}
					aria-label={t('admin-database.refresh')}
					title={t('admin-database.refresh')}
					onclick={() => invalidateAll()}
				>
					<RefreshCw />
				</Button>
				{#if editable}
					<Button
						variant="ghost"
						size="icon-sm"
						class={tool}
						aria-label={t('admin-database.addRow')}
						title={t('admin-database.addRow')}
						onclick={() => (insertOpen = true)}
					>
						<Plus />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						class={tool}
						aria-label={t('admin-database.deleteRow')}
						title={t('admin-database.deleteRow')}
						disabled={!sel}
						onclick={() => (deleteOpen = true)}
					>
						<Minus />
					</Button>
					<Button
						variant="ghost"
						size="sm"
						class="{tool} font-mono text-xs"
						disabled={!sel || !selColumn?.nullable || !canEdit(sel.col)}
						onclick={setNull}
					>
						{t('admin-database.setNull')}
					</Button>
				{/if}
				<form class="relative ml-1 min-w-40 flex-1 sm:max-w-72" onsubmit={applyFilter}>
					<Search
						class="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						bind:value={rowFilter}
						class="h-7 rounded-sm pl-7 font-mono text-xs"
						placeholder={t('admin-database.filterRows')}
						aria-label={t('admin-database.filterRows')}
					/>
				</form>
				<div class="ml-auto flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
					<span>
						{t('admin-database.range', {
							from: formatNumber(d.total ? firstRow + 1 : 0),
							to: formatNumber(firstRow + d.rows.length),
							total: formatNumber(d.total)
						})}
					</span>
					<Button
						variant="ghost"
						size="icon-sm"
						class={tool}
						aria-label={t('admin-database.prev')}
						disabled={d.page <= 1}
						href={d.page > 1 ? hrefWith({ page: String(d.page - 1) }) : undefined}
					>
						<ChevronLeft />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						class={tool}
						aria-label={t('admin-database.next')}
						disabled={d.page >= lastPage}
						href={d.page < lastPage ? hrefWith({ page: String(d.page + 1) }) : undefined}
					>
						<ChevronRight />
					</Button>
				</div>
			{:else if view === 'sql'}
				<Button size="sm" class={tool} onclick={runSql} disabled={busy || !sqlText.trim()}>
					<Play />
					{t('admin-database.run')}
				</Button>
				<div class="ml-2 flex items-center gap-2">
					<Switch id="db-writable" bind:checked={writable} disabled={!unlocked} />
					<Label for="db-writable" class="text-xs">{t('admin-database.writable')}</Label>
				</div>
			{/if}

			<div class="flex items-center gap-1 {view === 'data' && d ? '' : 'ml-auto'}">
				{#if unlocked}
					<span class="inline-flex items-center gap-1 px-1 font-mono text-xs text-success">
						<LockOpen class="size-3.5" />
						{remainingText}
					</span>
					<Button variant="ghost" size="sm" class="{tool} text-xs" onclick={lock}>
						<Lock />
						{t('admin-database.lock')}
					</Button>
				{:else}
					<Button size="sm" class="{tool} text-xs" onclick={() => (unlockOpen = true)}>
						<LockOpen />
						{t('admin-database.unlock')}
					</Button>
				{/if}
			</div>
		</div>

		<!-- Inhalt -->
		{#if view === 'sql'}
			<div class="flex min-h-0 flex-1 flex-col">
				<Textarea
					bind:value={sqlText}
					onkeydown={sqlKey}
					rows={6}
					spellcheck={false}
					class="min-h-32 resize-y rounded-none border-0 border-b border-border font-mono text-sm shadow-none focus-visible:ring-0"
					placeholder={SQL_EXAMPLE}
					aria-label={t('admin-database.sqlLabel')}
				/>
				{#if sqlError}
					<pre
						class="border-b border-border bg-destructive-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap text-destructive"
						role="alert"
					>{sqlError}</pre>
				{/if}
				<div class="min-h-0 flex-1 overflow-auto">
					{#if sqlResult?.columns.length}
						{@render plainGrid(sqlResult.columns, sqlResult.rows, t('admin-database.result'))}
					{/if}
				</div>
				<div
					class="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-muted/40 px-2 text-xs text-muted-foreground"
				>
					{#if sqlResult}
						<span>{t('admin-database.rowCount', { count: sqlResult.rowCount })}</span>
						{#if sqlResult.truncated}
							<span>{t('admin-database.truncated')}</span>
						{/if}
					{:else}
						<span>{t('admin-database.sqlHint')}</span>
					{/if}
				</div>
			</div>
		{:else if !d}
			<p class="m-auto p-8 text-sm text-muted-foreground">{t('admin-database.chooseTable')}</p>
		{:else if view === 'structure'}
			<div class="min-h-0 flex-1 overflow-auto">
				{@render plainGrid(
					[
						t('admin-database.column'),
						t('admin-database.type'),
						t('admin-database.nullable'),
						t('admin-database.primaryKey'),
						t('admin-database.reference')
					],
					d.columns.map((c) => {
						const fk = d.foreignKeys.find((f) => f.columns.includes(c.name));
						return [
							c.name,
							c.type,
							c.nullable ? t('admin-database.yes') : t('admin-database.no'),
							c.primaryKey ? t('admin-database.yes') : '',
							fk ? `${fk.refSchema}.${fk.refTable}(${fk.refColumns.join(', ')})` : ''
						];
					}),
					t('admin-database.columns')
				)}
			</div>
		{:else}
			<div
				bind:this={grid}
				class="min-h-0 flex-1 overflow-auto outline-none"
				role="grid"
				tabindex="0"
				aria-label={selectedKey}
				aria-readonly={!editable}
				onkeydown={gridKey}
			>
				<table class="border-separate border-spacing-0 font-mono text-xs">
					<thead>
						<tr>
							<th class="{rowNum} top-0 z-20"></th>
							{#each d.columns as c (c.name)}
								<th
									class={th}
									aria-sort={data.sort === c.name
										? data.dir === 'desc'
											? 'descending'
											: 'ascending'
										: undefined}
								>
									<a href={sortHref(c.name)} class="inline-flex items-center gap-1 hover:underline">
										{#if c.primaryKey}
											<KeyRound class="size-3 text-warning" aria-label="PK" />
										{/if}
										{c.name}
										{#if data.sort === c.name}
											{#if data.dir === 'desc'}
												<ArrowDown class="size-3" />
											{:else}
												<ArrowUp class="size-3" />
											{/if}
										{/if}
									</a>
									<span class="ml-1 font-normal text-muted-foreground">{c.type}</span>
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each d.rows as row, ri (ri)}
							<tr class={sel?.row === ri ? 'bg-muted/60' : 'hover:bg-muted/30'}>
								<td class={rowNum}>{firstRow + ri + 1}</td>
								{#each row as v, ci (ci)}
									{@const active = sel?.row === ri && sel.col === ci}
									<td
										data-cell="{ri}:{ci}"
										role="gridcell"
										aria-selected={active}
										class="{td} cursor-default {active
											? 'relative bg-primary/10 outline-2 -outline-offset-2 outline-primary'
											: ''} {editing?.row === ri && editing.col === ci ? 'p-0' : ''}"
										onclick={() => {
											if (!editing) select(ri, ci);
										}}
										ondblclick={() => startEdit(ri, ci)}
									>
										{#if editing?.row === ri && editing.col === ci}
											<input
												class="h-full w-full min-w-40 bg-background px-2 py-0.5 font-mono text-xs outline-none"
												bind:value={editing.value}
												onkeydown={editKey}
												onblur={commitEdit}
												aria-label={d.columns[ci]?.name}
												use:focusInput
											/>
										{:else}
											{@render value(v)}
										{/if}
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
				{#if d.rows.length === 0}
					<p class="p-6 text-sm text-muted-foreground">{t('admin-database.noRows')}</p>
				{/if}
			</div>
			<!-- Statusleiste -->
			<div
				class="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-muted/40 px-2 text-xs text-muted-foreground"
			>
				<span class="font-mono text-foreground">{selectedKey}</span>
				{#if selColumn}
					<span class="font-mono">{selColumn.name}: {selColumn.type}</span>
					<span class="min-w-0 flex-1 truncate font-mono" title={selValue ?? undefined}>
						{selValue === null ? NULL_TEXT : selValue}
					</span>
				{:else}
					<span class="min-w-0 flex-1 truncate">
						{d.readOnly
							? t('admin-database.readOnlyHint')
							: editable
								? t('admin-database.editHint')
								: t('admin-database.lockedHint')}
					</span>
				{/if}
			</div>
		{/if}
	</section>
</div>

<Dialog.Root bind:open={unlockOpen}>
	<Dialog.Content class="rounded-sm sm:max-w-md">
		<form onsubmit={unlock} class="space-y-4">
			<Dialog.Header>
				<Dialog.Title>{t('admin-database.unlockTitle')}</Dialog.Title>
				<Dialog.Description>{t('admin-database.unlockDescription')}</Dialog.Description>
			</Dialog.Header>
			<AccountFields
				idPrefix="db-unlock"
				bind:password
				bind:totp
				twoFactorEnabled={data.twoFactorEnabled}
				disabled={busy}
				errors={unlockErrors}
			/>
			<Dialog.Footer>
				<Button type="submit" disabled={busy || !password}>{t('admin-database.unlock')}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={insertOpen}>
	<Dialog.Content class="rounded-sm sm:max-w-xl">
		<form onsubmit={insert} class="space-y-4">
			<Dialog.Header>
				<Dialog.Title>{t('admin-database.addRow')}</Dialog.Title>
				<Dialog.Description>{t('admin-database.addRowHint')}</Dialog.Description>
			</Dialog.Header>
			{#each d?.columns ?? [] as c (c.name)}
				{#if !c.sensitive}
					<FormField label="{c.name} ({c.type})" id="db-insert-{c.name}">
						<Input
							id="db-insert-{c.name}"
							class="rounded-sm font-mono text-sm"
							value={insertValues[c.name] ?? ''}
							oninput={(e) => (insertValues[c.name] = e.currentTarget.value)}
						/>
					</FormField>
				{/if}
			{/each}
			<Dialog.Footer class="sticky bottom-0">
				<Button type="submit" disabled={busy}>{t('admin-database.save')}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<ConfirmDialog
	bind:open={deleteOpen}
	title={t('admin-database.deleteTitle')}
	description={t('admin-database.deleteDescription')}
	confirmLabel={t('admin-database.deleteRow')}
	destructive
	onconfirm={confirmDelete}
/>
