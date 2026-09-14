---
id: scrap-many:vps-deploy
meta: M3
status: complete     # pending | active | paused | budget-limited | complete | dropped
model: zai/glm-5.3-flash
technique: Config-as-code con validación sintáctica (sin levantar infraestructura)
input: delegations/scrap-many-vps-deploy.md
depends-on: [scrap-many:foundation]
token-budget: 800000
attempt-cap: 2
created: 2026-09-13
updated: 2026-09-13
report: reports/m3-vps-deploy.md
---

<!-- BLOQUE OBJETIVO (verbatim a la sesión OMP) -->

## Objective

Preparar el despliegue de Scrap-Many en un VPS aislado como config validada:
target en elena-cli (`target add scrap-many --type ssh --ssh-alias …`),
compose `infra/compose/scrap-many.yml` (API + scheduler serial + volúmenes),
entradas Caddy para `scrap-many-api.(test.)theelena.me`, plantilla de env sin
secrets, cron diario serial que respeta el single-writer, y runbook operativo.
Nada se levanta: el operador despliega con el runbook.

## Success criteria

1. Target registrado según sintaxis real de `cli/src/commands/target.ts`.
2. `infra/compose/scrap-many.yml` parsea como YAML válido (validator o parseo
   equivalente, sin `up`).
3. Entradas Caddy (test wildcard + prod explícito) con los 4 hostnames
   exactos, consistentes entre Caddy/env/runbook (grep cruzado).
4. Plantilla de env documenta todas las variables requeridas
   (`SCRAP_USER_AGENT`, `SCRAP_PUBLIC_READS`, `WEB_ORIGIN`, puerto, rutas).
5. El scheduler es serial por diseño y maneja `WRITER_LOCKED` /
   `CHALLENGE_DETECTED` / `CIRCUIT_OPEN` / `BUDGET_EXHAUSTED` registrando y
   continuando.
6. Runbook con orden de arranque, verificación (`/health`, `/freshness`),
   backup de SQLite y rollback; cada paso ejecutable sin contexto extra.
7. `bun run typecheck` verde en lo tocado de `cli/`; prettier/eslint limpio.

## Verification

```bash
# YAML válido (sin levantar contenedores):
python3 -c "import yaml,sys; yaml.safe_load(open('infra/compose/scrap-many.yml'))"   # exit 0
# Hostnames consistentes:
grep -rn 'scrap-many-api' infra/caddy/ infra/compose/scrap-many.yml docs/scrap-many-product/deploy-runbook.md
bun run typecheck   # si se tocó cli/
```

## Boundaries

- Permitido: `infra/compose/scrap-many.yml` (nuevo), entradas Caddy propias
  (solo agregar), registro/docs del target, plantilla env propia, runbook.
- Denylist: `docker`/`docker compose up`/cualquier comando que cree contenedores
  (`docker compose config` solo-render permitido); modificar stacks ajenos;
  tocar `apps/**`; commitear secrets/IPs.

## Stop conditions

- Tope: 2 spawns; presupuesto 800k tokens.
- Pausar y escalar si el registro del target requiere credenciales reales del
  VPS (dato del operador), o si el estándar de deployment exige algo que
  contradice la regla docker (reportar, no ejecutar).

<!-- FIN BLOQUE OBJETIVO -->

## Run log (append-only, coordinador)

| Fecha | Evento | Detalle |
|---|---|---|
| 2026-09-13 21:35 | **G-vps-creds RESUELTO**: VPS creado por el coordinador vía relay al Brave del operador (login Google usatloqueando@gmail.com → Vultr deploy-beta: Cloud Compute vc2-1c-2gb $10 + backups $2 = $12/mes, Miami, Ubuntu 24.04, hostname scrap-many). Root password usada UNA vez para inyectar pubkey (rotación pendiente del operador). Docker 29.8 + Compose v5.5.1 instalados; ufw 80/443 abiertos; DNS `scrap-many-api.theelena.me` creado via `elena cloudflare dns set` (token CF nuevo creado en dashboard y **Doppler elena-tech/prd reparado** — el anterior daba 401); Caddy nativo 2.11.4 con TLS LE activo (placeholder 200). Operador decidió: **Docker/compose es la vía de deployment**. `T-m3-vps-deploy` → ready. |
| 2026-09-13 23:20 | Worker `climier submit` (commit `06ab6874c`, 7 archivos +656: compose/Dockerfile/Caddyfiles/env/scheduler+invocations/runbook). | |
| 2026-09-13 23:25–23:30 | **GATE del coordinador**: YAML parse ✓ · `docker compose config --quiet` render ✓ · runbook presente en repo docs ✓ · hostnames 4×prod+3×test consistentes ✓ · target `scrap-many` registrado (ssh, /opt/theelena) ✓ · scheduler STRICTLY serial (for-of, serial:true, 4 invocaciones) ✓ · typecheck 0 ✓ · Caddyfile.test solo +9 líneas ✓ · sin secrets/IPs ✓. | |
| 2026-09-13 23:31 | `climier accept` → **done** (23:31:10Z). `G-domain-prod` resuelto con evidencia (TLS prod + Workers vivos) → **T-m4-integration ready**. **M3 CERRADA.** | |

## Evidence

(vacío hasta la primera corrida)

## Findings out-of-scope

—
