<script lang="ts">
	// Zuordnung „Wert beim Anbieter → Rolle“; sendet je Zeile `mapValue` und `mapRole` mit dem Formular.
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { SelectField } from '$lib/components/ui/select-field';
	import { t } from '$lib/i18n';

	let {
		id,
		mappings,
		roles,
		hint,
		placeholder,
		disabled = false
	}: {
		id: string;
		mappings: { value: string; roleId: string }[];
		roles: { id: string; name: string }[];
		hint: string;
		placeholder: string;
		disabled?: boolean;
	} = $props();

	// Startwert aus den Props, danach lokal bearbeitet
	// svelte-ignore state_referenced_locally
	let rows = $state(mappings.map((m) => ({ ...m })));
	const options = $derived(roles.map((r) => ({ value: r.id, label: r.name })));
</script>

<fieldset class="space-y-2" aria-describedby="{id}-map-hint">
	<legend class="text-sm font-medium">{t('admin-settings.login.roleMappings')}</legend>
	<p id="{id}-map-hint" class="text-xs text-muted-foreground">{hint}</p>
	{#each rows as row, i (row)}
		<div class="flex items-center gap-2">
			<Input
				name="mapValue"
				bind:value={row.value}
				maxlength={200}
				{placeholder}
				aria-label={t('admin-settings.login.mapValue')}
				class="min-w-0 flex-1"
				{disabled}
			/>
			<input type="hidden" name="mapRole" value={row.roleId} />
			<SelectField
				{options}
				value={row.roleId || null}
				onchange={(v) => (row.roleId = v ?? '')}
				label={t('admin-settings.login.mapRole')}
				placeholder={t('admin-settings.login.mapRole')}
				class="w-44"
				{disabled}
			/>
			<Button
				type="button"
				variant="outline"
				size="icon"
				aria-label={t('admin-settings.login.mapRemove')}
				onclick={() => rows.splice(i, 1)}
				{disabled}
			>
				<Trash2 />
			</Button>
		</div>
	{/each}
	{#if !disabled}
		<Button
			type="button"
			variant="outline"
			size="sm"
			onclick={() => rows.push({ value: '', roleId: '' })}
		>
			<Plus />
			{t('admin-settings.login.mapAdd')}
		</Button>
	{/if}
</fieldset>
