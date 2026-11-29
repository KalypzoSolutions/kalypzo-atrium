import { z } from 'zod';
import { getLocale, intlLocale, type Locale, t } from '$lib/i18n';
import { formatDate } from '$lib/i18n/intl';
import { todayBerlin } from '$lib/sdk/dates';
import type { FieldTypeSpec } from '../registry';
import type { DateSlot, DatesField } from '../types';
import { msg } from './shared';

/** Eintrag `Datum:Option` oder `Datum:Option=Zahl` */
const ENTRY_RE = /^(\d{4}-\d{2}-\d{2}):([A-Za-z0-9_-]{1,100})(?:=(\d{1,4}))?$/;
/** Erlaubte Zeichen eines Options-Werts (kein `:`/`=`, die trennen den Eintrag) */
export const DATES_OPTION_VALUE_RE = /^[A-Za-z0-9_-]{1,100}$/;

export interface DatesEntry {
	date: string;
	option: string;
	count: number | null;
}

/** `2027-07-06:hin=4` → `{ date, option: 'hin', count: 4 }`; ungültig → `null` */
export function parseDatesEntry(entry: string): DatesEntry | null {
	const m = ENTRY_RE.exec(entry);
	if (!m) return null;
	return { date: m[1]!, option: m[2]!, count: m[3] === undefined ? null : Number(m[3]) };
}

export function formatDatesEntry(e: DatesEntry): string {
	return e.count === null ? `${e.date}:${e.option}` : `${e.date}:${e.option}=${e.count}`;
}

/** „Mo., 06.07.2027“ (+ „ · Vortreffen“) */
export function dateSlotLabel(slot: DateSlot, locale: Locale = getLocale()): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(slot.date);
	const day = m
		? new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'short', timeZone: 'UTC' }).format(
				new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!))
			)
		: '';
	const base = day ? `${day}, ${formatDate(slot.date, slot.date, locale)}` : slot.date;
	return slot.label ? `${base} · ${slot.label}` : base;
}

/** Antwort lesbar: „Mo., 06.07.2027: Hinfahrt (4 Plätze), Rückfahrt; Di., …“ */
export function formatDatesValue(field: DatesField, value: string[]): string {
	const byDate = new Map<string, string[]>();
	for (const raw of value) {
		const e = parseDatesEntry(raw);
		if (!e) continue;
		const opt = field.options.find((o) => o.value === e.option)?.label ?? e.option;
		const unit = field.count?.short || field.count?.label || '';
		const text = e.count === null ? opt : `${opt} (${e.count}${unit ? ` ${unit}` : ''})`;
		byDate.set(e.date, [...(byDate.get(e.date) ?? []), text]);
	}
	return field.dates
		.filter((d) => byDate.has(d.date))
		.map((d) => `${dateSlotLabel(d)}: ${byDate.get(d.date)!.join(', ')}`)
		.join('; ');
}

export const datesFieldType: FieldTypeSpec<DatesField> = {
	type: 'dates',
	get label() {
		return t('forms.types.dates.label');
	},
	get description() {
		return t('forms.types.dates.description');
	},
	icon: 'calendar',
	hasValue: true,
	create: (id, key) => ({
		id,
		key,
		type: 'dates',
		label: t('forms.defaults.newField'),
		dates: [{ date: todayBerlin() }],
		options: [{ value: 'ja', label: t('forms.defaults.datesOption') }]
	}),
	schema(field) {
		const dates = new Set(field.dates.map((d) => d.date));
		const options = new Set(field.options.map((o) => o.value));
		const count = field.count;
		const min = count?.min ?? 0;
		const max = count?.max ?? 9999;
		return z
			.array(z.string(), msg('forms.validation.optionsRequired'))
			.max(dates.size * options.size, msg('forms.validation.optionsInvalid'))
			.superRefine((list, ctx) => {
				const seen = new Set<string>();
				for (const raw of list) {
					const e = parseDatesEntry(raw);
					if (!e || !dates.has(e.date) || !options.has(e.option)) {
						ctx.addIssue({ code: 'custom', message: t('forms.validation.optionsInvalid') });
						return;
					}
					const k = `${e.date}:${e.option}`;
					if (seen.has(k)) {
						ctx.addIssue({ code: 'custom', message: t('forms.validation.optionsDuplicate') });
						return;
					}
					seen.add(k);
					if (e.count === null) {
						if (count?.required) {
							ctx.addIssue({
								code: 'custom',
								message: t('forms.validation.datesCountRequired', { label: count.label })
							});
							return;
						}
						continue;
					}
					if (!count) {
						ctx.addIssue({ code: 'custom', message: t('forms.validation.optionsInvalid') });
						return;
					}
					if (e.count < min || e.count > max) {
						ctx.addIssue({
							code: 'custom',
							message: t('forms.validation.datesCountRange', {
								min: String(min),
								max: String(max)
							})
						});
						return;
					}
				}
			});
	}
};
