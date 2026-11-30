<script lang="ts">
	import ImageIcon from '@lucide/svelte/icons/image';
	import MinusIcon from '@lucide/svelte/icons/minus';
	import SquareIcon from '@lucide/svelte/icons/square';
	import TypeIcon from '@lucide/svelte/icons/type';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { deserialize } from '$app/forms';
	import { goto } from '$app/navigation';
	import { ConfirmDialog, FormField, PageHeader, PageTitle } from '$lib/components/layout';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { ColorPicker } from '$lib/components/ui/color-picker';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { SelectField } from '$lib/components/ui/select-field';
	import { Textarea } from '$lib/components/ui/textarea';
	import { t } from '$lib/i18n';
	import {
		DESIGN_FONTS,
		DESIGN_PLACEHOLDERS,
		type DesignElement,
		FONT_STACKS,
		IMAGE_MAX_CHARS,
		type PdfDesign,
		pageSize
	} from '$lib/pdf-designer/schema';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let id = $state(untrack(() => data.id));
	let label = $state(untrack(() => data.label));
	let description = $state(untrack(() => data.description));
	let design = $state<PdfDesign>(untrack(() => structuredClone(data.design)));
	let selectedId = $state<string | null>(null);
	let busy = $state(false);
	let deleteOpen = $state(false);
	let previewOpen = $state(false);
	let previewUrl = $state<string | null>(null);
	let previewBusy = $state(false);
	let canvasWidth = $state(0);
	let fileInput = $state<HTMLInputElement | null>(null);
	/** Bild für ein bestehendes Element ersetzen statt ein neues anzulegen */
	let replaceImageId: string | null = null;

	const page = $derived(pageSize(design.orientation));
	/** Pixel je mm auf der Arbeitsfläche */
	const scale = $derived(canvasWidth > 0 ? canvasWidth / page.width : 3);
	const selected = $derived(design.elements.find((e) => e.id === selectedId) ?? null);
	const px = (v: number) => `${v * scale}px`;
	/** 1 pt = 0,3528 mm */
	const ptPx = (pt: number) => `${pt * 0.3528 * scale}px`;
	const snap = (v: number) => Math.round(v * 2) / 2;
	const newId = () => crypto.randomUUID().slice(0, 8);

	const fontOptions = $derived(
		DESIGN_FONTS.map((f) => ({ value: f, label: t(`admin-pdf.designer.fonts.${f}`) }))
	);
	const alignOptions = $derived(
		(['left', 'center', 'right'] as const).map((a) => ({
			value: a,
			label: t(`admin-pdf.designer.align.${a}`)
		}))
	);
	const orientationOptions = $derived([
		{ value: 'portrait', label: t('admin-pdf.designer.portrait') },
		{ value: 'landscape', label: t('admin-pdf.designer.landscape') }
	]);

	function add(el: DesignElement) {
		design.elements.push(el);
		selectedId = el.id;
	}

	function addText() {
		add({
			id: newId(),
			type: 'text',
			x: design.margins.left,
			y: 15,
			w: 80,
			h: 10,
			firstPageOnly: false,
			text: t('admin-pdf.designer.defaultText'),
			font: 'carlito',
			sizePt: 12,
			bold: false,
			italic: false,
			color: '#111111',
			align: 'left'
		});
	}

	function addLine() {
		add({
			id: newId(),
			type: 'line',
			x: design.margins.left,
			y: 40,
			w: page.width - design.margins.left - design.margins.right,
			h: 1,
			firstPageOnly: false,
			orientation: 'horizontal',
			stroke: 0.3,
			color: '#333333'
		});
	}

	function addRect() {
		add({
			id: newId(),
			type: 'rect',
			x: design.margins.left,
			y: 20,
			w: 60,
			h: 30,
			firstPageOnly: false,
			stroke: 0.3,
			color: '#333333',
			fill: null,
			radius: 0
		});
	}

	function pickImage(replace: string | null) {
		replaceImageId = replace;
		fileInput?.click();
	}

	function readDataUrl(file: File): Promise<string> {
		return new Promise((resolve, reject) => {
			const r = new FileReader();
			r.onload = () => resolve(String(r.result));
			r.onerror = () => reject(r.error);
			r.readAsDataURL(file);
		});
	}

	function imageSize(src: string): Promise<{ w: number; h: number }> {
		return new Promise((resolve) => {
			const img = new Image();
			img.onload = () => resolve({ w: img.naturalWidth || 1, h: img.naturalHeight || 1 });
			img.onerror = () => resolve({ w: 1, h: 1 });
			img.src = src;
		});
	}

	async function onFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
			toast.error(t('admin-pdf.designer.imageType'));
			return;
		}
		const src = await readDataUrl(file);
		if (src.length > IMAGE_MAX_CHARS) {
			toast.error(t('admin-pdf.designer.imageTooLarge'));
			return;
		}
		const existing = design.elements.find((x) => x.id === replaceImageId);
		if (existing?.type === 'image') {
			existing.src = src;
			return;
		}
		const size = await imageSize(src);
		const w = 50;
		add({
			id: newId(),
			type: 'image',
			x: page.width - design.margins.right - w,
			y: 10,
			w,
			h: snap((w * size.h) / size.w) || 1,
			firstPageOnly: false,
			src,
			fit: 'contain'
		});
	}

	function remove(elId: string) {
		design.elements = design.elements.filter((e) => e.id !== elId);
		if (selectedId === elId) selectedId = null;
	}

	function reorder(elId: string, dir: 1 | -1) {
		const i = design.elements.findIndex((e) => e.id === elId);
		const j = i + dir;
		if (i < 0 || j < 0 || j >= design.elements.length) return;
		const list = [...design.elements];
		[list[i], list[j]] = [list[j]!, list[i]!];
		design.elements = list;
	}

	// --- Ziehen und Größe ändern -------------------------------------------------------------

	let drag: {
		el: DesignElement;
		mode: 'move' | 'resize';
		sx: number;
		sy: number;
		ox: number;
		oy: number;
		ow: number;
		oh: number;
	} | null = null;

	function startDrag(e: PointerEvent, el: DesignElement, mode: 'move' | 'resize') {
		if (e.button !== 0) return;
		e.stopPropagation();
		e.preventDefault();
		selectedId = el.id;
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		drag = { el, mode, sx: e.clientX, sy: e.clientY, ox: el.x, oy: el.y, ow: el.w, oh: el.h };
	}

	function onDrag(e: PointerEvent) {
		if (!drag) return;
		const dx = (e.clientX - drag.sx) / scale;
		const dy = (e.clientY - drag.sy) / scale;
		if (drag.mode === 'move') {
			drag.el.x = snap(drag.ox + dx);
			drag.el.y = snap(drag.oy + dy);
		} else {
			drag.el.w = Math.max(1, snap(drag.ow + dx));
			drag.el.h = Math.max(1, snap(drag.oh + dy));
		}
	}

	function endDrag() {
		drag = null;
	}

	function onKey(e: KeyboardEvent, el: DesignElement) {
		const step = e.shiftKey ? 5 : 0.5;
		const moves: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step]
		};
		const m = moves[e.key];
		if (m) {
			e.preventDefault();
			el.x = snap(el.x + m[0]);
			el.y = snap(el.y + m[1]);
		} else if (e.key === 'Delete') {
			e.preventDefault();
			remove(el.id);
		}
	}

	// --- Speichern, Vorschau, Löschen ----------------------------------------------------------

	const payload = () => JSON.stringify({ label, description, design });

	async function save() {
		if (!label.trim()) {
			toast.error(t('admin-pdf.designer.nameRequired'));
			return;
		}
		busy = true;
		try {
			const body = new FormData();
			body.set('payload', payload());
			const res = await fetch('?/save', {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			const result = deserialize(await res.text()) as {
				type: string;
				data?: { id?: string; error?: string };
			};
			if (result.type !== 'success' || !result.data?.id) {
				toast.error(result.data?.error ?? t('admin-pdf.designer.saveFailed'));
				return;
			}
			toast.success(t('admin-pdf.designer.saved'));
			if (!id) {
				id = result.data.id;
				await goto(`/admin/settings/pdf/designer/${encodeURIComponent(id)}`, {
					replaceState: true,
					noScroll: true
				});
			}
		} catch {
			toast.error(t('admin-pdf.designer.saveFailed'));
		} finally {
			busy = false;
		}
	}

	async function preview() {
		previewBusy = true;
		previewOpen = true;
		try {
			const res = await fetch('/admin/settings/pdf/designer/preview', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ label: label.trim() || '-', description, design })
			});
			if (!res.ok) throw new Error(String(res.status));
			if (previewUrl) URL.revokeObjectURL(previewUrl);
			previewUrl = URL.createObjectURL(await res.blob());
		} catch {
			previewOpen = false;
			toast.error(t('admin-pdf.designer.previewFailed'));
		} finally {
			previewBusy = false;
		}
	}

	async function destroy() {
		const res = await fetch('?/delete', {
			method: 'POST',
			body: new FormData(),
			headers: { 'x-sveltekit-action': 'true' }
		});
		const result = deserialize(await res.text()) as { type: string; data?: { error?: string } };
		if (result.type === 'redirect' || result.type === 'success') {
			toast.success(t('admin-pdf.designer.deleted'));
			await goto('/admin/settings/pdf');
		} else {
			toast.error(result.data?.error ?? t('admin-pdf.designer.saveFailed'));
		}
	}

	function insertPlaceholder(el: DesignElement, key: string) {
		if (el.type === 'text') el.text += `{${key}}`;
	}

	const num = (v: string, fallback: number) => {
		const n = Number(v.replace(',', '.'));
		return Number.isFinite(n) ? n : fallback;
	};
</script>

<PageTitle title={label || t('admin-pdf.designer.newTitle')} />

<input
	bind:this={fileInput}
	type="file"
	accept="image/png,image/jpeg,image/webp,image/gif"
	class="hidden"
	aria-hidden="true"
	tabindex="-1"
	onchange={onFile}
/>

<div class="space-y-4">
	<PageHeader
		title={label || t('admin-pdf.designer.newTitle')}
		description={t('admin-pdf.designer.description')}
	>
		{#snippet actions()}
			<Button variant="outline" href="/admin/settings/pdf">{t('admin-pdf.designer.back')}</Button>
			{#if id}
				<Button variant="outline" onclick={() => (deleteOpen = true)}>
					{t('admin-pdf.designer.delete')}
				</Button>
			{/if}
			<Button variant="outline" onclick={preview} disabled={previewBusy}>
				{t('admin-pdf.designer.preview')}
			</Button>
			<Button onclick={save} disabled={busy}>
				{busy ? t('admin-pdf.designer.saving') : t('admin-pdf.designer.save')}
			</Button>
		{/snippet}
	</PageHeader>

	<div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
		<div class="space-y-3">
			<div class="flex flex-wrap gap-2" role="toolbar" aria-label={t('admin-pdf.designer.toolbar')}>
				<Button variant="outline" size="sm" onclick={addText}>
					<TypeIcon aria-hidden="true" />{t('admin-pdf.designer.addText')}
				</Button>
				<Button variant="outline" size="sm" onclick={() => pickImage(null)}>
					<ImageIcon aria-hidden="true" />{t('admin-pdf.designer.addImage')}
				</Button>
				<Button variant="outline" size="sm" onclick={addLine}>
					<MinusIcon aria-hidden="true" />{t('admin-pdf.designer.addLine')}
				</Button>
				<Button variant="outline" size="sm" onclick={addRect}>
					<SquareIcon aria-hidden="true" />{t('admin-pdf.designer.addRect')}
				</Button>
			</div>

			<div class="overflow-auto rounded-md border bg-muted/40 p-4">
				<div
					class={[
						'mx-auto',
						design.orientation === 'landscape' ? 'max-w-[62rem]' : 'max-w-[44rem]'
					]}
				>
					<!-- Arbeitsfläche: Klick ins Leere hebt die Auswahl auf -->
					<div
						bind:clientWidth={canvasWidth}
						class="relative w-full overflow-hidden bg-white text-black shadow-sm"
						style:aspect-ratio={`${page.width} / ${page.height}`}
						role="presentation"
						onpointerdown={() => (selectedId = null)}
					>
						<!-- Textbereich des Inhalts -->
						<div
							class="pointer-events-none absolute border border-dashed border-info-border"
							style:left={px(design.margins.left)}
							style:top={px(design.margins.top)}
							style:right={px(design.margins.right)}
							style:bottom={px(design.margins.bottom)}
						>
							<span class="absolute top-1 left-1 text-xs text-info"
								>{t('admin-pdf.designer.contentArea')}</span
							>
						</div>
						{#if design.withAddress}
							<div
								class="pointer-events-none absolute border border-dashed border-warning-border"
								style:left={px(25)}
								style:top={px(50.8)}
								style:width={px(84)}
								style:height={px(40)}
							>
								<span class="absolute top-1 left-1 text-xs text-warning"
									>{t('admin-pdf.designer.addressField')}</span
								>
							</div>
						{/if}

						{#each design.elements as el (el.id)}
							{@const isSel = el.id === selectedId}
							{@const lineH = el.type === 'line' && el.orientation === 'horizontal'}
							{@const lineV = el.type === 'line' && el.orientation === 'vertical'}
							<div
								class={[
									'absolute cursor-move touch-none select-none outline-offset-1 focus-visible:outline-2 focus-visible:outline-ring',
									isSel ? 'outline-2 outline-ring' : 'hover:outline hover:outline-ring/50'
								]}
								style:left={px(el.x)}
								style:top={px(lineH ? el.y - 1 : el.y)}
								style:width={lineV ? '8px' : px(el.w)}
								style:height={lineH ? `${Math.max(el.stroke * scale, 2) + 2}px` : px(el.h)}
								role="button"
								tabindex="0"
								aria-pressed={isSel}
								aria-label={t(`admin-pdf.designer.types.${el.type}`)}
								onpointerdown={(e) => startDrag(e, el, 'move')}
								onpointermove={onDrag}
								onpointerup={endDrag}
								onpointercancel={endDrag}
								onkeydown={(e) => onKey(e, el)}
								onfocus={() => (selectedId = el.id)}
							>
								{#if el.type === 'text'}
									<div
										class="h-full w-full overflow-hidden whitespace-pre-wrap"
										style:font-family={FONT_STACKS[el.font]}
										style:font-size={ptPx(el.sizePt)}
										style:line-height="1.25"
										style:font-weight={el.bold ? 700 : 400}
										style:font-style={el.italic ? 'italic' : 'normal'}
										style:color={el.color}
										style:text-align={el.align}
									>
										{el.text}
									</div>
								{:else if el.type === 'image'}
									<img
										src={el.src}
										alt=""
										draggable="false"
										class="h-full w-full"
										style:object-fit={el.fit}
									/>
								{:else if el.type === 'line'}
									<div
										class="absolute"
										style:left="0"
										style:top={lineH ? '1px' : '0'}
										style:width={lineH ? '100%' : '0'}
										style:height={lineH ? '0' : '100%'}
										style:border-top={lineH ? `${px(el.stroke)} solid ${el.color}` : undefined}
										style:border-left={lineV ? `${px(el.stroke)} solid ${el.color}` : undefined}
									></div>
								{:else if el.type === 'rect'}
									<div
										class="h-full w-full"
										style:border={el.stroke > 0 ? `${px(el.stroke)} solid ${el.color}` : 'none'}
										style:background={el.fill ?? 'transparent'}
										style:border-radius={px(el.radius)}
									></div>
								{/if}
								{#if isSel}
									<!-- Griff zum Ändern der Größe -->
									<span
										class="absolute -right-1.5 -bottom-1.5 size-3 cursor-nwse-resize rounded-sm border border-background bg-primary"
										role="presentation"
										onpointerdown={(e) => startDrag(e, el, 'resize')}
										onpointermove={onDrag}
										onpointerup={endDrag}
										onpointercancel={endDrag}
									></span>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			</div>
			<p class="text-xs text-muted-foreground">{t('admin-pdf.designer.hint')}</p>
		</div>

		<div class="space-y-4">
			{#if selected}
				{@const el = selected}
				<Card.Root>
					<Card.Header>
						<Card.Title>{t(`admin-pdf.designer.types.${el.type}`)}</Card.Title>
					</Card.Header>
					<Card.Content class="space-y-4">
						<div class="grid grid-cols-2 gap-3">
							{#each [
								['x', 'X'],
								['y', 'Y'],
								['w', t('admin-pdf.designer.width')],
								['h', t('admin-pdf.designer.height')]
							] as [key, name] (key)}
								<FormField id={`el-${key}`} label={`${name} (mm)`}>
									<Input
										id={`el-${key}`}
										type="number"
										step="0.5"
										value={el[key as 'x' | 'y' | 'w' | 'h']}
										onchange={(e) => {
											const k = key as 'x' | 'y' | 'w' | 'h';
											el[k] = num(e.currentTarget.value, el[k]);
										}}
									/>
								</FormField>
							{/each}
						</div>

						{#if el.type === 'text'}
							<FormField id="el-text" label={t('admin-pdf.designer.text')}>
								<Textarea id="el-text" rows={4} bind:value={el.text} />
							</FormField>
							<div class="space-y-1.5">
								<p class="text-xs text-muted-foreground">
									{t('admin-pdf.designer.placeholders')}
								</p>
								<div class="flex flex-wrap gap-1.5">
									{#each DESIGN_PLACEHOLDERS as p (p)}
										<Button
											variant="outline"
											size="sm"
											onclick={() => insertPlaceholder(el, p)}
											title={t(`admin-pdf.designer.placeholder.${p}`)}
										>
											{`{${p}}`}
										</Button>
									{/each}
								</div>
							</div>
							<div class="grid grid-cols-2 gap-3">
								<FormField id="el-font" label={t('admin-pdf.designer.font')}>
									<SelectField
										id="el-font"
										label={t('admin-pdf.designer.font')}
										options={fontOptions}
										value={el.font}
										onchange={(v) => v && (el.font = v as typeof el.font)}
									/>
								</FormField>
								<FormField id="el-size" label={t('admin-pdf.designer.size')}>
									<Input
										id="el-size"
										type="number"
										step="0.5"
										min="4"
										max="144"
										value={el.sizePt}
										onchange={(e) =>
											(el.sizePt = Math.min(
												144,
												Math.max(4, num(e.currentTarget.value, el.sizePt))
											))}
									/>
								</FormField>
								<FormField id="el-align" label={t('admin-pdf.designer.alignLabel')}>
									<SelectField
										id="el-align"
										label={t('admin-pdf.designer.alignLabel')}
										options={alignOptions}
										value={el.align}
										onchange={(v) => v && (el.align = v as typeof el.align)}
									/>
								</FormField>
								<FormField id="el-color" label={t('admin-pdf.designer.color')}>
									<ColorPicker
										id="el-color"
										label={t('admin-pdf.designer.color')}
										value={el.color}
										onchange={(v) => v && (el.color = v)}
									/>
								</FormField>
							</div>
							<div class="flex flex-wrap gap-4 text-sm">
								<label class="flex items-center gap-2">
									<Checkbox checked={el.bold} onCheckedChange={(v) => (el.bold = v)} />
									{t('admin-pdf.designer.bold')}
								</label>
								<label class="flex items-center gap-2">
									<Checkbox checked={el.italic} onCheckedChange={(v) => (el.italic = v)} />
									{t('admin-pdf.designer.italic')}
								</label>
							</div>
						{:else if el.type === 'image'}
							<FormField id="el-fit" label={t('admin-pdf.designer.fit')}>
								<SelectField
									id="el-fit"
									label={t('admin-pdf.designer.fit')}
									options={[
										{ value: 'contain', label: t('admin-pdf.designer.fitContain') },
										{ value: 'cover', label: t('admin-pdf.designer.fitCover') }
									]}
									value={el.fit}
									onchange={(v) => v && (el.fit = v as typeof el.fit)}
								/>
							</FormField>
							<Button variant="outline" size="sm" onclick={() => pickImage(el.id)}>
								{t('admin-pdf.designer.replaceImage')}
							</Button>
						{:else if el.type === 'line'}
							<FormField id="el-orient" label={t('admin-pdf.designer.direction')}>
								<SelectField
									id="el-orient"
									label={t('admin-pdf.designer.direction')}
									options={[
										{ value: 'horizontal', label: t('admin-pdf.designer.horizontal') },
										{ value: 'vertical', label: t('admin-pdf.designer.vertical') }
									]}
									value={el.orientation}
									onchange={(v) => v && (el.orientation = v as typeof el.orientation)}
								/>
							</FormField>
						{/if}

						{#if el.type === 'line' || el.type === 'rect'}
							<div class="grid grid-cols-2 gap-3">
								<FormField id="el-stroke" label={t('admin-pdf.designer.stroke')}>
									<Input
										id="el-stroke"
										type="number"
										step="0.1"
										min={el.type === 'line' ? '0.1' : '0'}
										max="10"
										value={el.stroke}
										onchange={(e) =>
											(el.stroke = Math.min(
												10,
												Math.max(
													el.type === 'line' ? 0.1 : 0,
													num(e.currentTarget.value, el.stroke)
												)
											))}
									/>
								</FormField>
								<FormField id="el-lcolor" label={t('admin-pdf.designer.lineColor')}>
									<ColorPicker
										id="el-lcolor"
										label={t('admin-pdf.designer.lineColor')}
										value={el.color}
										onchange={(v) => v && (el.color = v)}
									/>
								</FormField>
							</div>
						{/if}
						{#if el.type === 'rect'}
							<div class="grid grid-cols-2 gap-3">
								<FormField id="el-fill" label={t('admin-pdf.designer.fill')}>
									<ColorPicker
										id="el-fill"
										label={t('admin-pdf.designer.fill')}
										value={el.fill}
										allowClear
										onchange={(v) => (el.fill = v)}
									/>
								</FormField>
								<FormField id="el-radius" label={t('admin-pdf.designer.radius')}>
									<Input
										id="el-radius"
										type="number"
										step="0.5"
										min="0"
										max="50"
										value={el.radius}
										onchange={(e) =>
											(el.radius = Math.min(
												50,
												Math.max(0, num(e.currentTarget.value, el.radius))
											))}
									/>
								</FormField>
							</div>
						{/if}

						<label class="flex items-center gap-2 text-sm">
							<Checkbox
								checked={el.firstPageOnly}
								onCheckedChange={(v) => (el.firstPageOnly = v)}
							/>
							{t('admin-pdf.designer.firstPageOnly')}
						</label>

						<div class="flex flex-wrap gap-2 border-t pt-3">
							<Button variant="outline" size="sm" onclick={() => reorder(el.id, 1)}>
								{t('admin-pdf.designer.forward')}
							</Button>
							<Button variant="outline" size="sm" onclick={() => reorder(el.id, -1)}>
								{t('admin-pdf.designer.backward')}
							</Button>
							<Button variant="destructive" size="sm" onclick={() => remove(el.id)}>
								{t('admin-pdf.designer.removeElement')}
							</Button>
						</div>
					</Card.Content>
				</Card.Root>
			{/if}

			<Card.Root>
				<Card.Header>
					<Card.Title>{t('admin-pdf.designer.templateSettings')}</Card.Title>
				</Card.Header>
				<Card.Content class="space-y-4">
					<FormField id="tpl-label" label={t('admin-pdf.designer.name')} required>
						<Input id="tpl-label" maxlength={80} bind:value={label} />
					</FormField>
					<FormField id="tpl-desc" label={t('admin-pdf.designer.templateDescription')}>
						<Input id="tpl-desc" maxlength={300} bind:value={description} />
					</FormField>
					{#if id}
						<p class="text-xs text-muted-foreground">
							{t('admin-pdf.designer.idLabel')} <span class="font-mono">{id}</span>
						</p>
					{/if}
					<FormField id="tpl-orient" label={t('admin-pdf.designer.orientation')}>
						<SelectField
							id="tpl-orient"
							label={t('admin-pdf.designer.orientation')}
							options={orientationOptions}
							value={design.orientation}
							onchange={(v) => {
								if (!v) return;
								design.orientation = v as PdfDesign['orientation'];
								if (v === 'landscape') design.withAddress = false;
							}}
						/>
					</FormField>
					<label class="flex items-center gap-2 text-sm">
						<Checkbox
							checked={design.withAddress}
							disabled={design.orientation === 'landscape'}
							onCheckedChange={(v) => (design.withAddress = v)}
						/>
						{t('admin-pdf.designer.withAddress')}
					</label>
					<div>
						<p class="mb-2 text-sm font-medium">{t('admin-pdf.designer.margins')}</p>
						<div class="grid grid-cols-2 gap-3">
							{#each ['top', 'right', 'bottom', 'left'] as const as side (side)}
								<FormField id={`m-${side}`} label={t(`admin-pdf.designer.margin.${side}`)}>
									<Input
										id={`m-${side}`}
										type="number"
										step="1"
										min="0"
										max={side === 'top' || side === 'bottom' ? '150' : '100'}
										value={design.margins[side]}
										onchange={(e) =>
											(design.margins[side] = Math.max(
												0,
												num(e.currentTarget.value, design.margins[side])
											))}
									/>
								</FormField>
							{/each}
						</div>
					</div>
				</Card.Content>
			</Card.Root>
		</div>
	</div>
</div>

<ConfirmDialog
	bind:open={deleteOpen}
	title={t('admin-pdf.designer.deleteTitle')}
	description={t('admin-pdf.designer.deleteDescription', { name: label })}
	confirmLabel={t('admin-pdf.designer.delete')}
	destructive
	onconfirm={destroy}
/>

<Dialog.Root bind:open={previewOpen}>
	<Dialog.Content class="sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>{t('admin-pdf.designer.preview')}</Dialog.Title>
			<Dialog.Description>{t('admin-pdf.designer.previewDescription')}</Dialog.Description>
		</Dialog.Header>
		<div class="max-h-[75dvh] overflow-auto rounded-md border bg-white">
			{#if previewBusy || !previewUrl}
				<p class="p-6 text-sm text-muted-foreground">{t('admin-pdf.designer.previewLoading')}</p>
			{:else}
				<img src={previewUrl} alt={t('admin-pdf.designer.preview')} class="w-full" />
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
