import { describe, expect, it } from 'bun:test';
import {
	type DatesField,
	dateSlotLabel,
	emptyValues,
	type FormDefinition,
	formatDatesValue,
	formDefinitionSchema,
	getFieldType,
	parseDatesEntry,
	validateFormValues
} from '$lib/forms';
import { formatFieldValue } from '$lib/pdf-lists/compose';

const field = (extra: Partial<DatesField> = {}): DatesField => ({
	id: 'f1',
	key: 'termine',
	type: 'dates',
	label: 'Wann kannst du?',
	dates: [{ date: '2027-07-05' }, { date: '2027-07-06', label: 'Vortreffen' }],
	options: [
		{ value: 'hin', label: 'Hinfahrt' },
		{ value: 'rueck', label: 'Rückfahrt' }
	],
	...extra
});
const def = (f: DatesField): FormDefinition => ({ version: 1, fields: [f] });
const COUNT = { label: 'Wie viele Personen?', short: 'Plätze', min: 1, max: 9, required: true };

function check(f: DatesField, value: unknown) {
	return validateFormValues(def(f), { termine: value });
}

describe('Terminabfrage: Antworten', () => {
	it('nimmt gültige Häkchen an, leer ohne Pflicht → null', () => {
		const r = check(field(), ['2027-07-05:hin', '2027-07-06:rueck']);
		expect(r).toEqual({ ok: true, values: { termine: ['2027-07-05:hin', '2027-07-06:rueck'] } });
		expect(check(field(), [])).toEqual({ ok: true, values: { termine: null } });
	});

	it('Pflicht: mindestens ein Häkchen', () => {
		const r = check(field({ required: true }), []);
		expect(r.ok).toBe(false);
	});

	it('lehnt unbekannte Termine, Optionen, Formate und Doppelte ab', () => {
		for (const bad of [
			['2027-07-07:hin'],
			['2027-07-05:vielleicht'],
			['2027-07-05'],
			['2027-07-05:hin', '2027-07-05:hin'],
			'2027-07-05:hin',
			[5]
		]) {
			expect(check(field(), bad).ok).toBe(false);
		}
	});

	it('Zahl je Häkchen: Pflicht, Grenzen, nur mit Nachfrage', () => {
		const withCount = field({ count: COUNT });
		expect(check(withCount, ['2027-07-05:hin=4', '2027-07-05:rueck=2']).ok).toBe(true);
		expect(check(withCount, ['2027-07-05:hin']).ok).toBe(false);
		expect(check(withCount, ['2027-07-05:hin=0']).ok).toBe(false);
		expect(check(withCount, ['2027-07-05:hin=10']).ok).toBe(false);
		expect(check(field({ count: { ...COUNT, required: false } }), ['2027-07-05:hin']).ok).toBe(
			true
		);
		expect(check(field(), ['2027-07-05:hin=4']).ok).toBe(false);
	});

	it('Startwert ist eine leere Liste', () => {
		expect(emptyValues(def(field()))).toEqual({ termine: [] });
	});
});

describe('Terminabfrage: Definition', () => {
	const valid = (f: unknown) => formDefinitionSchema.safeParse({ version: 1, fields: [f] }).success;

	it('create() ist gültig (ein Termin, Häkchen „Kann ich“)', () => {
		const f = getFieldType('dates').create('id1', 'k1') as DatesField;
		expect(f.dates).toHaveLength(1);
		expect(f.options).toHaveLength(1);
		expect(valid(f)).toBe(true);
	});

	it('prüft Termine, Optionswerte und Nachfrage', () => {
		expect(valid(field({ count: COUNT }))).toBe(true);
		expect(valid(field({ dates: [] }))).toBe(false);
		expect(valid(field({ dates: [{ date: '2027-07-05' }, { date: '2027-07-05' }] }))).toBe(false);
		expect(valid(field({ dates: [{ date: '05.07.2027' }] }))).toBe(false);
		expect(valid(field({ options: [{ value: 'a:b', label: 'X' }] }))).toBe(false);
		expect(valid(field({ options: [{ value: 'a=1', label: 'X' }] }))).toBe(false);
		expect(valid(field({ count: { ...COUNT, label: '' } }))).toBe(false);
		expect(valid(field({ count: { ...COUNT, min: 5, max: 2 } }))).toBe(false);
	});
});

describe('Terminabfrage: Anzeige', () => {
	it('parst Einträge', () => {
		expect(parseDatesEntry('2027-07-05:hin=4')).toEqual({
			date: '2027-07-05',
			option: 'hin',
			count: 4
		});
		expect(parseDatesEntry('2027-07-05:hin')).toEqual({
			date: '2027-07-05',
			option: 'hin',
			count: null
		});
		expect(parseDatesEntry('kaputt')).toBeNull();
	});

	it('Termin mit Wochentag und Zusatz', () => {
		// Wochentag-Kürzel je nach ICU „Mo“ oder „Mo.“
		expect(dateSlotLabel({ date: '2027-07-05' }, 'de')).toMatch(/^Mo\.?, 05\.07\.2027$/);
		expect(dateSlotLabel({ date: '2027-07-06', label: 'Vortreffen' }, 'de')).toMatch(
			/^Di\.?, 06\.07\.2027 · Vortreffen$/
		);
	});

	it('Antwort als Text (auch über formatFieldValue für Listen/PDF)', () => {
		const f = field({ count: COUNT });
		const value = ['2027-07-06:rueck=2', '2027-07-05:hin=4', '2027-07-05:rueck=3'];
		const text =
			'Mo., 05.07.2027: Hinfahrt (4 Plätze), Rückfahrt (3 Plätze); Di., 06.07.2027 · Vortreffen: Rückfahrt (2 Plätze)';
		const noDots = (v: string) => v.replace(/(Mo|Di)\.,/g, '$1,');
		expect(noDots(formatDatesValue(f, value))).toBe(noDots(text));
		expect(formatFieldValue(f, value)).toBe(formatDatesValue(f, value));
	});
});
