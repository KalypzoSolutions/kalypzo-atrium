<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import Play from '@lucide/svelte/icons/play';
	import Plus from '@lucide/svelte/icons/plus';
	import Table2 from '@lucide/svelte/icons/table-2';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import { deserialize } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import {
		ConfirmDialog,
		DataTable,
		FormField,
		PageHeader,
		Pagination,
		SearchInput
	} from '$lib/components/layout';
	import { Alert, AlertDescription } from '$lib/components/ui/alert';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import * as Table from '$lib/components/ui/table';
	import * as Tabs from '$lib/components/ui/tabs';
	import { Textarea } from '$lib/components/ui/textarea';
	import { t } from '$lib/i18n';
	import AccountFields from '../backup/AccountFields.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// SQL ist keine Übersetzung
	const SQL_EXAMPLE = 'SELECT * FROM public.user LIMIT 10';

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

	// --- Daten ------------------------------------------------------------
	const editable = $derived(unlocked && !!data.data && !data.data.readOnly);

	function sortHref(col: string) {
		const url = new URL(page.url);
		const desc = data.sort === col && data.dir === 'asc';
		url.searchParams.set('sort', col);
		url.searchParams.set('dir', desc ? 'desc' : 'asc');
		url.searchParams.delete('page');
		return `${url.pathname}${url.search}`;
	}

	function pkOf(row: (string | null)[]) {
		const pk: Record<string, string> = {};
		data.data?.columns.forEach((c, i) => {
			if (c.primaryKey) pk[c.name] = row[i] ?? '';
		});
		return JSON.stringify(pk);
	}

	const target = $derived({ schema: data.data?.schema ?? '', table: data.data?.table ?? '' });

	let editing = $state<{ row: number; col: number; value: string } | null>(null);

	function startEdit(row: number, col: number) {
		const c = data.data?.columns[col];
		if (!editable || !c || c.sensitive) return;
		editing = { row, col, value: data.data?.rows[row]?.[col] ?? '' };
	}

	async function saveEdit(value: string | null) {
		if (!editing || !data.data) return;
		const { row, col } = editing;
		const r = await call('update', {
			...target,
			pk: pkOf(data.data.rows[row] ?? []),
			column: data.data.columns[col]?.name ?? '',
			value: JSON.stringify(value)
		});
		if (!r.ok) {
			toast.error(r.message);
			return;
		}
		editing = null;
		await invalidateAll();
	}

	function editKey(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			void saveEdit(editing?.value ?? '');
		} else if (e.key === 'Escape') editing = null;
	}

	let deleteRowIndex = $state<number | null>(null);
	let deleteOpen = $state(false);
	async function confirmDelete() {
		if (deleteRowIndex === null || !data.data) return;
		const r = await call('delete', { ...target, pk: pkOf(data.data.rows[deleteRowIndex] ?? []) });
		if (!r.ok) {
			toast.error(r.message);
			return;
		}
		toast.success(t('admin-database.deleted'));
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
</script>

{#snippet cell(v: string | null)}
	{#if v === null}
		<span class="text-muted-foreground italic">NULL</span>
	{:else}
		<span class="block max-w-xs truncate" title={v}>{v}</span>
	{/if}
{/snippet}

<PageHeader title={t('admin-database.title')} description={t('admin-database.description')}>
	{#snippet actions()}
		{#if unlocked}
			<Badge variant="outline" class="gap-1 font-mono">
				<LockOpen class="size-3.5" />
				{remainingText}
			</Badge>
			<Button variant="outline" size="sm" onclick={lock}>
				<Lock />
				{t('admin-database.lock')}
			</Button>
		{:else}
			<Button size="sm" onclick={() => (unlockOpen = true)}>
				<LockOpen />
				{t('admin-database.unlock')}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<Alert variant="warning" class="mb-4">
	<AlertDescription>{t('admin-database.warning')}</AlertDescription>
</Alert>

<div class="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
	<Card.Root class="h-fit lg:sticky lg:top-4">
		<Card.Content class="space-y-3 p-3">
			<Input
				bind:value={tableFilter}
				placeholder={t('admin-database.filterTables')}
				aria-label={t('admin-database.filterTables')}
			/>
			<nav aria-label={t('admin-database.tables')} class="max-h-[70dvh] space-y-3 overflow-y-auto">
				{#each grouped as [schemaName, tables] (schemaName)}
					<div>
						<div class="px-2 pb-1 text-xs font-medium text-muted-foreground">{schemaName}</div>
						<ul>
							{#each tables as x (x.table)}
								{@const key = `${x.schema}.${x.table}`}
								<li>
									<a
										href="?t={key}"
										class="flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:font-medium"
										aria-current={key === selectedKey ? 'page' : undefined}
									>
										<Table2 class="size-3.5 shrink-0 text-muted-foreground" />
										<span class="truncate">{x.table}</span>
										{#if x.readOnly}
											<Lock
												class="ml-auto size-3 shrink-0 text-muted-foreground"
												aria-label={t('admin-database.readOnly')}
											/>
										{/if}
									</a>
								</li>
							{/each}
						</ul>
					</div>
				{/each}
			</nav>
		</Card.Content>
	</Card.Root>

	<Tabs.Root value="data" class="min-w-0">
		<Tabs.List variant="line">
			<Tabs.Trigger value="data">{t('admin-database.tabData')}</Tabs.Trigger>
			<Tabs.Trigger value="structure">{t('admin-database.tabStructure')}</Tabs.Trigger>
			<Tabs.Trigger value="sql">{t('admin-database.tabSql')}</Tabs.Trigger>
		</Tabs.List>

		<Tabs.Content value="data" class="pt-2">
			{#if !data.data}
				<p class="py-8 text-center text-sm text-muted-foreground">
					{t('admin-database.chooseTable')}
				</p>
			{:else}
				{@const d = data.data}
				<DataTable
					caption={selectedKey}
					title={selectedKey}
					description={d.readOnly
						? t('admin-database.readOnlyHint')
						: editable
							? t('admin-database.editHint')
							: t('admin-database.lockedHint')}
					empty={d.rows.length === 0}
					emptyTitle={t('admin-database.noRows')}
				>
					{#snippet toolbar()}
						<div class="flex flex-wrap items-center gap-2">
							<div class="min-w-48 flex-1">
								<SearchInput
									param="q"
									resetParams={['page']}
									label={t('admin-database.filterRows')}
									placeholder={t('admin-database.filterRows')}
								/>
							</div>
							{#if editable}
								<Button size="sm" onclick={() => (insertOpen = true)}>
									<Plus />
									{t('admin-database.addRow')}
								</Button>
							{/if}
						</div>
					{/snippet}
					{#snippet head()}
						<Table.Row>
							{#each d.columns as c (c.name)}
								<Table.Head class="whitespace-nowrap">
									<a href={sortHref(c.name)} class="inline-flex items-center gap-1 hover:underline">
										{c.name}
										{#if data.sort === c.name}
											{#if data.dir === 'desc'}
												<ArrowDown class="size-3" />
											{:else}
												<ArrowUp class="size-3" />
											{/if}
										{/if}
									</a>
									<span class="block text-xs font-normal text-muted-foreground">
										{c.type}{c.primaryKey ? ' · PK' : ''}
									</span>
								</Table.Head>
							{/each}
							{#if editable}
								<Table.Head><span class="sr-only">{t('admin-database.actions')}</span></Table.Head>
							{/if}
						</Table.Row>
					{/snippet}
					{#each d.rows as row, ri (pkOf(row) + ri)}
						<Table.Row>
							{#each row as v, ci (ci)}
								<Table.Cell
									class="font-mono text-xs {editable && !d.columns[ci]?.sensitive
										? 'cursor-text'
										: ''}"
									ondblclick={() => startEdit(ri, ci)}
								>
									{#if editing?.row === ri && editing.col === ci}
										<div class="flex items-center gap-1">
											<!-- svelte-ignore a11y_autofocus -->
											<Input
												class="h-7 min-w-40 font-mono text-xs"
												bind:value={editing.value}
												onkeydown={editKey}
												autofocus
												aria-label={d.columns[ci]?.name}
											/>
											{#if d.columns[ci]?.nullable}
												<Button size="sm" variant="ghost" onclick={() => saveEdit(null)}
													>NULL</Button
												>
											{/if}
										</div>
									{:else}
										{@render cell(v)}
									{/if}
								</Table.Cell>
							{/each}
							{#if editable}
								<Table.Cell class="text-right">
									<Button
										size="icon"
										variant="ghost"
										aria-label={t('admin-database.deleteRow')}
										onclick={() => {
											deleteRowIndex = ri;
											deleteOpen = true;
										}}
									>
										<Trash2 />
									</Button>
								</Table.Cell>
							{/if}
						</Table.Row>
					{/each}
					{#snippet footer()}
						<Pagination total={d.total} limit={d.size} pageParam="page" />
					{/snippet}
				</DataTable>
			{/if}
		</Tabs.Content>

		<Tabs.Content value="structure" class="pt-2">
			{#if data.data}
				{@const d = data.data}
				<DataTable caption={t('admin-database.columns')} title={selectedKey}>
					{#snippet head()}
						<Table.Row>
							<Table.Head>{t('admin-database.column')}</Table.Head>
							<Table.Head>{t('admin-database.type')}</Table.Head>
							<Table.Head>{t('admin-database.nullable')}</Table.Head>
							<Table.Head>{t('admin-database.reference')}</Table.Head>
						</Table.Row>
					{/snippet}
					{#each d.columns as c (c.name)}
						{@const fk = d.foreignKeys.find((f) => f.columns.includes(c.name))}
						<Table.Row>
							<Table.Cell class="font-mono text-xs">
								{c.name}
								{#if c.primaryKey}
									<Badge variant="outline" class="ml-1">PK</Badge>
								{/if}
							</Table.Cell>
							<Table.Cell class="font-mono text-xs">{c.type}</Table.Cell>
							<Table.Cell
								>{c.nullable ? t('admin-database.yes') : t('admin-database.no')}</Table.Cell
							>
							<Table.Cell class="font-mono text-xs">
								{#if fk}
									<a class="underline" href="?t={fk.refSchema}.{fk.refTable}">
										{fk.refSchema}.{fk.refTable}({fk.refColumns.join(', ')})
									</a>
								{/if}
							</Table.Cell>
						</Table.Row>
					{/each}
				</DataTable>
			{:else}
				<p class="py-8 text-center text-sm text-muted-foreground">
					{t('admin-database.chooseTable')}
				</p>
			{/if}
		</Tabs.Content>

		<Tabs.Content value="sql" class="space-y-3 pt-2">
			<Textarea
				bind:value={sqlText}
				onkeydown={sqlKey}
				rows={8}
				spellcheck={false}
				class="font-mono text-sm"
				placeholder={SQL_EXAMPLE}
				aria-label={t('admin-database.sqlLabel')}
			/>
			<div class="flex flex-wrap items-center gap-3">
				<Button onclick={runSql} disabled={busy || !sqlText.trim()}>
					<Play />
					{t('admin-database.run')}
				</Button>
				<div class="flex items-center gap-2">
					<Switch id="db-writable" bind:checked={writable} disabled={!unlocked} />
					<Label for="db-writable">{t('admin-database.writable')}</Label>
				</div>
				<span class="text-xs text-muted-foreground">{t('admin-database.sqlHint')}</span>
			</div>
			{#if sqlError}
				<Alert variant="destructive">
					<AlertDescription class="font-mono text-xs whitespace-pre-wrap"
						>{sqlError}</AlertDescription
					>
				</Alert>
			{/if}
			{#if sqlResult}
				{@const res = sqlResult}
				<DataTable
					caption={t('admin-database.result')}
					description={t('admin-database.rowCount', { count: res.rowCount }) +
						(res.truncated ? ` · ${t('admin-database.truncated')}` : '')}
					title={t('admin-database.result')}
					empty={res.columns.length === 0}
					emptyTitle={t('admin-database.rowCount', { count: res.rowCount })}
				>
					{#snippet head()}
						<Table.Row>
							{#each res.columns as c, i (i)}
								<Table.Head class="font-mono">{c}</Table.Head>
							{/each}
						</Table.Row>
					{/snippet}
					{#each res.rows as row, ri (ri)}
						<Table.Row>
							{#each row as v, ci (ci)}
								<Table.Cell class="font-mono text-xs">{@render cell(v)}</Table.Cell>
							{/each}
						</Table.Row>
					{/each}
				</DataTable>
			{/if}
		</Tabs.Content>
	</Tabs.Root>
</div>

<Dialog.Root bind:open={unlockOpen}>
	<Dialog.Content class="sm:max-w-md">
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
	<Dialog.Content class="max-h-[100dvh] overflow-y-auto sm:max-w-xl">
		<form onsubmit={insert} class="space-y-4">
			<Dialog.Header>
				<Dialog.Title>{t('admin-database.addRow')}</Dialog.Title>
				<Dialog.Description>{t('admin-database.addRowHint')}</Dialog.Description>
			</Dialog.Header>
			{#each data.data?.columns ?? [] as c (c.name)}
				{#if !c.sensitive}
					<FormField label="{c.name} ({c.type})" id="db-insert-{c.name}">
						<Input
							id="db-insert-{c.name}"
							class="font-mono text-sm"
							value={insertValues[c.name] ?? ''}
							oninput={(e) => (insertValues[c.name] = e.currentTarget.value)}
						/>
					</FormField>
				{/if}
			{/each}
			<Dialog.Footer>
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
