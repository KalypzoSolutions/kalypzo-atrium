<script lang="ts">
	import WrenchIcon from '@lucide/svelte/icons/wrench';
	import { onDestroy } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { t } from '$lib/i18n';

	/**
	 * Hinweisleiste für Konten, die trotz Wartungsmodus arbeiten dürfen: erinnert daran, dass alle anderen
	 * gerade ausgesperrt sind. Während einer Aktualisierung lädt sie die Daten nach, bis der Modus endet.
	 */
	let { reason, canManage }: { reason: 'manual' | 'update' | null; canManage: boolean } = $props();

	const timer = setInterval(() => {
		if (reason === 'update') void invalidateAll();
	}, 15_000);
	onDestroy(() => clearInterval(timer));
</script>

<div
	role="status"
	class="flex min-h-11 shrink-0 items-center gap-3 border-b border-warning-border bg-warning-muted px-4 py-2 text-sm"
>
	<WrenchIcon class="size-4 shrink-0 text-warning" aria-hidden="true" />
	<p class="min-w-0 flex-1">
		{reason === 'update' ? t('maintenance.mode.bannerUpdate') : t('maintenance.mode.bannerManual')}
	</p>
	{#if canManage && reason === 'manual'}
		<a href="/admin/settings/general#maintenance" class="shrink-0 text-link underline">
			{t('maintenance.mode.bannerLink')}
		</a>
	{/if}
</div>
