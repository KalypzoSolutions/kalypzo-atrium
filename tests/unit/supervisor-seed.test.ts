/**
 * Seed für frische Deployments (Kalypzo Atrium, Phase 7): Seed-Liste prüfen, Module aus einem GitHub-Archiv lesen.
 */

import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { extractSeedModules, parseSeed, readSeed } from '../../scripts/supervisor/seed.mjs';
import { filesOf, makeZip } from '../helpers/module-zip';

const ROOT = join(__dirname, '..', '..');
const FIXTURES = join(__dirname, '..', 'fixtures', 'modules');
const SHA = 'b'.repeat(40);

describe('parseSeed / readSeed', () => {
	it('liest Quellen mit festem Commit', () => {
		const seed = parseSeed({
			schema: 1,
			sources: [{ source: 'github:org/repo/modules', commit: SHA, modules: ['fx-board'] }]
		});
		expect(seed.sources[0]).toMatchObject({
			owner: 'org',
			repo: 'repo',
			path: 'modules',
			commit: SHA,
			modules: ['fx-board']
		});
	});

	it('lehnt Branches statt Commits, fremde Hosts und falsche IDs ab', () => {
		expect(() =>
			parseSeed({ schema: 1, sources: [{ source: 'github:o/r', commit: 'main' }] })
		).toThrow(/voller Commit/);
		expect(() =>
			parseSeed({ schema: 1, sources: [{ source: 'https://evil.example/x', commit: SHA }] })
		).toThrow(/github:/);
		expect(() =>
			parseSeed({ schema: 1, sources: [{ source: 'github:o/r', commit: SHA, modules: ['A_b'] }] })
		).toThrow(/Modul-IDs/);
		expect(() => parseSeed({ sources: [] })).toThrow(/schema/);
	});

	it('ATRIUM_MODULES_SEED direkt als JSON; ohne Seed → null', () => {
		const json = JSON.stringify({ schema: 1, sources: [{ source: 'github:o/r', commit: SHA }] });
		const seed = readSeed(ROOT, { ATRIUM_MODULES_SEED: json });
		expect(seed?.sources).toHaveLength(1);
		expect(seed?.hash).toMatch(/^[0-9a-f]{64}$/);
		expect(readSeed(ROOT, { ATRIUM_MODULES_SEED: join(ROOT, 'gibt-es-nicht.json') })).toBeNull();
	});
});

describe('extractSeedModules', () => {
	const zip = makeZip(filesOf(FIXTURES), `org-repo-${SHA.slice(0, 7)}/`);

	it('Katalog: gewünschte Module mit ihren Dateien', () => {
		const mods = extractSeedModules(zip, '', ['fx-board', 'fx-people'], ROOT);
		expect(Object.keys(mods).sort()).toEqual(['fx-board', 'fx-people']);
		expect(mods['fx-board']!.dir).toBe('fx-board');
		expect(mods['fx-board']!.files.has('migrations/0002_events.sql')).toBe(true);
		expect(mods['fx-board']!.pkg.version).toBe('1.2.0');
	});

	it('ohne Auswahl alle; fehlendes Modul → Fehler', () => {
		expect(Object.keys(extractSeedModules(zip, '', null, ROOT)).sort()).toEqual([
			'fx-board',
			'fx-consumer',
			'fx-people'
		]);
		expect(() => extractSeedModules(zip, '', ['nope'], ROOT)).toThrow(/nicht enthalten/);
	});

	it('Ordner direkt auf ein Modul', () => {
		expect(Object.keys(extractSeedModules(zip, 'fx-people', null, ROOT))).toEqual(['fx-people']);
	});

	it('unsichere Pfade brechen ab', () => {
		const bad = zipSync({ 'top/../evil.ts': new TextEncoder().encode('x') });
		expect(() => extractSeedModules(bad, '', null, ROOT)).toThrow(/unsicherer Pfad/);
	});

	it('versteckte Einträge und node_modules im Repo werden übersprungen (wie bei der Installation im Panel)', () => {
		const enc = (s: string) => new TextEncoder().encode(s);
		const repo = zipSync({
			...Object.fromEntries(
				Object.entries(filesOf(join(FIXTURES, 'fx-people'))).map(([k, v]) => [
					`top/fx-people/${k}`,
					v
				])
			),
			'top/.claude/CLAUDE.md': enc('# Hinweise'),
			'top/.github/workflows/ci.yml': enc('on: push'),
			'top/fx-people/.env': enc('SECRET=1'),
			'top/fx-people/node_modules/x/index.js': enc('x')
		});
		const mods = extractSeedModules(repo, '', null, ROOT);
		expect(Object.keys(mods)).toEqual(['fx-people']);
		const names = [...mods['fx-people']!.files.keys()];
		expect(names.some((n) => n.startsWith('.') || n.includes('node_modules'))).toBe(false);
		expect(names).toContain('module.ts');
	});
});
