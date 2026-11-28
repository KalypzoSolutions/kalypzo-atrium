# syntax=docker/dockerfile:1.7
# Basis-Image mit fester Version UND Digest (Issue #74): Bun (Debian slim), Version = .bun-version.
# Updates kommen per Dependabot (Tag + Digest gemeinsam anheben).
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS base

# ---- deps: alle Abhaengigkeiten (Build) ----
# Bun-Cache als BuildKit-Cache: wiederholte Builds laden Pakete nicht neu herunter
FROM base AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --ignore-scripts

# ---- prod-deps: nur Laufzeit (`dependencies`) ----
# Dazu gehört bewusst die Werkzeugkette des Modul-Compilers (vite, svelte, tailwind, acorn, magic-string), weil
# Module im Container kompiliert werden. Entwicklerwerkzeuge (Biome, TypeScript, PGlite, drizzle-kit, svelte-check,
# Typpakete) bleiben draußen. `--omit=peer`: Bun installiert sonst auch optionale Peers mit (better-auth listet u. a.
# drizzle-kit, PGlite, TypeScript, @sveltejs/kit) – zur Laufzeit importiert keiner davon etwas; gebrauchte Peers
# (svelte, @internationalized/date) stehen ausdrücklich in `dependencies`. Bun legt native Pakete für glibc UND musl
# an; das Image ist Debian (glibc), die musl-Varianten (canvas, rolldown, sharp-libvips, lightningcss) fliegen raus.
FROM base AS prod-deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --ignore-scripts --production --omit=peer \
    && find node_modules -mindepth 1 -maxdepth 2 -type d \( -name '*-linuxmusl-*' -o -name '*-linux-*-musl' \) -prune -exec rm -rf {} +

# ---- build ----
FROM deps AS build
WORKDIR /app
COPY . .
ENV APP_SECRET=build-time-placeholder-build-time-placeholder
RUN bun run build

# ---- runtime ----
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BODY_SIZE_LIMIT=110M
# Kalypzo Atrium: Module lassen sich im Panel installieren; der Supervisor kompiliert sie dann einzeln im Container
# (scripts/module-compiler, kein App-Neubau) und startet die App kurz neu. Dafür braucht das Laufzeit-Image die
# Quellen von src (Host-ABI, Tailwind) und die Compiler-Werkzeugkette (Vite, Svelte, Tailwind …). Der Ordner bleibt
# schreibgeschützt: Bundles, Vite-Cache und Bun-Cache liegen im Volume /data/atrium.
ENV ATRIUM_DATA_DIR=/data/atrium \
    ATRIUM_MODULE_INSTALL=supervisor \
    ATRIUM_VITE_CACHE=/data/atrium/cache/vite \
    BUN_INSTALL_CACHE_DIR=/data/atrium/cache/bun \
    TMPDIR=/data/atrium/tmp
WORKDIR /app
# Chromium für den PDF-Service (inkl. Systembibliotheken) als EIGENE Schicht vor node_modules: Sie hängt nur an der
# Playwright-Version, Paket-Updates bauen und verteilen diese ~1 GB nicht neu. Nur die Headless-Shell: der
# PDF-Service startet `chromium.launch()` headless, der volle Chromium (≈ 400 MB) würde nie benutzt.
# TMPDIR zeigt erst zur Laufzeit ins Volume (/data/atrium/tmp legt der Supervisor an) – beim Bauen /tmp
# Playwright nur während des Schritts einbinden (Bind-Mount, landet nicht im Image)
RUN --mount=type=bind,from=prod-deps,source=/app/node_modules/playwright,target=/tmp/pw/node_modules/playwright \
    --mount=type=bind,from=prod-deps,source=/app/node_modules/playwright-core,target=/tmp/pw/node_modules/playwright-core \
    TMPDIR=/tmp bun /tmp/pw/node_modules/playwright/cli.js install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX /ms-playwright
COPY --from=prod-deps /app/node_modules ./node_modules
# Mitgelieferter Build und was der Modul-Compiler zur Laufzeit braucht (Quellen der Host-ABI, Werkzeuge)
COPY --from=build /app/build ./build
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/src ./src
COPY --from=build /app/static ./static
COPY --from=build /app/tools ./tools
COPY --from=build /app/modules ./modules
COPY --from=build /app/scripts/supervisor.mjs ./scripts/supervisor.mjs
COPY --from=build /app/scripts/supervisor ./scripts/supervisor
COPY --from=build /app/scripts/module-compiler ./scripts/module-compiler
COPY --from=build /app/package.json /app/bun.lock /app/bunfig.toml ./
# Falls Vite eine Config bündelt, landet sie in node_modules/.vite-temp: Link ins Volume, weil /app
# schreibgeschützt ist (das Ziel legt der Supervisor beim Start an)
RUN groupadd --system --gid 10001 app && useradd --system --uid 10001 --gid app --no-create-home app \
    && mkdir -p /var/tmp/ep-backup && chown app:app /var/tmp/ep-backup && chmod 0700 /var/tmp/ep-backup \
    && mkdir -p /data/atrium && chown app:app /data/atrium && chmod 0700 /data/atrium \
    && ln -s /data/atrium/tmp/vite-temp /app/node_modules/.vite-temp
# Temp-Dateien der Datensicherung (Export/Upload bis BACKUP_MAX_BYTES) auf Platte statt im RAM-tmpfs /tmp
# (Issue #38). Compose legt hier das Volume `backup-tmp` ein; ein neues Volume übernimmt Besitzer/Rechte.
VOLUME ["/var/tmp/ep-backup"]
# Vorkompilierte Module (bundles/), Lock-Datei, Protokolle; alte Generationen (gen/) übernimmt der Supervisor einmal
VOLUME ["/data/atrium"]
USER app
EXPOSE 3000
# start-period großzügig: nach einem Core-Update kompiliert der Supervisor die Module neu (je Modul Sekunden)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15m --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Supervisor beendet die App geordnet (IPC → adapter-node schließt den Server); Compose gibt stop_grace_period 45s
STOPSIGNAL SIGTERM
CMD ["bun", "scripts/supervisor.mjs"]
