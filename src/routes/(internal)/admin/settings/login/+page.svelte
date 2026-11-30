<script lang="ts">
	import Copy from '@lucide/svelte/icons/copy';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import { enhance } from '$app/forms';
	import {
		ConfirmDialog,
		EmptyState,
		FormField,
		PageTitle,
		ProviderIcon
	} from '$lib/components/layout';
	import { Alert, AlertDescription } from '$lib/components/ui/alert';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Switch } from '$lib/components/ui/switch';
	import { t } from '$lib/i18n';
	import { submitHandler } from '../../_shared/form-utils';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	type Oidc = PageData['oidc'][number];

	let busy = $state<string | null>(null);
	let dialogOpen = $state(false);
	let editing = $state<Oidc | null>(null);
	let deleteOpen = $state(false);
	let toDelete = $state<Oidc | null>(null);
	let deleteForm = $state<HTMLFormElement | null>(null);

	const handler = (key: string, after?: () => void) =>
		submitHandler({ busy: (b) => (busy = b ? key : null), success: () => after?.() });

	function openDialog(p: Oidc | null) {
		editing = p;
		dialogOpen = true;
	}

	async function copy(url: string) {
		try {
			await navigator.clipboard.writeText(url);
			toast.success(t('admin-settings.login.copied'));
		} catch {
			toast.error(t('admin-settings.login.copyFailed'));
		}
	}
</script>

<PageTitle title={t('admin-settings.login.pageTitle')} />

{#snippet callback(url: string, id: string)}
	<div>
		<div class="mb-1 text-xs text-muted-foreground" id="{id}-cb">
			{t('admin-settings.login.callbackUrl')}
		</div>
		<div class="flex items-center gap-2">
			<code class="block min-w-0 flex-1 rounded-md bg-muted px-3 py-2 text-xs break-all"
				>{url}</code
			>
			<Button
				type="button"
				variant="outline"
				size="icon"
				aria-label={t('admin-settings.login.copy')}
				aria-describedby="{id}-cb"
				onclick={() => copy(url)}
			>
				<Copy />
			</Button>
		</div>
	</div>
{/snippet}

<div class="space-y-6">
	<Alert variant="info">
		<AlertDescription>{t('admin-settings.login.intro')}</AlertDescription>
	</Alert>

	{#if !data.canEdit}
		<p class="text-sm text-muted-foreground">{t('admin-settings.login.readOnly')}</p>
	{/if}

	<section class="space-y-4" aria-labelledby="builtin-title">
		<h2 id="builtin-title" class="text-section">{t('admin-settings.login.builtinTitle')}</h2>
		<div class="grid gap-4 lg:grid-cols-2">
			{#each data.builtin as p (p.id)}
				<Card.Root>
					<form
						method="POST"
						action="?/saveBuiltin"
						use:enhance={handler(p.id)}
						class="flex h-full flex-col"
					>
						<input type="hidden" name="id" value={p.id} />
						<Card.Header>
							<div class="flex items-center justify-between gap-3">
								<Card.Title level={3} class="flex items-center gap-2">
									<ProviderIcon provider={p.id} class="size-5" />
									{p.name}
								</Card.Title>
								<div class="flex items-center gap-2">
									<label for="{p.id}-enabled" class="text-sm text-muted-foreground">
										{t('admin-settings.login.enabled')}
									</label>
									<Switch
										id="{p.id}-enabled"
										name="enabled"
										checked={p.enabled}
										disabled={!data.canEdit}
									/>
								</div>
							</div>
						</Card.Header>
						<Card.Content class="flex-1 space-y-4 pt-4">
							<FormField label={t('admin-settings.login.clientId')} id="{p.id}-clientId">
								<Input
									id="{p.id}-clientId"
									name="clientId"
									value={p.clientId}
									maxlength={500}
									autocomplete="off"
									disabled={!data.canEdit}
								/>
							</FormField>
							<FormField
								label={t('admin-settings.login.clientSecret')}
								id="{p.id}-secret"
								hint={p.secretSet ? t('admin-settings.login.secretKept') : undefined}
							>
								<Input
									id="{p.id}-secret"
									name="clientSecret"
									type="password"
									autocomplete="new-password"
									placeholder={p.secretSet ? '••••••••' : ''}
									disabled={!data.canEdit}
								/>
							</FormField>
							{#if p.secretSet && data.canEdit}
								<div class="flex items-center gap-2 text-sm">
									<Checkbox id="{p.id}-clear" name="clearSecret" />
									<label for="{p.id}-clear">{t('admin-settings.login.clearSecret')}</label>
								</div>
							{/if}
							{#if p.id === 'microsoft'}
								<FormField
									label={t('admin-settings.login.tenantId')}
									id="{p.id}-tenant"
									hint={t('admin-settings.login.tenantHint')}
								>
									<Input
										id="{p.id}-tenant"
										name="tenantId"
										value={p.tenantId}
										placeholder={t('admin-settings.login.tenantPlaceholder')}
										disabled={!data.canEdit}
									/>
								</FormField>
							{/if}
							{#if p.id === 'gitlab'}
								<FormField
									label={t('admin-settings.login.issuer')}
									id="{p.id}-issuer"
									hint={t('admin-settings.login.issuerHint')}
								>
									<Input
										id="{p.id}-issuer"
										name="issuer"
										type="url"
										value={p.issuer}
										placeholder={t('admin-settings.login.issuerPlaceholder')}
										disabled={!data.canEdit}
									/>
								</FormField>
							{/if}
							{@render callback(p.callbackUrl, p.id)}
						</Card.Content>
						{#if data.canEdit}
							<Card.Footer class="justify-end">
								<Button type="submit" disabled={busy === p.id}>
									{busy === p.id ? t('admin-settings.form.saving') : t('admin-settings.form.save')}
								</Button>
							</Card.Footer>
						{/if}
					</form>
				</Card.Root>
			{/each}
		</div>
	</section>

	<Card.Root>
		<Card.Header>
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div class="space-y-1.5">
					<Card.Title>{t('admin-settings.login.oidcTitle')}</Card.Title>
					<Card.Description>{t('admin-settings.login.oidcDescription')}</Card.Description>
				</div>
				{#if data.canEdit}
					<Button onclick={() => openDialog(null)}>
						<Plus />
						{t('admin-settings.login.addOidc')}
					</Button>
				{/if}
			</div>
		</Card.Header>
		<Card.Content>
			{#if data.oidc.length === 0}
				<EmptyState
					title={t('admin-settings.login.oidcEmptyTitle')}
					description={t('admin-settings.login.oidcEmpty')}
				/>
			{:else}
				<ul class="divide-y rounded-lg border">
					{#each data.oidc as p (p.id)}
						<li class="flex flex-wrap items-center gap-3 p-3">
							<ProviderIcon provider={p.providerId} icon={p.icon} class="size-5" />
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-center gap-2 font-medium">
									{p.name}
									{#if !p.enabled}
										<Badge variant="secondary">{t('admin-settings.login.disabled')}</Badge>
									{:else if p.unreachable}
										<Badge variant="warning">{t('admin-settings.login.unreachable')}</Badge>
									{:else}
										<Badge variant="success">{t('admin-settings.login.active')}</Badge>
									{/if}
								</div>
								<div class="truncate text-xs text-muted-foreground">{p.discoveryUrl}</div>
							</div>
							<Button
								variant="outline"
								size="icon"
								aria-label={t('admin-settings.login.copyCallback', { name: p.name })}
								onclick={() => copy(p.callbackUrl)}
							>
								<Copy />
							</Button>
							{#if data.canEdit}
								<Button
									variant="outline"
									size="icon"
									aria-label={t('admin-settings.login.edit', { name: p.name })}
									onclick={() => openDialog(p)}
								>
									<Pencil />
								</Button>
								<Button
									variant="outline"
									size="icon"
									aria-label={t('admin-settings.login.delete', { name: p.name })}
									onclick={() => {
										toDelete = p;
										deleteOpen = true;
									}}
								>
									<Trash2 />
								</Button>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</Card.Content>
	</Card.Root>
</div>

<Dialog.Root bind:open={dialogOpen}>
	<Dialog.Content class="sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>
				{editing ? t('admin-settings.login.editTitle') : t('admin-settings.login.addTitle')}
			</Dialog.Title>
			<Dialog.Description>{t('admin-settings.login.dialogDescription')}</Dialog.Description>
		</Dialog.Header>
		{#key editing?.id ?? 'new'}
			<form
				method="POST"
				action="?/saveOidc"
				class="space-y-4"
				use:enhance={handler('oidc', () => (dialogOpen = false))}
			>
				<input type="hidden" name="id" value={editing?.id ?? ''} />
				<FormField label={t('admin-settings.login.name')} id="oidc-name" required>
					<Input
						id="oidc-name"
						name="name"
						required
						maxlength={60}
						value={editing?.name ?? ''}
						placeholder={t('admin-settings.login.namePlaceholder')}
					/>
				</FormField>
				<FormField
					label={t('admin-settings.login.discoveryUrl')}
					id="oidc-discovery"
					hint={t('admin-settings.login.discoveryHint')}
					required
				>
					<Input
						id="oidc-discovery"
						name="discoveryUrl"
						type="url"
						required
						value={editing?.discoveryUrl ?? ''}
						placeholder={t('admin-settings.login.discoveryPlaceholder')}
					/>
				</FormField>
				<FormField label={t('admin-settings.login.clientId')} id="oidc-client" required>
					<Input
						id="oidc-client"
						name="clientId"
						required
						maxlength={500}
						autocomplete="off"
						value={editing?.clientId ?? ''}
					/>
				</FormField>
				<FormField
					label={t('admin-settings.login.clientSecret')}
					id="oidc-secret"
					hint={editing?.secretSet
						? t('admin-settings.login.secretKept')
						: t('admin-settings.login.secretOptional')}
				>
					<Input
						id="oidc-secret"
						name="clientSecret"
						type="password"
						autocomplete="new-password"
						placeholder={editing?.secretSet ? '••••••••' : ''}
					/>
				</FormField>
				{#if editing?.secretSet}
					<div class="flex items-center gap-2 text-sm">
						<Checkbox id="oidc-clear" name="clearSecret" />
						<label for="oidc-clear">{t('admin-settings.login.clearSecret')}</label>
					</div>
				{/if}
				<FormField
					label={t('admin-settings.login.scopes')}
					id="oidc-scopes"
					hint={t('admin-settings.login.scopesHint')}
				>
					<Input
						id="oidc-scopes"
						name="scopes"
						value={(editing?.scopes ?? ['openid', 'email', 'profile']).join(' ')}
					/>
				</FormField>
				<div class="flex items-center gap-2 text-sm">
					<Switch id="oidc-enabled" name="enabled" checked={editing?.enabled ?? true} />
					<label for="oidc-enabled">{t('admin-settings.login.enabled')}</label>
				</div>
				{#if editing}
					{@render callback(editing.callbackUrl, 'oidc-dialog')}
				{:else}
					<p class="text-xs text-muted-foreground">{t('admin-settings.login.callbackAfterSave')}</p>
				{/if}
				<Dialog.Footer>
					<Button type="button" variant="outline" onclick={() => (dialogOpen = false)}>
						{t('admin-settings.login.cancel')}
					</Button>
					<Button type="submit" disabled={busy === 'oidc'}>
						{busy === 'oidc' ? t('admin-settings.form.saving') : t('admin-settings.form.save')}
					</Button>
				</Dialog.Footer>
			</form>
		{/key}
	</Dialog.Content>
</Dialog.Root>

<form method="POST" action="?/deleteOidc" bind:this={deleteForm} use:enhance={handler('delete')}>
	<input type="hidden" name="id" value={toDelete?.id ?? ''} />
</form>

<ConfirmDialog
	bind:open={deleteOpen}
	title={t('admin-settings.login.deleteTitle', { name: toDelete?.name ?? '' })}
	description={t('admin-settings.login.deleteDescription')}
	confirmLabel={t('admin-settings.login.deleteConfirm')}
	destructive
	onconfirm={() => deleteForm?.requestSubmit()}
/>
