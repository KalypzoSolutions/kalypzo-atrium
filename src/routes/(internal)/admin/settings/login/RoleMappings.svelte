<script lang="ts">
	// Zuordnung „Wert beim Anbieter → Rolle“; sendet je Zeile `mapValue` und `mapRole` mit dem Formular,
	// dazu `restrictToMappings` und `allowSignUp` (Zugang über den Anbieter).
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import { SelectField } from '$lib/components/ui/select-field';
	import { t } from '$lib/i18n';

	let {
		id,
		mappings,
		roles,
		hint,
		placeholder,
		restrictToMappings = false,
		allowSignUp = false,
		oidc = false,
		disabled = false
	}: {
		id: string;
		mappings: { value: string; roleId: string }[];
		roles: { id: string; name: string }[];
		hint: string;
		placeholder: string;
		restrictToMappings?: boolean;
		allowSignUp?: boolean;
		/** Eigener OIDC-Anbieter: Registrierung auch ohne Einschränkung möglich */
		oidc?: boolean;
		disabled?: boolean;
	} = $props();

	// Startwert aus den Props, danach lokal bearbeitet
	// svelte-ignore state_referenced_locally
	let rows = $state(mappings.map((m) => ({ ...m })));
	// svelte-ignore state_referenced_locally
	let restrict = $state(restrictToMappings);
	// svelte-ignore state_referenced_locally
	let signUp = $state(allowSignUp);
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
	<div class="flex items-center gap-2 pt-2 text-sm">
		<Checkbox id="{id}-restrict" name="restrictToMappings" bind:checked={restrict} {disabled} />
		<label for="{id}-restrict">{t('admin-settings.login.restrictToMappings')}</label>
	</div>
	<div class="flex items-center gap-2 text-sm">
		<Checkbox
			id="{id}-signup"
			name="allowSignUp"
			bind:checked={signUp}
			disabled={disabled || (!oidc && !restrict)}
		/>
		<label for="{id}-signup">{t('admin-settings.login.allowSignUp')}</label>
	</div>
	<p class="text-xs text-muted-foreground">
		{t(oidc ? 'admin-settings.login.accessHintOidc' : 'admin-settings.login.accessHint')}
	</p>
</fieldset>
