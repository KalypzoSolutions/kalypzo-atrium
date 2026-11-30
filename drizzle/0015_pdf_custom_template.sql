-- Eigene PDF-Vorlagen aus dem Online-Designer (Verwaltung → Einstellungen → PDF). `design` = Seitenelemente in mm
-- (Schema `$lib/pdf-designer/schema.ts`), Bilder als Data-URL. Gesichert im Bereich `core:settings`.
CREATE TABLE IF NOT EXISTS "pdf_custom_template" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"design" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
