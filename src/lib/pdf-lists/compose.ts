/**
 * Gemeinsame Hilfen für Personen-Listen als PDF (rein, ohne Server-Importe; genutzt von `members`
 * und `actions`): Datum/Alter/Feldwert formatieren, Quer-Vorlage wählen, Spalten auswählen und Blöcke bauen.
 * Voreinstellungen: `presets.ts` (Mitglieder-Spaltenkatalog liegt im Modul `members`, `sheet-columns.ts`); Layout (Tabelle, Seitenumbruch): `layout.ts`.
 */

import { type FieldDefinition, type FormValue, formatDatesValue } from '$lib/forms';
import { t } from '$lib/i18n';
import { ageFromBirthDate, formatDateDe, todayBerlin } from '$lib/sdk/dates';
import type { PdfBlock } from '$lib/sdk/types';
import { buildSectionedListBlocks, type ListSection } from './layout';
import {
	normalizeSelection,
	selectedColumns,
	selectionHasSensitive,
	visibleColumns
} from './select';
import type { ListCatalog, ListColumn, ListSelection } from './types';

/** Briefkopf quer (A4 quer, 247 mm Textbreite); fehlt die Vorlage, dient `compact` in Querformat */
export const LIST_TEMPLATE = 'briefkopf-quer';
export const LIST_TEMPLATE_FALLBACK = 'compact';

/** Vorlage und Ausrichtung für `core.pdf.generate` (Briefvorlagen mit festem Layout bestimmen die Ausrichtung selbst) */
export function listTemplateInput(availableIds: string[]): {
	template: string;
	orientation: 'landscape';
} {
	return {
		template: availableIds.includes(LIST_TEMPLATE) ? LIST_TEMPLATE : LIST_TEMPLATE_FALLBACK,
		orientation: 'landscape'
	};
}

/** `2026-03-07` → `07.03.2026` (zentral in `$lib/sdk/dates`) */
export { formatDateDe };

/** Alter in Jahren am Stichtag; `null` bei ungültigem Datum oder Geburtsdatum nach dem Stichtag */
export function ageOn(birthDate: string | null | undefined, today: string): number | null {
	const age = ageFromBirthDate(birthDate, today);
	return age !== null && age >= 0 ? age : null;
}

/** Wert eines Zusatzfelds lesbar machen (Auswahl → Beschriftung, Ja/Nein, Listen mit Komma); leer → '' */
export function formatFieldValue(field: FieldDefinition | undefined, value: FormValue): string {
	if (value === null || value === undefined || value === '') return '';
	if (typeof value === 'boolean') return value ? t('pdf.lists.yes') : t('pdf.lists.no');
	const label = (v: string) => {
		const options = field && 'options' in field ? field.options : [];
		return options.find((o) => o.value === v)?.label ?? v;
	};
	if (field?.type === 'dates' && Array.isArray(value)) return formatDatesValue(field, value);
	if (Array.isArray(value)) return value.map(label).join(', ');
	if (field?.type === 'date' && typeof value === 'string') return formatDateDe(value);
	return typeof value === 'string' ? label(value) : String(value);
}

/** Heute in Europe/Berlin – Stichtag für Alter und „Stand“ */
export const todayIso = (): string => todayBerlin();

/**
 * Wählt die Spalten (Auswahl des Nutzers gegen den Katalog, ohne Auswahl „Fahrt“), blendet leere Spalten aus
 * und baut die Blöcke (je Abschnitt eine Tabelle, ab dem zweiten eine neue Seite).
 */
export function composeListBlocks(p: {
	catalog: ListCatalog;
	selection?: Partial<ListSelection>;
	sections: ListSection[];
	generatedOn: string;
}): { blocks: PdfBlock[]; selection: ListSelection; columns: ListColumn[] } {
	const selection = normalizeSelection(p.selection, p.catalog.columns, p.catalog.presets);
	const chosen = selectedColumns(selection, p.catalog.columns);
	const columns = visibleColumns(
		chosen,
		p.sections.flatMap((s) => s.rows),
		selection.hideEmpty
	);
	const blocks = buildSectionedListBlocks(p.sections, {
		columns,
		generatedOn: p.generatedOn,
		confidential: selectionHasSensitive({ columns: columns.map((c) => c.key) }, p.catalog.columns)
	});
	return { blocks, selection, columns };
}
