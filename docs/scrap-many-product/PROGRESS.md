# PROGRESS — Scrap-Many (bitácora del orquestador)

> **Memoria persistente del coordinador.** Este archivo es la fuente de verdad
> del *dónde estamos*. Cualquier instancia del orquestador (post-compaction,
> handoff o nueva sesión) **debe leer este archivo primero** y actualizarlo al
> cerrar cada turno con avance. Append-only en la bitácora; el checklist y el
> snapshot se reescriben al estado actual.

**Última actualización:** 2026-09-13 · **Fase:** docs + DAG climier listos; M1 enriquecida (deps elena + Elysia); esperando G-go-launch

## Cómo retomar (leer en orden)

1. Este archivo (estado + bitácora).
2. `goals.md` — registro de metas, playbook RPC y formato de goal.
3. `goals/<meta-activa>.md` — contrato y Run log de la meta en curso.
4. `rpc-failure-modes.md` — si hay una sesión RPC viva o por diagnosticar.
5. `climier status` (desde este repo) — el DAG manda sobre el ciclo de vida.
6. Space `scrap-many` (workspace de elena sobre Herdr): worktree y rama con
   `bun run elena workspace status scrap-many --json`; en el worktree,
   `git status` / `git log --oneline -5` — el estado REAL manda sobre
   cualquier reporte.

## El Espacio (nombres fijos)

| Qué | Valor |
|---|---|
| Repo producto (docs, fuente de scrapito) | `/home/leobar37/code/scrap-many` |
| Repo destino (elena) | `/home/leobar37/code/theelena` (rama `main`) |
| **Space** (workspace Herdr de elena) | id **`scrap-many`** · rama **`scrap-many`** (desde `main`) · worktree se descubre con `workspace status` |
| Sesiones OMP (RPC) | `scrap-many:foundation`, `scrap-many:web-chat`, `scrap-many:vps-deploy`, `scrap-many:integration`, `scrap-many:matching` |
| **Climier** (registro del DAG) | clone `~/code/climier` (corre bajo Bun) → symlink `~/.local/bin/climier` · proyecto: este repo · tareas `T-m1..T-m7` + gates `G-*` · actualizar = `git -C ~/code/climier pull` |
| Dominios | API `scrap-many-api.(test.)theelena.me` · web `scrap-many.(test.)theelena.me` |

Crear el space (paso Pre de M1; workspace **neutro** — sin `--product` —
porque el producto aún no se registra en el CLI):

```bash
cd /home/leobar37/code/theelena   # en main: --base default = HEAD de main
bun run elena workspace up scrap-many --json
bun run elena workspace status scrap-many --json   # → worktreePath, rama, panes
```

Nota: de la CLI de elena usamos **solo el ciclo del space** (`workspace
up/status/list/down/remove`). `elena goal` fue evaluado y **descartado** (no
funciona bien, criterio del operador): las metas corren como sesiones OMP RPC
propias (playbook de `goals.md` §1) con `--cwd <worktree del space>`.

## Loop de monitoreo M1 (ACTIVO — hasta el accept de T-m1-foundation)

Dos jobs de fondo despiertan al coordinador automáticamente:

- `bg_1` (submit/muerte): despierta cuando `climier show T-m1-foundation`
  marca `submitted` o cuando muere el PID del worker → ejecutar el GATE.
- `bg_2` (ticker ~10 min): al sonar cada TICK hacer, en ≤1 min:
  1. `climier status | head -12` + `climier history T-m1-foundation` (¿add-notes?)
  2. Kernel JS: bytes de `m1buf`, contador de herramientas, `get_state`
     (isStreaming, contextUsage.percent, todoPhases) — celda eval ≤10s.
  3. 1 línea de avance en la bitácora (tick N: buffer, fase, streaming).
  4. Si 2 ticks sin crecimiento de buffer → `steer` al worker pidiendo status
     breve + investigar; si el proceso murió → diagnóstico (sesión persistida,
     re-spawn --continue si quedan intentos; cap 2).
  5. Re-armar el ticker (`sleep 600` async). NO dormir >10s en una celda eval.
  Si el kernel se reseteó (handles perdidos): el worker murió con él —
  pgrep para confirmar y re-spawn con --continue.

## Hitos de ejecución (cómo se lleva a cabo la tarea total)

Cada hito se ejecuta con el MISMO bucle conjunto (climier + sesiones OMP +
goal files + space). Ver detalle del bucle en `goals.md` §1.2.

| Hito | Tarea climier | Entregable observable | Cómo se cierra |
|---|---|---|---|
| **H1 · Setup + migración** | `T-m1-foundation` | `apps/scrap-many/{contracts,catalog,ingest,api}` viven en el space, deps elena (zod 4.4.3, TS 5.9.3), API en Elysia, tests verdes | `climier accept` tras reproducir batería completa (typecheck/tests/db:migrate/curl/scrapers list/grep z.record/security) |
| **H2 · Web + Chat** | `T-m2-web-chat` | `apps/stuff/scrap-many` sirve landing/ofertas/detalle + chat con `search_offers` | accept tras build ✓ + render local + chat con precios reales |
| **H3 · Deploy config** | `T-m3-vps-deploy` | target + compose + Caddy + cron serial + runbook (sin levantar nada) | accept tras YAML ✓ + hostnames ✓ + serialidad ✓ |
| **H4 · Integración + merge** | `T-m4-integration` | stack levantado por el operador con el runbook; flujo completo verificado; rama `scrap-many` mergeada a `main` | accept tras verificación cruzada por capas (verifiers) |
| **H5 · Matching** | `T-m5-matching` | `0013_product_groups` + job serial + `groupId`/`groupStores` + comparación en UI/chat | accept tras test seed (auto/review/único) + reproducibilidad |


## Checklist maestro de metas (check de completitud)

Regla: se marca `[x]` SOLO tras `climier accept T-<meta> --as coordinator`
(emitido por el coordinador tras reproducir el gate) Y `status: complete` en
el goal file. `submit` nunca marca. El DAG (`climier status`) manda.

- [x] **M1 foundation** — migrar 4 packages + deps elena + API Elysia · `goals/m1-foundation.md` / `T-m1-foundation` · `zai/glm-5.3` · ✅ **DONE 19:30Z** (accept tras gate 9/9; commit `4256493ec`; reporte `reports/m1-foundation.md`)
- [x] **M2 web-chat** — stuff site + chat in-API sobre `@tarileo/ai` · `goals/m2-web-chat.md` / `T-m2-web-chat` · `zai/glm-5.3` · ✅ **DONE 20:40Z** (gate con smoke en vivo: agente Tari + budget; commit `99da2b109`; reporte `reports/m2-web-chat.md`)
- [x] **M3 vps-deploy** — compose + Caddyfile + env + cron + runbook · `T-m3-vps-deploy` · `glm-5.3-flash` · ✅ **DONE 23:31Z** (gate completo: YAML/compose render/serial/hosts/runbook; commit `06ab6874c` + 5 hotfixes H4)
- [ ] **M4 integration** — stack arriba + merge a main · `T-m4-integration` · 🔄 **EN CURSO** (stack up: api healthy + edge + scheduler; E2E API 200; **5 bugs de imagen corregidos en caliente**; merge pendiente)
- [ ] **M5 matching** — grupos entre tiendas (FR-6) · `goals/m5-matching.md` · `zai/glm-5.3` · 2M · *(dep: M4)*
- [ ] **M6 whatsapp** — digest WhatsApp (FR-4) · `goals/m6-whatsapp.md` · draft · *(dep: M4)*
- [ ] **M7 scraper-factory** — pipeline generador (FR-5) · `goals/m7-scraper-factory.md` · draft · *(dep: M5)*

## Snapshot actual

| Ítem | Estado |
|---|---|
| spec.md (FR-1..6 + orquestación OMP + política deps) | ✅ completo |
| goals.md (registro + playbook + formato goal + ciclo climier) | ✅ completo |
| 7 goal files persistidos | ✅ (M1–M5 pending, M6–M7 draft) |
| 4 delegaciones | ✅ (foundation actualizada con deps+Elysia) |
| rpc-failure-modes.md | ✅ investigación inicial |
| spawn-prompt.md | ✅ plantilla canónica del prompt de spawn (placeholders + valores por meta) |
| DAG climier | ✅ 7 tareas + 4 gates; G-dep-policy **resuelto** (zod 4.4.3, TS 5.9.3, Elysia en M1, bun test queda, agent-browser/robots-parser quedan); abiertos: G-go-launch, G-vps-creds, G-domain-prod |
| Climier npm→bun + PR upstream | ✅ shebang bun + README runtime + **agent skill estándar skills.sh**; PR codefensory/climier#1 (OPEN, 4 archivos, 3 commits) |
| Space `scrap-many` (workspace de elena) | ✅ creado 19:05 — worktree `/home/leobar37/.herdr/worktrees/theelena/scrap-many` (rama `scrap-many`, HEAD b236ab1da), Herdr `w4M` |
| M1 spawn | ✅ M1 aceptada 19:30:56Z · **M2 aceptada 20:40:14Z** (gate propio + smoke chat en vivo) · DAG: solo T-m3 bloquea el avance (G-vps-creds) |

## Bitácora (append-only)

| Fecha | Entrada |
|---|---|
| 2026-09-13 | Análisis de ambos repos; spec + 4 delegaciones + FR-6 (matching) escritos y verificados con 3 scouts (OMP local 17.4.2: RPC ok, goal-mode no expuesto por RPC; theelena en main, sin worktree scrap-many; gates de scrap-many verificados, next migration = 0013). Plan de metas sobre OMP (`goals.md`) + 7 goal files persistidos con estructura canónica (5 secciones, frontmatter de estado). PROGRESS.md creado como memoria del orquestador. Próximo: lanzar M1 (crear worktree + spawn RPC `zai/glm-5.3`). |
| 2026-09-13 (2) | Inventario de deps con 2 scouts (elena: zod 4.4.3, TS 5.9.3, bun 1.1.38, Elysia 1.4.29, sin hono root; scrapito: zod 3.24.1, TS 5.7.2, hono 4.6.14, censo zod v4 = 8× z.record 1-arg, 5× .url(), 0 transforms). Decisiones del operador (resueltas en G-dep-policy): convergencia total — zod 4.4.3 + TS 5.9.3 + toolchain elena + API Hono→**Elysia en M1**; tests siguen bun test. Climier adoptado (evaluación: agnóstico, registra no ejecuta) con ciclo completo take→submit→accept; DAG creado (7 tareas, 4 gates); instalado como clone ~/code/climier + symlink; agente ClimierBun convirtiéndolo a Bun + PR upstream. Docs actualizados: spec constraints, delegación foundation (scope 6-7, validation 7-8), m1 goal file, goals.md (M1 + ciclo §1.2), PROGRESS. |
| 2026-09-13 (3) | ClimierBun completó: único shebang node del repo → bun, sin deps (stdlib-only) así que diff = 1 archivo; suite temporal 7/7 PASS (init→accept) bajo bun con CLIMIER_HOME aislado; fallos de `bun test` sobre la suite propia son limitación documentada de bun (test-in-test, oven-sh/bun#5090), no del CLI; artifacts temporales de ~/.climier limpiados, proyecto real intacto (12 nodos). PR #1 abierto en codefensory/climier desde fork leobar37. Verificado por coordinador: shebang, status, git limpio, PR OPEN. |
| 2026-09-13 (4) | Steering del operador: el PR también debía actualizar el README. ClimierBun añadió doc del runtime Bun en la sección Install (Requires Node 20+ → "or Bun 1.3+ as an alternative runtime"; bloque `bun bin/climier.mjs --help` tras el dev block; camino npm/Node intacto), commit 3c89507 sobre run-with-bun. Verificado por coordinador: PR #1 = exactamente bin/climier.mjs (+1/-1) y README.md (+9/-1), clone limpio. |
| 2026-09-13 (5) | Operador pidió skill global de climier → no existía (verificado ~/.agents y ~/.factory); creado `~/.agents/skills/climier/` (SKILL.md + references/commands.md) + symlink factory. Luego: skill agregado al repo climier bajo estándar skills.sh (vercel-labs/skills: skills/<name>/SKILL.md, frontmatter name+description) por ClimierBun en inglés/portable (`skills/climier/` + references), README con sección "Agent skill" y `npx skills add codefensory/climier`, descubrimiento verificado con `npx skills add ./ --list`. PR #1 retitulado honestamente: "Run under Bun, document the runtime, and ship an agent skill". Verificado por coordinador: 4 archivos exactos, frontmatter, tree limpio. Hallazgo: el repo climier ya tenía skills propios en .agents/skills/ (climier-worker, spec-pipeline) — no tocados. |
| 2026-09-13 (6) | **H1 LANZADO**: operador dio go → G-go-launch resuelto → T-m1-foundation taken (in_progress) → space creado en 1s (worktree/rama scrap-many/Herdr w4M) → goal file active → prompt construido (contrato verbatim, 89 líneas) → spawn 1 arrancó bien pero murió a los ~3min por timeout del kernel del coordinador (failure mode #3: stdin cerrado; sesión persistida) → spawn 2 con --continue resumió la sesión y el worker sigue (actividad: 773 eventos, 2.6MB de stream). Lección operativa: polls en celdas ≤10s. Pendiente: worker completa 9 criterios → submit → mi gate → accept. |
| 2026-09-13 (7) | **Prueba del cron forzada por el operador**: TICK de 15s → disparó a las 14:13:36 (15.02s exactos) y despertó al coordinador — mecanismo confirmado. Rutina ejecutada: climier sin add-notes del worker (solo take); kernel: worker **streaming activo**, buffer 327MB, contexto 10.3% (~103K/1M), todos del worker reorganizados por él mismo con progreso (fase 2: 2/6). Ticker real `bg_2` sigue armado (10 min); watcher `bg_1` (submit/muerte) activo. |
| 2026-09-13 (8) | TICK 10min #1: worker M1 sano y avanzando — streaming activo, contexto 16.2% (~162K/1M), **fase 2 completa (6/6), trabajando fase 3 (2/7)**; sin add-notes (sin bloqueos); proceso vivo. Climier UI expuesta por Tailscale `http://100.83.90.33:7788` (patch bind `CLIMIER_UI_HOST` en rama local `ui-bind-host` + symlink `src/ui→ui` por bug de layout upstream). Mantención: buffer del kernel recortado a 2MB (acumulado 696MB procesados). Ticker re-armado (`bg_12`). |
| 2026-09-13 (9) | **M1 CERRADA ✅**: submit del worker 19:26Z con evidencia completa → gate del coordinador 9/9 (355 tests 0 fail, 12 migraciones, API Elysia /health + /offers + /freshness exactos, 4 scrapers, 0 z.record 1-arg, prettier limpio, aislamiento verificado: commit solo en rama scrap-many, main intacto) → `climier accept` 19:30:56Z → **T-m2-web-chat ready**. Incidentes del gate: puerto 3000 ocupado (validado con SCRAP_PORT=3118; M3 debe fijar puerto explícito), zombies del API por pkill con patrón erróneo (limpiados). Reporte en `reports/m1-foundation.md`; patrón de monitoreo persistido como knowledge `K-bg-monitoring-pattern`. Elysia confirmado en package.json (elysia ^1.4.29 + @elysiajs/cors, sin hono). |
| 2026-09-13 (10) | **H2 LANZADO**: go del operador → `climier take T-m2-web-chat` (19:32:49Z) → goal file active → prompt M2 (81 líneas, contrato verbatim + nota de dependencia: API M1 listo, SCRAP_PORT para puerto libre) → spawn RPC `scrap-many:web-chat` (zai/glm-5.3, todos 5 fases, config ✓✓✓✓, agent_start ✓). Watcher (`bg_3`) + ticker 10min (`bg_4`) armados. Proceso M1 (PID 675541) sigue vivo idle — sesión separada, sin conflicto. |
| 2026-09-13 (11) | **ENMIENDA H2** (aclaración del operador): Scrap-Many es un producto INDEPENDIENTE en su propio servidor — el backend del chat vive dentro de `apps/scrap-many/api` (endpoints sesión/turno in-process, sin Redis/BullMQ, SIN importar @tarileo/chat). Steer al worker M2 con ack ✓ (19:38Z, aún en fase de lectura — sin trabajo desperdiciado). Amendados: goal file m2 (objetivo, criterios 6-8, boundaries, stop conditions + entrada de run log), delegación web-chat (unidad, contexto chat, scope 5-6, non-goals, ownership), spec (Boundary, FR-2, env vars, tabla delegaciones, open question de placement RESUELTA), goals.md (fila M2 + nota §6). FR-4 (WhatsApp) quedará bajo el mismo principio de independencia al diseñarse. |
| 2026-09-13 (12) | TICK M2 #1: worker sano — streaming activo, ctx 13.9%, **fase Preparación completa (1/1), en fase Sitio (0/3)**; la fase Chat muestra 4 tareas (re-planificada tras el steer de la enmienda ✓); sin add-notes; 2 procesos omp (M1 idle + M2 activo). Buffer recortado (314MB procesados). Ticker re-armado. |
| 2026-09-13 (13) | TICK M2 #2: progreso material — **`apps/stuff/scrap-many/` existe** (scaffold visible junto a elite-coffee), fase Chat 2/4 (endpoints del API en curso), Sitio 0/3 pendiente de marcar; ctx 20%, streaming activo, sin bloqueos. Trim buffer (776MB acumulado). Ticker re-armado. |
| 2026-09-13 (14) | TICK M2 #3: evidencia material creciendo — **`apps/scrap-many/api/src/chat/` existe** (chat in-API per enmienda), sitio con `dist/` ya generado + README/eslint.config; 6 archivos sin commitear (worker commitea al final, patrón M1); ctx 24.5%, streaming, Chat 2/4, sin bloqueos. Ticker re-armado. |
| 2026-09-13 (15) | **ENMIENDAS 2 y 3 de H2** (operador): (2) motor del chat = **Tari por debajo** (`@tarileo/ai` in-process, aclaración "quise decir tari") + toolset completa de búsqueda (search_offers, get_product, offer_history, stores_freshness); (3) diseño minimalista (una paleta, sin abuso de degradados), eslogan "Busca cualquier cosa, sin barreras.", sin autenticación, budget por visitante anónimo en el chat (env-configurable). Ambos steers al worker con ack ✓ (19:52/19:55). Búsqueda en vivo en tiendas propuesta por el operador → **FR-7 deferida** (post-M4, respeta single-writer) agregada a spec. Docs: FR-1/FR-2 actualizados, m2 criterios 3/6-8, delegación scope/contexto. |
| 2026-09-13 (16) | TICK M2 #4: **Sitio 3/3 completo**, Chat 3/4 — módulo api/src/chat/ robusto (agent, routes, store=budget, tools, model, config, context + test); ctx 28.5%. ⚠️ api/package.json aún sin `@tarileo/ai` (steers 2/3 posiblemente pendientes de consumo al cierre de turno) — si el submit llega sin motor Tari, el gate rechaza con ese gap. 7 archivos sin commitear. Ticker re-armado. |
| 2026-09-13 (17) | TICK M2 #5: ✅ **`@tarileo/ai` adoptado** — `api/package.json` declara `"@tarileo/ai": "workspace:*"` y `agent.ts` dice "on the REAL @tarileo/ai runtime" (imports + memory session store de testing). Chat 3/4, Validación 0/1 pendiente; ctx 33.3%, 8 archivos en progreso. Vigilancia del tick anterior resuelta. Ticker re-armado. |
| 2026-09-13 (18) | TICK M2 #6–7 + watcher re-armado (tope 58min alcanzado sin submit, worker vivo): chat 3/4 sostenido, ctx 33→35%, streaming; ciclo #7 con menos output (34MB) — vigilancia: si el próximo tick no crece el buffer, steer pidiendo status. |
| 2026-09-13 (19) | **M2 CERRADA ✅**: submit 20:12Z (commit 99da2b109: sitio stuff + chat in-API sobre @tarileo/ai con 4 tools, budget, guards, idempotencia) → gate del coordinador completo (deps limpias, 21/21 vitest site, 11/0+32/32 api/integration, aislamiento, borde .prettierignore 1 línea) + **smoke en vivo**: presentación del agente, búsqueda honesta sin resultados con sugerencias, y budgetExhausted:true al 3er turno con rechazo amable (límite=2, key gateway runtime sin commitear) → `climier accept` 20:40:14Z. newly_ready: [] — **T-m3 (H3) es la única vía de avance, bloqueada por G-vps-creds**. Reporte en reports/m2-web-chat.md. Hallazgo: browser headless OMP no ve loopback (netns) → smokes por Tailscale IP; nota para runbook M3. |
| 2026-09-13 (20) | **VPS CREADO Y ONLINE por el coordinador vía relay al Brave del operador** (Mac): login Google usatloqueando@gmail.com (SSO same-tab; popup bloqueado por Brave → form.submit) → Vultr deploy-beta → Cloud Compute vc2-1c-2gb $10 + backups $2 = **$12/mes aprobados** · Miami · Ubuntu 24.04 · hostname scrap-many · **IP 45.77.199.28**. Root password leída del panel (ojo) → usada UNA vez para inyectar pubkey id_ed25519 (rotación pendiente del operador) → SSH por clave OK. **Docker 29.8.0 + Compose v5.5.1** instalados (decisión del operador: compose es LA vía). ufw: solo 22 venía → abiertos 80/443. **DNS**: token CF de Doppler daba 401 (vencido) → token nuevo creado en dashboard vía relay (Edit zone DNS, solo theelena.me) → **Doppler elena-tech/prd reparado** → `elena cloudflare dns set` OK → A scrap-many-api 45.77.199.28 (DNS-only). **TLS**: Caddy nativo 2.11.4 + LE → https://scrap-many-api.theelena.me = **200**. G-vps-creds resuelto → T-m3 ready → worker M3 lanzado (flash). Relay: ws://127.0.0.1:19224 (omp browser-relay; Mac real detrás). |
| 2026-09-13 (21) | **🌐 WEB EN PRODUCCIÓN**: `https://scrap-many.theelena.me` = 200 (0.54s) vía Cloudflare Workers (custom domain, version bba80208). Vía: `elena stuff deploy cloudflare scrap-many --prod` desde el worktree (aviso del operador — existe CLI para stuff) con token Workers creado por relay en el dashboard (Account: all accounts + Zone theelena.me); build con VITE_PUBLIC_API_BASE_URL=https://scrap-many-api.theelena.me; wrangler.jsonc +routes custom_domain (commit fbecec7e5). Proyecto Doppler **scrap-many/prd creado** (CLOUDFLARE_DEPLOY_TOKEN guardado ahí; temp eliminado) → el CLI deploy queda verde. Token DNS (elena-tech/prd, reparado antes) y token deploy (scrap-many/prd) quedan separados por función. TICK M3 #1: worker diseñando Dockerfile.scrap-many (patrón COPY --parents + bun 1.3.14, ctx 8.4%). |
| 2026-09-13 (22) | TICK M3 #2: archivos materializándose — **`infra/compose/scrap-many.yml`** (api + migración one-shot + scheduler serial + caddy del stack con volúmenes/health/networks + manejo de site test), **`scrap-many.env.example`**, **`infra/docker/Dockerfile.scrap-many`**; ahora en Caddyfiles (stack + entrada test edge). Prep 3/3, ctx 12.7%. Ticker re-armado. |
| 2026-09-13 (23) | **M3 CERRADA ✅** (accept 23:31:10Z tras gate completo) + `G-domain-prod` RESUELTO con evidencia → T-m4 ready. **H4 EN CURSO**: stack levantado en VPS vía compose (repo transferido por git bundle 364MB). **5 bugs de imagen corregidos en caliente**: (1) @tarileo/testing faltante en install filtrado, (2) tari/ai no declara @tarileo/testing (1-line fix packaging), (3) fuentes tari/testing no copiadas al Dockerfile, (4) closure incompleto (database en credits/, rbac), (5) Caddyfile reverse_proxy sintaxis host:port. **E2E VERIFICADO**: `/health` 200, `/offers` vacío con facets, `/freshness`, CORS 200 desde web origin. Merge pendiente. |

## Pendientes del operador (bloqueos conocidos)

- ~~**G-go-launch**: orden de inicio para M1~~ → **resuelto 19:05** (go).
- **G-vps-creds**: alias/credenciales SSH del VPS nuevo (bloquea T-m3).
- **G-domain-prod**: confirmar `theelena.me` como raíz prod (bloquea T-m4).
