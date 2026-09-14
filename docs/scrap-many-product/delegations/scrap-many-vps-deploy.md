# Deploy de scrap-many en VPS aislado: target, compose, edge y cron

## Task Anchor

- Objetivo del usuario (verbatim): "voy a crear otro servidor VPS, así que esto estará aislado… la API será scrap-many-api.<dominio de elena> y la web será scrap-many… definir cómo nuestro server busca ofertas a diario" (cron).
- Unidad autorizada: definir y preparar el despliegue de Scrap-Many en un VPS dedicado — nuevo target en elena-cli, compose stack `scrap-many` (API + scheduler/cron + volúmenes), entradas de edge Caddy para `scrap-many-api.(test.)theelena.me`, y el cron de ingesta diaria serial — como archivos de config listos para que el operador los levante.
- Condición observable de éxito: los archivos de target/compose/Caddy/cron existen, son válidos sintácticamente (yaml parseado, hostnames consistentes con la convención de `infra/caddy/Caddyfile.test`), referencian volúmenes persistentes para `data/scrap.sqlite` + `storage/images`, y el runbook de arranque (envs requeridas, orden de pasos, comando de verificación) queda documentado. El levantamiento real de contenedores lo ejecuta el operador sobre el VPS, no este executor.

## Required Agent

`feature-executor`

## Context

- Repo: space `scrap-many` de elena (worktree del workspace Herdr, rama `scrap-many`; la config de infra vive ahí); los delegations/spec viven en `/home/leobar37/code/scrap-many/docs/scrap-many-product/`.
- **VPS YA OPERATIVO (2026-09-13)**: `45.77.199.28` (alias SSH `scrap-many`, Miami, Ubuntu 24.04, 1vCPU/2GB). Docker 29.8.0 + Compose v5.5.1 instalados; ufw 22/80/443; A record `scrap-many-api.theelena.me` → VPS (DNS-only, via `elena cloudflare dns set`); TLS LE ya emite (placeholder del Caddy nativo sirve 200 en https). **Decisión del operador: Docker/compose es LA vía de deployment** — el stack se declara en `infra/compose/scrap-many.yml` (API + scheduler serial + caddy) siguiendo `specs/build-deployment-standards.md`; el runbook debe incluir la transición (detener/desactivar el caddy nativo cuando el stack levante, pues el caddy del compose tomará 80/443). Esta meta sigue siendo **config-only**: no ejecutar `docker compose up` ni tocar el VPS — solo producir la config validada + runbook.
- Spec normativa: `/home/leobar37/code/scrap-many/docs/scrap-many-product/spec.md` (sección "Deployment (isolated VPS target)" y FR-3).
- Requisito previo: `scrap-many-foundation-migration.md` completada (packages en `apps/scrap-many/*` con API funcional e imágenes/scripts de arranque definidos).
- Convenciones de edge: `infra/caddy/Caddyfile.test` (wildcard `*.test.theelena.me` con DNS-01 de Cloudflare, matchers por host hacia redes compose `test-edge`), `infra/compose/*.yml`, y estándares en `specs/build-deployment-standards.md` ("compose contains the target service").
- CLI de deployment: `cli/src/commands/target.ts` y comandos `ship`/`release` — estudiar cómo se registra un target nuevo y seguir ese patrón.
- El API necesita `SCRAP_PUBLIC_READS=true` para bindear fuera de loopback, `WEB_ORIGIN` allow-list exacta con los orígenes del sitio stuff, y `SCRAP_USER_AGENT` honesto para el cron.
- El web se sirve desde Cloudflare Workers (sitio stuff, otra delegación); esta unidad solo publica el API por el edge y deja `VITE_PUBLIC_API_BASE_URL` documentado.

## Objective

Deploy-as-code completo para el VPS aislado de Scrap-Many: target registrado en elena-cli, stack compose del API + cron, entradas de Caddy para los dominios, y runbook operativo — sin levantar nada.

## Scope

1. Nuevo target de deployment en elena-cli: `target add scrap-many --type ssh --ssh-alias <alias> --repository-root <repo> --worktree-root <wt>` (sintaxis verificada en `cli/src/commands/target.ts`), con credenciales parametrizadas por env, sin hardcodear IPs ni secrets.
2. `infra/compose/scrap-many.yml`: servicios `scrap-many-api` (imagen/build del API, puerto privado, `SCRAP_PUBLIC_READS=true`), `scrap-many-scheduler` (cron serial: un `bun run ingest -- target run` por tienda por día, logs JSON a stdout para `GET /updates`), volúmenes persistentes para SQLite e imágenes.
3. Entradas de Caddy (test y producción) con matchers `scrap-many-api.(test.)theelena.me` hacia la red del stack (patrón existente).
4. Plantilla de env (`.env.example` o mecanismo del repo) con todas las variables requeridas y comentarios: `SCRAP_USER_AGENT`, `SCRAP_DB_PATH`, `SCRAP_PUBLIC_READS`, `WEB_ORIGIN`, `API_PORT`, credenciales edge si aplican.
5. Cron: definición declarativa (entrypoint del scheduler o crontab del contenedor) que respete single-writer — corridas estrictamente seriales; ante `WRITER_LOCKED`/`CHALLENGE_DETECTED`/`CIRCUIT_OPEN`/`BUDGET_EXHAUSTED` registra y continúa al siguiente ciclo.
6. Runbook `docs/scrap-many-product/deploy-runbook.md`: orden de arranque en el VPS, verificación paso a paso (`/health`, `/freshness`, primera ingesta manual), backup del SQLite, y rollback.

## Non-Goals

- No ejecutar `docker`/`docker compose up` ni levantar contenedores: solo crear/validar archivos (el operador despliega).
- No desplegar el sitio stuff a Cloudflare (otra delegación).
- No tocar `apps/elena/**`, `apps/stuff/**`, `tari/**` ni la config de edge de otros productos (solo agregar entradas propias).
- No migrar datos productivos ni ejecutar migraciones contra el VPS real.

## Ownership

- Autorizado escribir: entradas de target en `cli/` (patrón existente), `infra/compose/scrap-many.yml`, entradas Caddy para los hosts scrap-many-*, `docs/scrap-many-product/deploy-runbook.md`, plantillas env propias.
- Solo lectura: resto de `infra/**`, `specs/**`, spec normativa en este repo.
- Borde compartido: `Caddyfile`/config de edge existente y registro de targets — modificar solo agregando entradas; coordinar con el orquestador si hay conflicto.

## Stop Criteria

Entregables y validación completos. Bloqueo externo (ej. el patrón de targets requiere decisión del operador sobre credenciales del VPS) pausa solo esta unidad con reporte.

## Out-of-Scope Findings

Hallazgos fuera de la unidad (problemas preexistentes de infra, edge o CLI) se reportan con evidencia mínima sin repararlos ni subdelegar. No auto-autorizar expansión.

## Implementation Constraints

- Serial, nunca paralelo, en el scheduler (single-writer del catálogo).
- Ningún secret commiteado; todo por env/secretos del mecanismo estándar del repo.
- El API expone solo GET; sin rutas de escritura nuevas.
- Hostnames exactos: `scrap-many-api.theelena.me` (prod) y `scrap-many-api.test.theelena.me` (test); la web `scrap-many.(test.)theelena.me` se documenta como origen CORS, no como host de este stack.
- CORS exact-origin: `WEB_ORIGIN` lista exacta de orígenes, sin wildcards.

## Likely Files

- `cli/src/commands/target.ts` (o registro equivalente) — nuevo target (editar siguiendo patrón).
- `infra/compose/scrap-many.yml` — stack del API + scheduler (crear).
- `infra/caddy/Caddyfile(.test)` — matchers nuevos (editar solo agregando).
- `infra/compose/scrap-many.env.example` — plantilla de env (crear).
- `docs/scrap-many-product/deploy-runbook.md` — runbook (crear).

## Validation

1. YAML de compose parsea sin errores (validador de sintaxis o equivalente del repo, sin levantar contenedores).
2. `bun run typecheck` de lo tocado en `cli/` exit 0.
3. Los 4 hostnames aparecen exactos y consistentes entre Caddy, env y runbook (grep cruzado).
4. El scheduler definido garantiza serialidad (revisable en config/entrypoint) y maneja los códigos de error documentados.
5. Runbook revisado: cada paso es ejecutable por el operador sin contexto extra; incluye comando de verificación post-arranque (`curl /health`, `curl /freshness`).
6. Prettier/eslint limpio en archivos tocados.

## Expected Final Report

Comienza reafirmando el Task Anchor (objetivo, unidad, condición de éxito). Luego: archivos creados/editados, decisiones de target y cron, resultados de validación (exit codes, parseo YAML, grep de hostnames), qué queda pendiente para el operador (credenciales VPS, primer deploy real), bloqueos, y hallazgos out-of-scope como evidencia mínima.
