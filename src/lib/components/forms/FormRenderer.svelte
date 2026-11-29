<script lang="ts">
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import MultiSelect from '$lib/components/ui/multi-select/multi-select.svelte';
	import SelectField from '$lib/components/ui/select-field/select-field.svelte';
	import { Textarea } from '$lib/components/ui/textarea';
	import {
		dateSlotLabel,
		displayFields,
		type FieldDefinition,
		type FormDefinition,
		type FormValues,
		formatDatesEntry,
		parseDatesEntry,
		visibleFields
	} from '$lib/forms';
	import { t } from '$lib/i18n';
	import { cn } from '$lib/utils';
	import RichTextView from './RichTextView.svelte';

	let {
		definition,
		values = $bindable({}),
		errors = {},
		disabled = false,
		readonly = false,
		honeypot = false,
		honeypotValue = $bindable(''),
		idPrefix,
		class: className
	}: {
		definition: FormDefinition;
		values: FormValues;
		/** Fehlertexte je Feld (Schlüssel = `key` oder `id` des Feldes) */
		errors?: Record<string, string>;
		disabled?: boolean;
		readonly?: boolean;
		honeypot?: boolean;
		honeypotValue?: string;
		idPrefix?: string;
		class?: string;
	} = $props();

	const uid = $props.id();
	const prefix = $derived(idPrefix ?? `ff${uid}`);
	const OTHER = '__other__';
	const MAX_CHECKBOX_OPTIONS = 6;

	let root: HTMLElement | null = $state(null);
	/** Explizite Freitext-Auswahl je Schlüssel (sonst aus dem Wert abgeleitet) */
	let otherMode = $state<Record<string, boolean>>({});

	const fields = $derived(visibleFields(definition));
	/** Alles Sichtbare in Reihenfolge, auch Infotexte und Abschnitte */
	const shown = $derived(displayFields(definition));
	const ro = $derived(disabled || readonly);

	const fid = (f: FieldDefinition, part = 'input') => `${prefix}-${f.id}-${part}`;
	const errorOf = (f: FieldDefinition): string | undefined => errors[f.key] ?? errors[f.id];
	const describedBy = (f: FieldDefinition) =>
		[f.help ? fid(f, 'help') : '', errorOf(f) ? fid(f, 'err') : ''].filter(Boolean).join(' ') ||
		undefined;

	const str = (f: FieldDefinition): string => {
		const v = values[f.key];
		return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
	};
	const strList = (f: FieldDefinition): string[] => {
		const v = values[f.key];
		return Array.isArray(v) ? v : [];
	};
	const set = (f: FieldDefinition, v: FormValues[string]) => {
		values[f.key] = v;
	};
	const txt = (el: HTMLInputElement | HTMLTextAreaElement) => (el.value === '' ? null : el.value);

	type SelectDef = Extract<FieldDefinition, { type: 'select' }>;

	function isOther(f: SelectDef): boolean {
		if (!f.allowOther) return false;
		if (f.key in otherMode) return otherMode[f.key] ?? false;
		const v = values[f.key];
		return typeof v === 'string' && v !== '' && !f.options.some((o) => o.value === v);
	}

	function selectValue(f: SelectDef): string | null {
		if (isOther(f)) return OTHER;
		const v = values[f.key];
		return typeof v === 'string' && v !== '' ? v : null;
	}

	function onSelect(f: SelectDef, v: string | null) {
		if (v === OTHER) {
			otherMode[f.key] = true;
			set(f, null);
		} else {
			otherMode[f.key] = false;
			set(f, v);
		}
	}

	function toggleMulti(f: FieldDefinition, value: string, on: boolean) {
		const cur = strList(f);
		set(f, on ? [...cur.filter((x) => x !== value), value] : cur.filter((x) => x !== value));
	}

	type DatesDef = Extract<FieldDefinition, { type: 'dates' }>;

	/** Gesetzte Häkchen einer Terminabfrage: `Datum:Option` → Zahl (oder `null`) */
	function datesMap(f: DatesDef): Map<string, number | null> {
		const out = new Map<string, number | null>();
		for (const raw of strList(f)) {
			const e = parseDatesEntry(raw);
			if (e) out.set(`${e.date}:${e.option}`, e.count);
		}
		return out;
	}

	/** Setzt/entfernt ein Häkchen (`count === undefined`: an/aus) bzw. die Zahl; Reihenfolge wie in der Definition */
	function setDates(f: DatesDef, date: string, option: string, on: boolean, count?: number | null) {
		const cur = datesMap(f);
		const k = `${date}:${option}`;
		if (!on) cur.delete(k);
		else cur.set(k, count === undefined ? (cur.get(k) ?? null) : count);
		const out: string[] = [];
		for (const d of f.dates) {
			for (const o of f.options) {
				const n = cur.get(`${d.date}:${o.value}`);
				if (n !== undefined)
					out.push(formatDatesEntry({ date: d.date, option: o.value, count: n }));
			}
		}
		set(f, out);
	}

	/** Fokussiert das erste Feld mit Fehler und scrollt es in den Sichtbereich. */
	export function focusFirstError(): boolean {
		if (!root) return false;
		const first = fields.find((f) => errorOf(f));
		if (!first) return false;
		const wrap = root.querySelector<HTMLElement>(`[data-field-id="${CSS.escape(first.id)}"]`);
		if (!wrap) return false;
		const target = wrap.querySelector<HTMLElement>(
			'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), [role="combobox"]'
		);
		wrap.scrollIntoView({ block: 'center', behavior: 'smooth' });
		target?.focus({ preventScroll: true });
		return true;
	}

	const labelCls = 'text-sm font-medium leading-snug';
	const helpCls = 'text-xs text-muted-foreground';
	const errCls = 'text-xs text-destructive';
</script>

{#snippet req(f: FieldDefinition)}
	{#if f.required}
		<span class="ml-0.5 text-destructive" aria-hidden="true">*</span
		><span class="sr-only">{t('form-builder.renderer.requiredSr')}</span>
	{/if}
{/snippet}

{#snippet meta(f: FieldDefinition)}
	{#if f.help}
		<p id={fid(f, 'help')} class={helpCls}>{f.help}</p>
	{/if}
	{#if errorOf(f)}
		<p id={fid(f, 'err')} role="alert" class={errCls}>{errorOf(f)}</p>
	{/if}
{/snippet}

<div bind:this={root} class={cn('relative space-y-5', className)}>
	{#each shown as f, i (f.id)}
		{@const err = errorOf(f)}
		<div data-field-id={f.id} class="space-y-1.5">
			{#if f.type === 'info'}
				{#if f.format === 'html'}
					<RichTextView html={f.text} class="text-foreground" />
				{:else}
					<p class="text-sm whitespace-pre-line text-foreground">{f.text}</p>
				{/if}
			{:else if f.type === 'section'}
				<div class={i > 0 ? 'border-t pt-5' : ''}>
					<h3 class="text-base font-semibold">{f.label}</h3>
					{#if f.text}
						<p class="mt-0.5 text-sm whitespace-pre-line text-muted-foreground">{f.text}</p>
					{/if}
				</div>
			{:else if f.type === 'boolean'}
				<div class="flex items-start gap-3">
					<Checkbox
						id={fid(f)}
						class="mt-0.5"
						checked={values[f.key] === true}
						onCheckedChange={(c) => set(f, c === true)}
						disabled={ro}
						aria-invalid={err ? true : undefined}
						aria-describedby={describedBy(f)}
					/>
					<label for={fid(f)} class={cn(labelCls, 'cursor-pointer')}
						>{f.label}{@render req(f)}</label
					>
				</div>
				{@render meta(f)}
			{:else if f.type === 'consent'}
				<div class="flex items-start gap-3">
					<Checkbox
						id={fid(f)}
						class="mt-0.5"
						checked={values[f.key] === true}
						onCheckedChange={(c) => set(f, c === true)}
						disabled={ro}
						aria-invalid={err ? true : undefined}
						aria-describedby={describedBy(f)}
					/>
					<div class="text-sm leading-snug">
						<label for={fid(f)} class="block cursor-pointer">
							<span class="font-medium">{f.label}{@render req(f)}</span>
							<span class="block whitespace-pre-line text-muted-foreground">{f.text}</span>
						</label>
						{#if f.href}
							<a
								href={f.href}
								target="_blank"
								rel="noopener noreferrer"
								class="text-link underline underline-offset-2"
								>{f.linkLabel || t('form-builder.renderer.learnMore')}<span class="sr-only">
									{t('form-builder.renderer.newTab')}</span
								></a
							>
						{/if}
					</div>
				</div>
				{@render meta(f)}
			{:else if f.type === 'multiselect' && f.options.length <= MAX_CHECKBOX_OPTIONS}
				<fieldset class="space-y-2" aria-describedby={describedBy(f)}>
					<legend class={labelCls}>{f.label}{@render req(f)}</legend>
					{#if f.help}
						<p id={fid(f, 'help')} class={helpCls}>{f.help}</p>
					{/if}
					<div class="space-y-1">
						{#each f.options as o, i (o.value)}
							<div class="flex min-h-9 items-center gap-3">
								<Checkbox
									id={fid(f, `o${i}`)}
									checked={strList(f).includes(o.value)}
									onCheckedChange={(c) => toggleMulti(f, o.value, c === true)}
									disabled={ro}
									aria-invalid={err ? true : undefined}
								/>
								<label for={fid(f, `o${i}`)} class="cursor-pointer text-sm">{o.label}</label>
							</div>
						{/each}
					</div>
					{#if err}
						<p id={fid(f, 'err')} role="alert" class={errCls}>{err}</p>
					{/if}
				</fieldset>
			{:else if f.type === 'dates'}
				{@const entries = datesMap(f)}
				<fieldset class="space-y-2" aria-describedby={describedBy(f)}>
					<legend class={labelCls}>{f.label}{@render req(f)}</legend>
					{#if f.help}
						<p id={fid(f, 'help')} class={helpCls}>{f.help}</p>
					{/if}
					{#if f.count}
						<p class={helpCls}>{f.count.label}</p>
					{/if}
					<ul class="divide-y rounded-lg border">
						{#each f.dates as d, di (d.date)}
							{@const dateLabel = dateSlotLabel(d)}
							<li class="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-start sm:gap-4">
								<span class="text-sm font-medium sm:w-48 sm:shrink-0 sm:pt-2">{dateLabel}</span>
								<div class="flex flex-wrap gap-x-6 gap-y-1" role="group" aria-label={dateLabel}>
									{#each f.options as o, oi (o.value)}
										{@const k = `${d.date}:${o.value}`}
										<div class="flex min-h-9 flex-wrap items-center gap-2">
											<Checkbox
												id={fid(f, `d${di}o${oi}`)}
												checked={entries.has(k)}
												onCheckedChange={(c) => setDates(f, d.date, o.value, c === true)}
												disabled={ro}
												aria-invalid={err ? true : undefined}
											/>
											<label for={fid(f, `d${di}o${oi}`)} class="cursor-pointer text-sm"
												>{o.label}</label
											>
											{#if f.count && entries.has(k)}
												<Input
													id={fid(f, `d${di}o${oi}n`)}
													type="number"
													inputmode="numeric"
													step={1}
													min={f.count.min}
													max={f.count.max}
													autocomplete="off"
													value={entries.get(k) ?? ''}
													oninput={(e) => {
														const n = e.currentTarget.valueAsNumber;
														setDates(
															f,
															d.date,
															o.value,
															true,
															Number.isInteger(n) && n >= 0 ? n : null
														);
													}}
													{disabled}
													{readonly}
													aria-required={f.count.required || undefined}
													aria-invalid={err && entries.get(k) === null ? true : undefined}
													aria-label={t('form-builder.renderer.datesCount', {
														date: dateLabel,
														option: o.label,
														label: f.count.label
													})}
													class="h-9 w-20 md:h-8"
												/>
												{#if f.count.short}
													<span class="text-xs text-muted-foreground">{f.count.short}</span>
												{/if}
											{/if}
										</div>
									{/each}
								</div>
							</li>
						{/each}
					</ul>
					{#if err}
						<p id={fid(f, 'err')} role="alert" class={errCls}>{err}</p>
					{/if}
				</fieldset>
			{:else}
				<label for={fid(f)} class={cn(labelCls, 'block')}>{f.label}{@render req(f)}</label>
				{#if f.type === 'text' || f.type === 'email' || f.type === 'phone' || f.type === 'date'}
					<Input
						id={fid(f)}
						type={f.type === 'email'
							? 'email'
							: f.type === 'phone'
								? 'tel'
								: f.type === 'date'
									? 'date'
									: 'text'}
						inputmode={f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : undefined}
						autocomplete="off"
						value={str(f)}
						oninput={(e) => set(f, txt(e.currentTarget))}
						maxlength={f.type === 'text' ? f.maxLength : undefined}
						min={f.type === 'date' ? f.min : undefined}
						max={f.type === 'date' ? f.max : undefined}
						placeholder={f.type === 'text' ? f.placeholder : undefined}
						{disabled}
						{readonly}
						aria-required={f.required || undefined}
						aria-invalid={err ? true : undefined}
						aria-describedby={describedBy(f)}
						class="h-10 md:h-8"
					/>
				{:else if f.type === 'number'}
					<Input
						id={fid(f)}
						type="number"
						inputmode={f.integer ? 'numeric' : 'decimal'}
						step={f.integer ? 1 : 'any'}
						min={f.min}
						max={f.max}
						autocomplete="off"
						value={str(f)}
						oninput={(e) => {
							const n = e.currentTarget.valueAsNumber;
							set(f, e.currentTarget.value === '' || Number.isNaN(n) ? null : n);
						}}
						{disabled}
						{readonly}
						aria-required={f.required || undefined}
						aria-invalid={err ? true : undefined}
						aria-describedby={describedBy(f)}
						class="h-10 md:h-8"
					/>
				{:else if f.type === 'textarea'}
					<Textarea
						id={fid(f)}
						value={str(f)}
						oninput={(e) => set(f, txt(e.currentTarget))}
						maxlength={f.maxLength}
						placeholder={f.placeholder}
						autocomplete="off"
						{disabled}
						{readonly}
						rows={4}
						aria-required={f.required || undefined}
						aria-invalid={err ? true : undefined}
						aria-describedby={describedBy(f)}
					/>
					{#if f.maxLength}
						<p class="text-right text-xs text-muted-foreground tabular-nums" aria-hidden="true">
							{str(f).length} / {f.maxLength}
						</p>
					{/if}
				{:else if f.type === 'select'}
					<SelectField
						id={fid(f)}
						label={f.label}
						options={f.allowOther
							? [...f.options, { value: OTHER, label: t('form-builder.renderer.other') }]
							: f.options}
						value={selectValue(f)}
						onchange={(v) => onSelect(f, v)}
						disabled={ro}
						invalid={!!err}
						class="h-10 md:h-8"
					/>
					{#if isOther(f)}
						<Input
							id={fid(f, 'other')}
							type="text"
							autocomplete="off"
							aria-label={t('form-builder.renderer.otherLabel', { label: f.label })}
							placeholder={t('form-builder.renderer.otherPlaceholder')}
							value={str(f)}
							oninput={(e) => set(f, txt(e.currentTarget))}
							maxlength={200}
							{disabled}
							{readonly}
							aria-invalid={err ? true : undefined}
							aria-describedby={describedBy(f)}
							class="h-10 md:h-8"
						/>
					{/if}
				{:else if f.type === 'multiselect'}
					<MultiSelect
						id={fid(f)}
						label={f.label}
						options={f.options}
						value={strList(f)}
						onchange={(v) => set(f, v)}
						disabled={ro}
						invalid={!!err}
					/>
				{/if}
				{@render meta(f)}
			{/if}
		</div>
	{/each}

	{#if honeypot}
		<div
			aria-hidden="true"
			class="pointer-events-none absolute top-auto -left-[10000px] h-px w-px overflow-hidden opacity-0"
		>
			<label for="{prefix}-website">{t('form-builder.renderer.honeypot')}</label>
			<input
				id="{prefix}-website"
				type="text"
				name="website"
				tabindex={-1}
				autocomplete="off"
				bind:value={honeypotValue}
			/>
		</div>
	{/if}
</div>
