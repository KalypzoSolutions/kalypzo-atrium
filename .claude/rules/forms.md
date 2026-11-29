---
paths:
  - "src/lib/forms/**"
  - "src/lib/components/forms/**"
  - "modules/**/form*"
---

# Formular-Builder (wiederverwendbar) – Entwurf und Regeln

Anforderung des Nutzers: Der Formular-Builder ist **eine eigenständige, modulare Komponente**, die auch in anderen
Modulen (und später im Core) eingesetzt werden kann – nicht fest im Modul `actions` verdrahtet. „Wie Google Forms“:
Felder anlegen, sortieren, Pflicht markieren, Vorschau, öffentliche Ausgabe. Erste Nutzung: Anmeldelink der Aktionen (Phase 3).

## Schichtung
```
src/lib/forms/                    framework-neutral, KEINE Modul- oder Server-Imports (läuft Browser + Server)
  types.ts                        FormDefinition, FieldDefinition (Union nach `type`), FieldValue, FormValues
  registry.ts                     Feldtypen-Registry: registerFieldType({ type, label, icon, create(), schema(field) })
  schema.ts                       buildFormSchema(def) → Zod-Schema; validateValues(def, values) → { ok, values, errors }
  conditions.ts                   (optional) showIf-Auswertung
  field-types/*.ts                text, textarea, number, email, phone, date, select, multiselect, boolean, info, section, consent, dates
src/lib/components/forms/         UI auf Basis der Core-Bausteine
  FormRenderer.svelte             rendert eine FormDefinition (Eingabe + Fehler) – für Vorschau UND öffentliche Seite
  FormBuilder.svelte              Editor: Felder hinzufügen/sortieren/bearbeiten/löschen, Vorschau-Umschalter
  FieldEditor.svelte              Eigenschaften eines Feldes (Label, Hilfetext, Pflicht, Optionen, Länge …)
  FieldPalette.svelte             Auswahl des Feldtyps (+ Neu)
```
Das **Modul** liefert nur: Speicherung der Definition (JSON) und der Antworten, Zuordnung „Standardfelder → eigene
Spalten“, Endpoints, Rechte. Der Builder kennt weder Datenbank noch API.

## Datenmodell
```ts
interface FormDefinition { version: 1; title?: string; intro?: string; fields: FieldDefinition[]; submitLabel?: string }
interface BaseField { id: string; key: string; type: string; label: string; help?: string; required?: boolean;
                      locked?: boolean /* Standardfeld: nicht löschbar, Typ fix */; hidden?: boolean;
                      mandatory?: boolean /* Pflicht-Standardfeld: weder ausblendbar noch optional (Host erzwingt) */;
                      health?: boolean /* Antwort = Gesundheitsdaten (Host speichert geschützt), Schalter im FieldEditor */ }
// Typen: text{maxLength} · textarea{maxLength} · number{min,max,step} · email · phone · date{min,max}
//        select{options} · multiselect{options,min,max} · boolean · info{text, format?: 'html'} · section{label, text?} · consent{text,required}
//        dates{dates:[{date,label?}], options, count?:{label,short?,min?,max?,required?}} – Wert string[] `Datum:Option[=Zahl]`
// `key` ist stabil (snake/camel, eindeutig) – Antworten werden unter `key` gespeichert, nicht unter `id`.
```
- Antworten: `Record<key, string | number | boolean | string[] | null>`.
- Die **Definition liegt immer serverseitig**; beim Absenden lädt der Server sie (per Token) und validiert gegen
  `buildFormSchema(def)` – Client-Definitionen werden nie vertraut.
- Strikt: unbekannte Schlüssel ablehnen (`.strict()`), Längen begrenzen, Optionen gegen Whitelist prüfen.
- Versionierung: Definition ändert sich nach ersten Antworten → Antworten behalten `key`; entfernte Felder bleiben lesbar
  (Antwort-Snapshot enthält `label`), neue Pflichtfelder gelten nur für neue Einreichungen.

## Erweiterbarkeit
- Neue Feldtypen **nur** über die Registry (`registerFieldType`): liefert Standardwerte, Zod-Schema und Anzeige-Komponenten
  (`Editor`, `Input`, `Display`). Renderer/Builder enthalten keine `switch(type)`-Ketten außerhalb der Registry.
- Hosts können `allowedTypes`, `lockedFields`, `maxFields`, `honeypot`, `readonly`, `labels` (Texte) übergeben.
- Standardfelder des Hosts (z. B. Name, Gruppe, Geburtsdatum) kommen als `locked`-Felder in die Definition; der Host mappt
  die Antworten per `key` auf seine Spalten, alle übrigen landen in einem JSON-Feld (`answers`).

## Renderer-Regeln
- Barrierefrei: `fieldset`/`legend` für Gruppen, Labels, `aria-describedby` für Hilfetexte/Fehler, Fokus aufs erste Fehlerfeld.
- Öffentlich nutzbar: keine App-Shell-Annahmen, nur `ui`-Bausteine; mobil zuerst; kein `{@html}` – Infotexte als Text
  (Zeilenumbrüche erlaubt, einfache Auszeichnung nur über eigenen, whitelisted Mini-Parser).
- Optionales Honeypot-Feld (verstecktes Eingabefeld, per CSS ausgeblendet, `aria-hidden`, `tabindex=-1`); Befüllung
  wertet der Host serverseitig als Spam.
- Eigenschaften (Props): `definition`, `values` ($bindable), `errors`, `disabled`, `readonly`, `onsubmit`, `submitting`.

## Tests (Pflicht)
`tests/unit/forms-*.test.ts`: Schema-Aufbau je Feldtyp (Pflicht, Grenzen, Optionen, unbekannte Schlüssel), Registry
(unbekannter Typ → Fehler), Rundlauf JSON → Definition → Validierung. Integration: Host-Modul-Endpoint mit Rate-Limit,
Honeypot, Duplikat, geschlossen/Frist/Plätze.

## Anzeige-Typen, Sortieren, Vorschau (2026-10-28)
- `info` (Infotext) mit `format: 'html'` = formatierter Text aus dem `RichTextEditor`; ältere Infotexte ohne `format` bleiben einfacher Text
  (Editor wandelt per `plainToRichText`). Anzeige **nur** über `RichTextView` (`$lib/forms/rich-text.ts` `parseRichText`: Allowlist-Baum, Links nur
  http(s)/mailto, `<script>`/`<style>`/`<iframe>` samt Inhalt weg, kein `{@html}`, auch SSR). Host bereinigt zusätzlich serverseitig
  (`actions/form-html.ts` → `sanitizeRichText`). `section` = Abschnittsüberschrift (`label`) mit optionalem Untertitel.
- Anzeige-Typen haben `hasValue: false`: `visibleFields` (Antworten/Validierung) ohne sie, `displayFields` (Renderer) mit ihnen; Host-Code prüft
  `fieldHasValue(f)` statt `type === 'info'`. Palette gruppiert „Eingabefelder“ / „Text & Gliederung“.
- `FormBuilder`: Ziehen am Griff (Pointer-Events am Fenster, `touch-none`, Auto-Scroll am Rand, Reihenfolge erst beim Loslassen übernommen,
  `animate:flip`), Pfeiltasten auf dem Griff; „Vollbild-Vorschau“ = `FormPreviewDialog` (Handy/Tablet/Desktop, „Absenden“ prüft Pflichtfelder lokal).
- Falle (behoben 2026-10-28): Kind-Komponenten nie `prop={obj.id}` aus einem neu geladenen Objekt geben, wenn sie in `$effect` darauf laden –
  Svelte memoisiert Member-Ausdrücke nicht, der Effekt läuft bei jedem Neuladen (Anmelde-Tab sprang nach jedem Autosave nach oben). Lösung:
  `const actionId = $derived(action?.id ?? id)` (gleiches Ergebnis → keine Benachrichtigung).
