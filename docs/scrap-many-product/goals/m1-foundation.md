---
id: scrap-many:foundation
meta: M1
status: complete     # pending | active | paused | budget-limited | complete | dropped
model: zai/glm-5.3
technique: Executor por delegación (scouts puntuales para configs de theelena)
input: delegations/scrap-many-foundation-migration.md
depends-on: []
token-budget: 3000000
attempt-cap: 2
created: 2026-09-13
updated: 2026-09-13
report: reports/m1-foundation.md
---

<!-- BLOQUE OBJETIVO (verbatim a la sesión OMP; estructura canónica de goal mode) -->

## Objective

Migrar íntegros los cuatro packages de `/home/leobar37/code/scrap-many`
(`packages/contracts`, `packages/catalog`, `apps/ingest`, `apps/api`) al
space `scrap-many` de theelena (workspace Herdr, rama `scrap-many`) como
`apps/scrap-many/{contracts,catalog,ingest,api}`, conservando nombres `@scrapito/*` pero **adaptando TODAS las dependencias a las versiones de elena** (zod 3.24.1→4.4.3, TS 5.7.2→5.9.3, bun-types 1.4) y reescribiendo el API de Hono a **Elysia 1.4.29**, cableados al
workspace, con typecheck y tests en verde y el API sirviendo local en modo
solo-lectura.

## Success criteria

1. El space `scrap-many` (rama desde `main`) contiene los 4 packages bajo
   `apps/scrap-many/` con sus tests y fixtures.
2. `bun install && bun run typecheck` exit 0 en el worktree.
3. `bun run test` verde (unit + integration de los packages migrados).
4. `bun run db:migrate` (script raíz, delega a `@scrapito/catalog`) crea el
   esquema en un SQLite fresco.
5. API local: `GET /health` → `{"data":{"status":"ok"}}` y `GET /offers` →
   `{"data":[],"nextCursor":null,...}`.
6. `bun run ingest -- scrapers list` imprime los 4 scrapers registrados.
7. Dependencias alineadas a elena: `grep` confirma **0 usos de `z.record` 1-arg**; `.url()` migrados a `z.url()`; tests siguen en `bun test`.
8. API en **Elysia 1.4.29** con el mismo contrato de rutas; `security.test.ts` (readonly, CORS exact-origin, 404, module graph) re-validado y verde.
9. Prettier/eslint sin diferencias en archivos tocados.

## Verification

Desde la raíz del worktree:

```bash
bun install
bun run typecheck                     # exit 0
bun run test                          # verde (incluye security.test.ts adaptado a Elysia)
bun run db:migrate                    # esquema creado (SQLite por defecto, gitignored)
grep -rn 'z\.record([^,]*)' apps/scrap-many --include='*.ts' | grep -v ','   # 0 resultados
bun run dev:api &                     # arranque local (Elysia)
curl -fsS http://127.0.0.1:<puerto>/health    # {"data":{"status":"ok"}}
curl -fsS http://127.0.0.1:<puerto>/offers    # data vacía, nextCursor null
bun run ingest -- scrapers list       # ripley-pe, falabella-pe, promart-pe, oechsle-pe
```

(`<puerto>` según el dev script del API; reportar el real en la evidencia.)

## Boundaries

- Permitido: `apps/scrap-many/**` y cableado de workspace en la raíz del
  worktree (`package.json` workspaces, turbo, tsconfig, prettier/eslint,
  `.gitignore`).
- Denylist: `apps/elena/**`, `apps/stuff/**`, `tari/**`, `infra/**`, `cli/**`,
  `specs/**`; no editar migraciones existentes; no docker; no commitear
  `data/` ni `storage/`; no renombrar scope `@scrapito/*`; no migrar a vitest
  (bun test se queda); zod v4 SÍ se migra (censo en la delegación).

## Stop conditions

- Tope de intentos: 2 spawns por meta; agotado → re-plan con el coordinador.
- Presupuesto: 3M tokens. Agotado sin criterios → `budget-limited` + reporte.
- Escalar (pausar, no improvisar) si: un invariante scrapito (single-writer,
  API readonly físico) colisiona con una convención de theelena; se necesita
  tocar infraestructura o docker; un test preexistente del repo destino rompe
  por la migración.

<!-- FIN BLOQUE OBJETIVO -->

## Run log (append-only, coordinador)

| Fecha | Evento | Detalle |
|---|---|---|
| 2026-09-13 19:05 | Gate G-go-launch resuelto (go del operador) → `climier take T-m1-foundation --as scrap-many:foundation` (in_progress, claim at 19:05:04Z) | |
| 2026-09-13 19:05 | Space levantado: `elena workspace up scrap-many` → worktree `/home/leobar37/.herdr/worktrees/theelena/scrap-many` (rama `scrap-many`, HEAD b236ab1da de main), Herdr workspace `w4M` | |
| 2026-09-13 19:10 | Spawn 1 (zai/glm-5.3, session scrap-many:foundation, todos sembradas, prompt aceptado, agent_start ✓) murió a los ~3min por reset del kernel del coordinador (timeout de celda > 30s) — failure mode #3 de rpc-failure-modes (stdin cerrado → exit limpio). Sesión persistió en disco. | intento 1/2 |
| 2026-09-13 19:12 | Spawn 2 con `--continue`: sesión resumida, config re-aplicada (model/name/subscription ✓), steer de reanudación ("no repitas trabajo, audita el worktree primero") ack ✓, agent_start ✓. Corriendo. Patrón corregido: polls ≤10s por celda. | intento 2/2 |
| 2026-09-13 19:26 | Worker `climier submit` (submit_at 19:26:24Z) con nota de evidencia completa. | |
| 2026-09-13 19:28–19:30 | **GATE del coordinador (9/9 ✓)** — ver Evidence. Nota menor del gate: puerto default del API = 3000 (ocupado en la workstation); se validó con `SCRAP_PORT=3118`. | |
| 2026-09-13 19:30 | `climier accept --as coordinator` → **done** (accepted_at 19:30:56Z). `newly_ready: T-m2-web-chat` (T-m3 sigue bloqueada por G-vps-creds). **M1 CERRADA.** | |

## Evidence

Gate re-ejecutado por el coordinador en el worktree (commit `4256493ec`, rama
`scrap-many`, tree limpio; elena `main` intacto en `b236ab1da`):

1. Estructura: `apps/scrap-many/{contracts,catalog,ingest,api}` + `tests/integration/{pipeline,security,scrape-runner-coverage}` + fixtures — 172 archivos ✓
2. `bun install` exit 0 · `bun run typecheck` exit 0 (4 packages, TS 5.9.3) ✓
3. `bun run test` exit 0 — **355 tests, 0 fail** (unit 92+29+1+201 + integration 32, bun test; incluye security suite adaptada a Elysia) ✓
4. `rm -rf data && bun run db:migrate` exit 0 — **12 migraciones aplicadas** en SQLite fresco ✓
5. API Elysia (`elysia ^1.4.29` + `@elysiajs/cors`, sin hono): `/health` → `{"data":{"status":"ok"}}` · `/offers` → `{"data":[],"nextCursor":null,"facets":{...}}` · `/freshness` → 4 stores; bind loopback sin `SCRAP_PUBLIC_READS` (invariante ✓) ✓
6. `bun run ingest -- scrapers list` exit 0 — 4 scrapers registrados ✓
7. `grep z.record 1-arg` → **0 resultados** ✓
8. `prettier --check apps/scrap-many/**` → "All matched files use Prettier code style!" ✓
9. Aislamiento: `git branch --contains 4256493ec` = solo `scrap-many`; `main` HEAD intacto ✓

Nota del worker: reportó CORS live-check (ACO exacto 200) dentro de sus tests de integración.

## Findings out-of-scope

—
