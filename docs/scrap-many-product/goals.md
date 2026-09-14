# Plan de Metas — Scrap-Many sobre OMP

> Ejecución del producto por **metas independientes**, cada una una sesión OMP
> propia (RPC), coordinada por el agente principal. Las delegaciones bajo
> `delegations/` son las entradas; este archivo es el registro maestro de
> **cómo, con qué modelo y con qué técnica** se ejecuta cada una.

## 0. Roles

- **Coordinador** (esta sesión, el agente principal): spawn, monitoreo,
  steering, gate de aceptación, integración y merge. Nunca ejecuta una meta
  completa él mismo salvo `M4 integration` (verificación).
- **Meta** = una sesión OMP independiente corriendo sobre el worktree del
  **space `scrap-many`** (workspace Herdr de elena, rama `scrap-many` desde
  `main`; levantado con `bun run elena workspace up scrap-many`). Una meta =
  una unidad autorizada = una delegación.

## 1. Contrato de ejecución de una meta (playbook RPC)

Cada meta se lanza y se vigila igual; solo cambian modelo, técnica y gate.

```jsonc
// 1. Spawn — cliente TS RpcClient del paquete global (bun), o JSONL crudo;
//    el cliente Python omp_rpc NO está instalado localmente (verificado)
omp --mode rpc --cwd <worktree del space scrap-many>   # vía: elena workspace status scrap-many

// 2. Fijar identidad y plan ANTES del primer prompt
{ "type": "set_model", "provider": "<p>", "modelId": "<m>" }        // modelo de la tabla §2
{ "type": "set_session_name", "name": "scrap-many:<meta>" }         // nombre de la tarea
{ "type": "set_todos", "phases": [...] }                            // fases de la delegación, pre-sembradas
{ "type": "set_subagent_subscription", "level": "progress" }        // ver progreso de sus subagentes

// 3. Arrancar con el CONTRATO DE META (ver §1.1) + ruta de la delegación
{ "type": "prompt", "message": "<contrato> Lee y ejecuta /home/leobar37/code/scrap-many/docs/scrap-many-product/delegations/<file>.md" }

// 4. Vigilancia (coordinador)
{ "type": "get_state" }        // isStreaming, contextUsage.percent, todoPhases
// fin real de turno SOLO con agent_end donde isTerminal !== false

// 5. Steering mid-flight (nunca espera bloqueante)
{ "type": "steer", "message": "prioriza X; no toques <borde compartido>" }
```

Notas verificadas en la doc de OMP (`docs/rpc.md` y prompts de goals del repo):

- En RPC los argumentos CLI `@file` se **rechazan**: el prompt lleva la ruta y
  el agente lee el archivo con su propia herramienta `read`.
- Goal mode nativo (`/goal`, `goal({op:"complete"})`) es TUI/ACP; para sesiones
  RPC se **embebe el contrato de meta en el prompt** (portable y auditable).
- `prompt` es ack inmediato; la completitud real es `agent_end isTerminal`.
- Modos de fallo RPC investigados (ack≠done, stdin cerrado, framing v1/v2,
  `session_busy`/`stale_cursor`, `set_model` inválido, gap de goal mode):
  [`rpc-failure-modes.md`](./rpc-failure-modes.md).
- De la CLI de elena solo usamos el ciclo del space (`workspace up/status/
  list/down/remove`). `elena goal` fue evaluado y descartado por el operador
  (no funciona bien): las metas son sesiones RPC propias, no goals de elena.
- **Climier** (task DAG, instalado como clone `~/code/climier` + symlink
  `~/.local/bin/climier`; corre bajo Bun) es el registro de ciclo de vida:
  `T-m1-foundation`…`T-m7-factory` + gates `G-go-launch` / `G-vps-creds` /
  `G-domain-prod` (abiertos) y `G-dep-policy` (resuelto). Proyecto climier:
  `/home/leobar37/code/scrap-many` (`.climier.json` commiteable; estado vivo
  en `~/.climier`). Es agnóstico: registra, no ejecuta — el orquestador manda.

### 1.1 Contrato de meta (va al inicio de cada prompt; plantilla completa: [`spawn-prompt.md`](./spawn-prompt.md))

El prompt de arranque se compone de: (a) el **bloque objetivo** extraído
verbatim del archivo persistido de la meta (`goals/<meta>.md`, entre los
comentarios `BLOQUE OBJETIVO`), que usa la estructura canónica de goal mode
de OMP — `## Objective / ## Success criteria / ## Verification / ##
Boundaries / ## Stop conditions`, con criterios binarios y verificación
exacta (exigencia de `/guided-goal`); (b) las reglas de meta; (c) la ruta de
la delegación para el detalle táctico.

```
<bloque objetivo verbatim de goals/<meta>.md>

Presupuesto: <token-budget> tokens. Tope de intentos: <attempt-cap>.
Agotarse NO es completar.

Reglas de meta (no negociables):
1. El objetivo persiste íntegro; nunca redefinir éxito como un subconjunto
   más fácil ni dar por hecho lo ya hecho.
2. Antes de declarar terminado: audita el estado REAL del repo contra CADA
   entregable (lee archivos, corre los checks, evidence directa y actual).
3. Alcance de la verificación = alcance de lo que afirmas. Un check angosto
   no prueba una afirmación amplia.
4. Si algo falta: sigue trabajando. Si el bloqueo es externo: detente,
   reporta qué falta y qué decisión se necesita. Nunca inventes evidencia.
5. Reporte final: reafirma el objetivo, lista entregables con evidencia
   (rutas + resultados de comandos), bloqueos y hallazgos out-of-scope.
```

### 1.2 Ciclo del coordinador por meta (con climier como registro)

1. **Pre**: gates abiertos resueltos (`G-go-launch`…) → worktree del space al
   día → `climier take T-<meta> --as scrap-many:<meta>` → leer
   `goals/<meta>.md` → `status: active` → spawn → set_model/name/todos →
   prompt (bloque objetivo + reglas + delegación).
2. **Durante**: `get_state` periódico; steer solo si desvía de scope/non-goals;
   cada evento (spawn, steer, abort) se appendea al Run log del goal file y a
   la bitácora de PROGRESS.md.
3. **Submit**: la sesión entrega evidencia → `climier submit T-<meta> --note
   "<resumen evidencia>" --as scrap-many:<meta>`. `submitted` NO desbloquea
   nada.
4. **Gate + accept**: el reporte NO cierra la meta. El coordinador reproduce
   los checks en el worktree (verification scope = claim scope); si pasan →
   `climier accept T-<meta> --as coordinator` (esto desbloquea dependientes);
   si fallan → `climier reject T-<meta> --reason "<gap>"` + steer + reanudar.
5. **Cierre**: `status: complete` + `updated` en el goal file; reporte en
   `reports/<meta>.md`; el check de completitud (checklist PROGRESS + celda
   Estado §2) se marca SOLO a partir del `accept`.
6. **Fallo**: budget agotado → `budget-limited` (+ `climier release` si había
   claim); bloqueo externo → `paused`; meta inválida → `climier cancel`;
   `done` equivocado → `climier reopen`. El worktree conserva el avance.

### 1.3 Archivo persistido por meta (`goals/<meta>.md`)

Cada meta tiene **un archivo persistido** — contrato y estado durable que
sobrevive a sesiones, crashes y handoffs. Formato alineado con el `Goal`
nativo de OMP (`state.ts`): el frontmatter es el estado, el bloque objetivo
es el contrato.

- **Frontmatter**: `id` (= session name), `meta`, `status` (`pending`
  pre-spawn; luego el enum nativo de OMP: `active | paused | budget-limited
  | complete | dropped`), `model`, `technique`, `input` (delegación),
  `depends-on`, `token-budget`, `attempt-cap`, `created`/`updated`, `report`.
- **Bloque objetivo** entre `<!-- BLOQUE OBJETIVO -->` y
  `<!-- FIN BLOQUE OBJETIVO -->`: las 5 secciones canónicas en orden. Se envía
  verbatim al spawn y es la única definición de éxito que la meta acepta.
- **`## Run log`**: append-only del coordinador (fecha, evento, detalle).
  Nunca reescribir ni borrar entradas.
- **`## Evidence`**: rutas + exit codes + salidas clave que respaldan el gate.
- **`## Findings out-of-scope`**: hallazgos reportados que no se repararon.
- División de trabajo: el **archivo de meta** es contrato + estado; la
  **delegación** es detalle táctico (contexto, likely files, formato de
  reporte). Si conflicto: gana el archivo de meta y se corrige la delegación.

## 2. Registro de metas

| # | Tarea (session name) | Modelo orquestador | Técnica | Entrada (delegación) | Gate de aceptación | Depende de | Estado |
|---|---|---|---|---|---|---|---|
| M1 | `scrap-many:foundation` | `zai/glm-5.3` (el más capaz disponible) | **Executor por delegación**: sesión única ejecuta la migración + adaptación de deps; subagentes `scout` puntuales para reconocer configs de theelena | `scrap-many-foundation-migration.md` | typecheck ✓, tests ✓, `db:migrate` SQLite temporal ✓, API **Elysia** `/health`+`/offers` ✓, `scrapers list` ✓, **deps elena** (zod 4.4.3, 0 `z.record` 1-arg) ✓, security suite ✓ | — | [x] complete (19:30:56Z, commit `4256493ec`) |
| M2 | `scrap-many:web-chat` | `zai/glm-5.3` | **Patrón espejo + chat self-contained**: plantilla elite-coffee; chat DENTRO del API sobre **`@tarileo/ai`** in-process (3 enmiendas absorbidas en caliente) | `scrap-many-web-chat.md` | build ✓, ofertas renderizadas, eslogan + minimalista ✓, 4 tools ✓, budget por visitante **verificado en vivo** (budgetExhausted amable) ✓, smoke chat real ✓ | M1 | [x] complete (20:40:14Z, commit `99da2b109`) |
| M3 | `scrap-many:vps-deploy` | `zai/glm-5.3-flash` | **Config-as-code con validación sintáctica**: genera target/compose/Caddy/cron/runbook; valida sin levantar nada (regla docker) | `scrap-many-vps-deploy.md` | YAML parsea ✓, typecheck de `cli/` ✓, 4 hostnames consistentes por grep cruzado ✓, serialidad del scheduler revisable ✓ | M1 | [ ] pending |
| M4 | `scrap-many:integration` | **Coordinador** (yo) + subagentes verificadores | **Verificación cruzada end-to-end**: operador levanta el stack con el runbook; yo valido el flujo completo con subagentes `verifier` independientes por capa | delegaciones M1–M3 | API arriba → web muestra ofertas → chat responde precios reales → cron dispara → merge a `main` | M2, M3 | [ ] pending |
| M5 | `scrap-many:matching` | `zai/glm-5.3` (o el más capaz a la fecha) | **Capas incrementales con catálogo seed (TDD)**: primero EAN/modelo determinístico con test seed (auto/review/único), luego embeddings, luego LLM verificador; cada capa detrás del mismo contrato de datos | `scrap-many-product-matching.md` | test seed: duplicado EAN agrupa `auto`, ambiguo queda `review`, único sin grupo ✓; job serial y reproducible (2 corridas = mismos grupos) ✓; `GET /offers` expone `groupId`/`groupStores` ✓ | M4 | [ ] pending |
| M6 | `scrap-many:whatsapp` | por definir | por diseñar (FR-4: digest WhatsApp vía `tari/whatsapp` + Evolution API) | por escribir | por definir | M4 | [ ] draft |
| M7 | `scrap-many:scraper-factory` | por definir | **Pipeline agente generador**: discovery → adapter → fixtures → aprobación humana → canary (FR-5) | por escribir | por definir | M5 | [ ] draft |

Detalle y estado por meta: `goals/m1-foundation.md` · `m2-web-chat.md` ·
`m3-vps-deploy.md` · `m4-integration.md` · `m5-matching.md` · `m6-whatsapp.md`
(draft) · `m7-scraper-factory.md` (draft). Formato: §1.3.

Convención del check: `[x] complete` SOLO cuando `climier accept` fue emitido
por el coordinador tras reproducir el gate Y el goal file dice
`status: complete`. Checklist en vivo: [`PROGRESS.md`](./PROGRESS.md); estado
del DAG: `climier status` (manda sobre todo archivo).

Modelos (verificados en `~/.omp/agent/config.yml`): `zai/glm-5.3` es el más
capaz configurado hoy (el de esta sesión); alternativas disponibles:
`zai/glm-5.3-flash` (económico), `openai-codex/gpt-5.6-sol/luna`,
`muse-code/muse-spark-1.3`. Ajustable por meta vía `set_model`; confirmar con
`get_available_models` antes de cada lanzamiento. M3 puede usar
`zai/glm-5.3-flash` por ser generación de config acotada; cualquier meta puede
subirse de modelo si empieza a fallar por razonamiento.

## 3. Reglas transversales (invariantes, aplican a toda meta)

- Single-writer: solo el ingest escribe el catálogo; API readonly físico.
- Nunca docker/compose up: las metas producen config validada; el operador
  levanta. `docker compose config` (solo render) permitido, nada más.
- Precios: céntimos enteros PEN. El precio nunca es señal de matching.
- No editar migraciones existentes; solo aditivas numeradas.
- Sin secrets commiteados; `SCRAP_USER_AGENT` honesto siempre.
- Cada meta escribe su reporte final como
  `docs/scrap-many-product/reports/<meta>.md` (versionado en este repo;
  NO confundir con `/reports/` de la raíz, que es transitorio y gitignored).
  Evidencia mínima: rutas + exit codes, además del mensaje de sesión.

## 4. Dependencias (waves)

```
M1 foundation ──┬── M2 web-chat ──┬── M4 integration ──┬── M5 matching ──┬── M7 factory
                └── M3 vps-deploy ┘   (coordinador)    └── M6 whatsapp
M2 ∥ M3 en paralelo (ownership disjunto: apps/stuff/** vs infra/** + cli/)
```

## 5. Presupuestos iniciales (a calibrar tras M1)

| Meta | Budget tokens (sugerido) | Razón |
|---|---|---|
| M1 | 3M | migración multi-package + batería completa |
| M2 | 2M | UI desde plantilla + integración chat |
| M3 | 800k | config acotada, sin runtime |
| M4 | 500k | solo verificación (coordinador) |
| M5 | 2M | matching por capas con TDD |

El presupuesto es límite de costo/deriva, no meta de consumo: agotarse sin
completar deja la meta activa y se reporta (regla 4 del contrato).

## 6. Estado verificado (scouts, 2026-09-13)

Hechos comprobados contra las máquinas locales antes de cerrar este plan:

- OMP local: binario `~/.local/bin/omp`, paquete `@oh-my-pi/pi-coding-agent`
  17.4.2; `--mode rpc` probado con frame `ready` (exit 0). Flags de spawn
  relevantes: `--cwd`, `--provider`, `--model`, `--mode`, `-p/--print`,
  `--max-time`, `--session-dir`.
- Goal mode nativo NO se expone como comando RPC (solo evento `goal_updated`)
  → el contrato embebido en el prompt (§1.1) es el mecanismo correcto.
- theelena está en `main` y NO existe aún worktree/rama scrap-many (M1 parte
  de cero). `target add <id> --type ssh --ssh-alias … --repository-root …
  --worktree-root …` es la sintaxis real de registro de targets.
- `apps/stuff/elite-coffee` = TanStack Start + Cloudflare (wrangler.jsonc),
  scripts build/dev/deploy verificados — plantilla válida para M2.
- ~~`tari/chat` exporta `createPublicAssistantApi`…~~ (enmienda 2026-09-13:
  verificado que existe, pero **ya no se usa**: el chat es self-contained en
  el API — tari/chat queda como referencia de diseño únicamente).
- scrap-many: scripts raíz `typecheck`/`test`/`db:migrate`/`ingest`/
  `build:web` y subcomandos `scrapers list`/`target run`/`offers query`
  verificados; siguiente migración libre = **0013**; writer lease
  `catalog-ingest` (TTL 60s, heartbeat 10s).
