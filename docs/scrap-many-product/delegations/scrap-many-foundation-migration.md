# Migrar los 4 packages de scrapito a apps/scrap-many/

## Task Anchor

- Objetivo del usuario (verbatim): "cómo podemos pasar todos estos paquetes a /home/leobar37/code/theelena, sería una nueva app, porque quiero usar nuestro agente para poder probar el chat y preguntar sobre los productos; sería la web como stuff y el server que va a correr los scrapers".
- Unidad autorizada: migrar los cuatro packages del monorepo fuente a `apps/scrap-many/*` en el worktree de theelena, dejarlos typecheck/test en verde y el API sirviendo `GET /health` y `GET /offers` localmente.
- Condición observable de éxito: `bun run typecheck` y `bun test apps/scrap-many` pasan sin errores, y `curl http://127.0.0.1:<puerto>/health` responde `{"data":{"status":"ok"}}` tras `bun run db:migrate` + arranque del API.

## Required Agent

`feature-executor`

## Context

- Repo destino: space `scrap-many` de elena (workspace Herdr; rama `scrap-many` desde `main`). El coordinador lo levanta con `bun run elena workspace up scrap-many`; el worktree se obtiene de `bun run elena workspace status scrap-many --json`. No crear worktrees manuales.
- Repo fuente: `/home/leobar37/code/scrap-many` (solo lectura como referencia; no modificarlo).
- Spec normativa: `/home/leobar37/code/scrap-many/docs/scrap-many-product/spec.md` (leerla completa antes de empezar).
- Mapeo de migración:
  - `packages/contracts` → `apps/scrap-many/contracts` (`@scrapito/contracts`)
  - `packages/catalog` → `apps/scrap-many/catalog` (`@scrapito/catalog`, entrypoints `/read` y `/write`)
  - `apps/ingest` → `apps/scrap-many/ingest` (`@scrapito/ingest`, CLI `scrap-ingest`)
  - `apps/api` → `apps/scrap-many/api` (`@scrapito/api`)
- NO migrar `apps/web` (se reconstruye como stuff site en otra delegación) ni `apps/agent` (queda en el repo fuente).
- El root de theelena usa workspaces glob `apps/*/*`, Bun (nunca Node/npm/npx) y zod v4 en root. **Política resuelta (G-dep-policy, 2026-09-13): TODAS las dependencias se adaptan a las versiones de elena** — zod 3.24.1→4.4.3, TypeScript 5.7.2→5.9.3, @types/bun 1.1.14→1.4 — y el API se reescribe de Hono a Elysia 1.4.29. Tests siguen en `bun test` (NO vitest).
- El root exige prettier/eslint/turbo: los nuevos packages deben quedar formateados con prettier del repo y declarados en el pipeline turbo si corresponde.

## Objective

Los cuatro packages viven en `apps/scrap-many/*`, resuelven sus imports cruzados por workspace symlinks, pasan typecheck y tests, y el API arranca en local leyendo un SQLite migrado de cero (fixtures/test only; sin datos productivos).

## Scope

1. Copiar los cuatro packages preservando estructura interna y `package.json` (nombres `@scrapito/*` sin renombrar).
2. Adaptar `tsconfig` de cada package al estándar del repo destino si el root lo exige (mantener strict flags de `tsconfig.base.json` fuente: `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, etc.).
3. Declarar scripts de workspace en `package.json` root solo si el repo destino los espera (ej. `db:migrate` con `--cwd` o filtro de workspace).
4. Ajustar cualquier path relativo que apunte fuera del package (ej. `join(root, ...)` en `apps/ingest/src/config.ts` que resolvía `node_modules/.bin/agent-browser`) para que resuelvan dentro de `apps/scrap-many/`.
5. Correr migraciones en un SQLite temporal local y levantar el API localmente como prueba.
6. Migrar zod v3→v4 en contracts/catalog/ingest/api con el censo verificado: **8× `z.record(K)` 1-arg → `z.record(K, V)`** (contracts: schemas.ts×2, observations.ts×2, coverage-handoff.ts×1, invocation.ts×1, dtos.ts×2); **5× `.url()` deprecado → `z.url()`** (contracts/schemas.ts×1 + 1 por scraper en falabella/oechsle/promart/ripley); los 39× `.default` sin transform no requieren cambio; 0 usos de errorMap/z.custom/z.date. Validar con tests existentes.
7. Reescribir `apps/scrap-many/api` de Hono a **Elysia 1.4.29** con `@elysiajs/cors`: mismo contrato de rutas GET (`/health`, `/products`, `/products/:id`, `/offers`, `/offers/:id/history`, `/updates`, `/freshness`, `/images/:sha`), CORS exact-origin equivalente, bind gate (`SCRAP_PUBLIC_READS`) equivalente, y respuestas idénticas (mismos DTOs zod).

## Non-Goals

- No construir la web ni el chat (otra delegación).
- No tocar infra/VPS/Caddy (otra delegación).
- No migrar datos reales de `scrap-many/data/scrap.sqlite` (solo esquema vía migraciones).
- No renombrar el scope `@scrapito/*` a otro namespace.
- No instalar Chromium/agent-browser (los 4 scrapers de adquisición son HTTP-only).
- No modificar el repo fuente `/home/leobar37/code/scrap-many`.

## Ownership

- Autorizado escribir: `apps/scrap-many/**`, entradas mínimas en `package.json` root, `turbo.json`, `tsconfig.json`/`tsconfig.base.json` root si la integración lo exige, `.gitignore` para `apps/scrap-many/*/data/` y `storage/`.
- Solo lectura: `apps/elena/**`, `apps/stuff/**`, `tari/**`, `specs/**` (referencia).
- Código existente de otros productos: no tocar.

## Stop Criteria

Entregables completos y validación ejecutada. Un bloqueo externo real (ej. conflicto de config root irreconciliable) pausa solo esta unidad y se reporta.

## Out-of-Scope Findings

Cualquier hallazgo fuera de la unidad autorizada (bugs preexistentes en otros apps, fallas globales de lint/typecheck no causadas por esta migración) se reporta como evidencia mínima (archivo, línea, impacto observado) sin investigar, reparar ni subdelegar. El executor no auto-autoriza expansión de alcance.

## Implementation Constraints

- Single writer intacto: `apps/scrap-many/api` solo importa `@scrapito/catalog/read`; `ingest` es el único que abre `/write`.
- zod v4: prohibido dejar `z.record` 1-arg; runner de tests sigue siendo `bun test`.
- Límites de módulo del test `security.test.ts` deben seguir pasando tras la mudanza.
- Precios en céntimos enteros PEN; no tocar lógica de `deriveOffer` ni de migraciones numeradas.
- Nunca ejecutar `db:push`/`db:reset` contra datos reales; migraciones solo sobre SQLite temporales locales en esta unidad.

## Likely Files

- `apps/scrap-many/{contracts,catalog,ingest,api}/**` — mudanza completa (crear).
- `package.json` — scripts workspace si aplica (editar).
- `turbo.json` — pipeline de los nuevos packages (editar si aplica).
- `.gitignore` — `data/`, `storage/` bajo scrap-many (editar).

## Validation

1. `bun install` en el root resuelve los 4 packages sin errores.
2. `bun run typecheck` (root o por package) exit 0.
3. `bun test apps/scrap-many` verde (unit tests colocados + integration si están dentro de los packages).
4. `bun run db:migrate` (script raíz, delega a `@scrapito/catalog`) crea SQLite con esquema.
5. API local arriba: `curl /health` → ok; `curl /offers` → `{"data":[],"nextCursor":null,...}`.
6. `bun run ingest -- scrapers list` imprime los 4 scrapers registrados.
7. Security suite re-validada tras el rewrite Elysia: `tests/integration/security.test.ts` (readonly bind, CORS exact-origin, 404 boundaries, module graph) verde — adaptarla al nuevo servidor manteniendo TODAS las aserciones.
8. `grep -rn 'z\.record([^,]*)' apps/scrap-many --include='*.ts' | grep -v ','` → 0 resultados (sin z.record 1-arg).
9. Prettier/eslint del repo sin diferencias en archivos tocados.

## Expected Final Report

Debe comenzar reafirmando el Task Anchor (objetivo, unidad, condición de éxito). Luego: qué se movió y qué se adaptó (paths y razones), resultados de cada comando de validación (exit codes), bloqueos si los hay, y evidencia mínima de hallazgos out-of-scope (sin backlog expandido). Un reporte sin la reafirmación del anchor está incompleto.
