# Reporte M1 — Foundation (Hito 1)

**Meta:** `scrap-many:foundation` (M1) · **Task climier:** `T-m1-foundation`
**Estado:** ✅ **COMPLETE** — aceptada por `coordinator` el 2026-09-13 19:30:56Z
**Ejecución:** 19:05 → 19:30 (~25 min totales; worker efectivo ~15 min, presupuesto 3M no agotado)

## Objetivo (reafirmado)

Migrar los 4 packages de scrapito al space `scrap-many` de elena como
`apps/scrap-many/{contracts,catalog,ingest,api}`, adaptando TODAS las
dependencias a versiones de elena (zod 4.4.3, TS 5.9.3, bun-types) y
reescribiendo el API de Hono a Elysia 1.4.29, con typecheck/tests verdes y el
API sirviendo local en modo solo-lectura.

## Entregado (commit `4256493ec`, rama `scrap-many`)

- 172 archivos: 4 packages + `tests/integration/{pipeline,security,scrape-runner-coverage}` + 6 fixtures.
- Deps elena: zod 3.24.1→**4.4.3** (8× `z.record` a 2-arg, 5× `.url()`→`z.url()`), TS 5.7.2→**5.9.3**, bun-types 1.4, toolchain root (prettier/eslint/turbo).
- API reescrito a **Elysia 1.4.29** + `@elysiajs/cors` (sin hono), mismo contrato de rutas, bind gate intacto.
- Tests siguen en `bun test` (política G-dep-policy).

## Gate del coordinador (9/9 — reproducido, no confiado en el reporte)

| # | Criterio | Resultado |
|---|---|---|
| 1 | 4 packages en el space | ✓ |
| 2 | install + typecheck exit 0 | ✓ (TS 5.9.3, 4 packages) |
| 3 | tests verdes | ✓ **355 pass / 0 fail** (incl. security suite Elysia) |
| 4 | db:migrate SQLite fresco | ✓ 12 migraciones |
| 5 | API /health + /offers vacío | ✓ respuestas exactas del contrato (+/freshness 4 stores; loopback sin PUBLIC_READS ✓) |
| 6 | scrapers list = 4 | ✓ exit 0 |
| 7 | 0 `z.record` 1-arg | ✓ |
| 8 | security suite re-validada | ✓ (dentro de las 32 integration) |
| 9 | prettier/eslint limpio | ✓ "All matched files use Prettier code style!" |

## Aislamiento verificado

`git branch --contains 4256493ec` → solo `scrap-many`. elena `main` HEAD
intacto (`b236ab1da`). Los archivos sucios en el checkout de main son trabajo
propio del operador (feature ship-jobs), sin relación con esta meta.

## Incidentes y lecciones

1. **Spawn 1 muerto** (~3 min): timeout de celda del kernel del coordinador cerró el stdin del worker (rpc-failure-modes #3). Sesión persistida → spawn 2 con `--continue` retomó sin pérdida. Lección: polls ≤10s por celda (ahora knowledge `K-bg-monitoring-pattern`).
2. **Puerto 3000 ocupado** en la workstation (EADDRINUSE): default del API; validado con `SCRAP_PORT=3118`. Recomendación para M3: fijar puerto explícito en el compose.
3. **pkill inefectivo** por patrón que no matcheaba argv real (`bun src/index.ts`) → zombies del API durante el gate; limpieza con patrón correcto.

## Desbloqueado

- **`T-m2-web-chat` → ready** (Hito 2 listo para lanzar).
- `T-m3-vps-deploy` sigue bloqueada por `G-vps-creds` (alias SSH del VPS nuevo — dato del operador).
