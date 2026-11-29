/**
 * Modul-Compiler: welche Modul-Pakete per `resolve.dedupe` auf eine Kopie gezwungen werden.
 * Nachgestellt nach `messages`: oben `entities@4.5.0`, `htmlparser2` braucht `^7` (eigene, verschachtelte Kopie) –
 * mit `dedupe` scheiterte der Build an `entities/decode`.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dedupablePackages } from '../../scripts/module-compiler/lib.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'atrium-dedupe-'));
afterAll(() => {
	if (tmp) rmSync(tmp, { recursive: true, force: true });
});

function pkg(
	dir: string,
	name: string,
	version: string,
	dependencies: Record<string, string> = {}
) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, dependencies }));
}

describe('dedupablePackages', () => {
	const mods = join(tmp, 'modules', 'node_modules');
	const core = join(tmp, 'core', 'node_modules');
	pkg(join(mods, 'entities'), 'entities', '4.5.0');
	pkg(join(mods, 'html-to-text'), 'html-to-text', '9.0.5', { entities: '^4.4.0' });
	pkg(join(mods, 'htmlparser2'), 'htmlparser2', '10.1.0', { entities: '^7.0.1' });
	pkg(join(mods, 'htmlparser2', 'node_modules', 'entities'), 'entities', '7.0.1');
	pkg(join(mods, '@tiptap', 'pm'), '@tiptap/pm', '3.10.0');
	pkg(join(mods, 'svelte'), 'svelte', '5.0.0');
	pkg(join(core, '@tiptap', 'starter-kit'), '@tiptap/starter-kit', '3.10.0', {
		'@tiptap/pm': '^3.0.0'
	});
	pkg(join(core, 'uses-old'), 'uses-old', '1.0.0', { 'html-to-text': '^8.0.0' });

	it('lässt Pakete aus, deren obere Kopie ein Abhängiger im Modul- oder Core-Baum nicht akzeptiert', () => {
		const r = dedupablePackages(mods, core, new Set(['svelte']));
		expect(r.dedupe).toEqual(['@tiptap/pm', 'htmlparser2']);
		expect(r.skipped.map((s) => s.name).sort()).toEqual(['entities', 'html-to-text']);
		expect(r.skipped.find((s) => s.name === 'entities')?.conflicts).toEqual([
			'htmlparser2@10.1.0 → ^7.0.1'
		]);
	});

	it('ohne Modulpakete leer', () => {
		expect(dedupablePackages(join(tmp, 'gibt-es-nicht'), core)).toEqual({
			dedupe: [],
			skipped: []
		});
	});
});
