// @ts-check
/**
 * Werkzeug für die Entwicklung in Modul-Repos (nicht für den Supervisor selbst): Deren `scripts/setup.mjs` installiert
 * die `npm`-Pakete der Module nach `modules/node_modules` und baut die Module dann – wie eingebaute Module – in die App
 * des Core ein. Hat der Core dasselbe Paket in derselben Hauptversion, würde Vite zwei Kopien laden (z. B. zwei
 * ProseMirror- oder Svelte-Instanzen). Diese Kopien werden hier entfernt.
 *
 * Öffentliche Schnittstelle: Die Modul-Repos importieren `dedupeModulePackages` aus `scripts/supervisor/lib.mjs`
 * (Re-Export). Nicht entfernen, ohne die Setups der Modul-Repos umzustellen (Test `tests/unit/supervisor-lib.test.ts`).
 * Im Server übernimmt das `resolve.dedupe` im Modul-Compiler.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** @param {string} nodeModules @returns {string[]} */
function installedPackages(nodeModules) {
	if (!existsSync(nodeModules)) return [];
	const out = [];
	for (const name of readdirSync(nodeModules)) {
		if (name.startsWith('.')) continue;
		if (name.startsWith('@')) {
			for (const sub of readdirSync(join(nodeModules, name))) out.push(`${name}/${sub}`);
		} else out.push(name);
	}
	return out;
}

/** @param {string} nodeModules @param {string} name @returns {string | null} */
function installedVersion(nodeModules, name) {
	try {
		return (
			JSON.parse(readFileSync(join(nodeModules, name, 'package.json'), 'utf8')).version ?? null
		);
	} catch {
		// nicht installiert oder ohne lesbare package.json → keine Version
		return null;
	}
}

/**
 * Pakete in `<modulesDir>/node_modules` entfernen, die der Core in derselben Hauptversion mitbringt. Ausdrücklich
 * verlangte Pakete (`wanted`, aus `atrium-module.json` → `npm`) bleiben, ebenso andere Hauptversionen.
 * @param {string} modulesDir
 * @param {string} coreRoot
 * @param {Record<string, string>} [wanted]
 * @returns {string[]} entfernte Pakete, sortiert
 */
export function dedupeModulePackages(modulesDir, coreRoot, wanted = {}) {
	const own = join(modulesDir, 'node_modules');
	const core = join(coreRoot, 'node_modules');
	const major = (/** @type {string | null} */ v) => String(v ?? '').split('.')[0];
	const removed = [];
	for (const name of installedPackages(own)) {
		if (name in wanted) continue;
		const coreVersion = installedVersion(core, name);
		const ownVersion = installedVersion(own, name);
		if (!coreVersion || !ownVersion || major(coreVersion) !== major(ownVersion)) continue;
		rmSync(join(own, name), { recursive: true, force: true });
		removed.push(name);
	}
	return removed.sort();
}
