---
id: scrap-many:web-chat
meta: M2
status: complete     # pending | active | paused | budget-limited | complete | dropped
model: zai/glm-5.3
technique: Patrón espejo (plantilla elite-coffee) + chat self-contained dentro del API de scrap-many (sin dependencia de tari/**)
input: delegations/scrap-many-web-chat.md
depends-on: [scrap-many:foundation]
token-budget: 2000000
attempt-cap: 2
created: 2026-09-13
updated: 2026-09-13
report: reports/m2-web-chat.md
---

<!-- BLOQUE OBJETIVO (verbatim a la sesión OMP) -->

## Objective

Construir el sitio stuff de Scrap-Many en `apps/stuff/scrap-many/` (space
`scrap-many` de elena) usando `apps/stuff/elite-coffee` como plantilla (TanStack
Start + Cloudflare): landing con input de búsqueda protagonista, chips de
tiendas con dot de frescura (`/freshness`), "Ofertas de hoy", página de
resultados `/offers` con filtros y detalle de producto con historial de precio;
y montar el chat DENTRO del API de Scrap-Many (`apps/scrap-many/api`): endpoints
de chat (sesión/turno) con ejecución in-process y una tool `search_offers`
implementada en el propio API que lee el catálogo directamente — sin Redis,
sin BullMQ, sin importar `@tarileo/chat` ni nada de `tari/**` (Scrap-Many corre
independiente en su propio servidor; tari/chat solo como referencia de diseño).

## Success criteria

1. `apps/stuff/scrap-many/` existe con `stuff.config.json` runtime
   `tanstack-start` y deploy cloudflare, siguiendo la estructura de la
3. Con el API local (M1) corriendo, la landing renderiza ofertas reales y los
   chips muestran frescura por tienda; hero con eslogan **"Busca cualquier
   cosa, sin barreras."** y diseño minimalista (una paleta coherente, sin
   abuso de degradados).
4. `/offers?q=<término>` filtra por búsqueda y los filtros de tienda/precio
   funcionan contra el API real.
5. El detalle de producto muestra el historial de precio (`/offers/:id/history`).
6. El chat vive en `apps/scrap-many/api` con **motor Tari por debajo**
   (`@tarileo/ai` como librería in-process: agente, sesiones, tools, gateway;
   NO `@tarileo/chat`, sin Redis/BullMQ). Sin autenticación: cada visitante
   anónimo tiene **budget de uso** (límite de turnos/tokens configurable por
   env; agotado → respuesta amable). Estado de sesiones/budget en store
   propio del API, jamás en `scrap.sqlite`.
7. Toolset completa para búsquedas: `search_offers`, `get_product`,
   `offer_history`, `stores_freshness`. El chat responde "¿cuánto cuesta X?"
   citando tienda, precio y link; sin tool de escritura; honesto si no hay
   resultados (búsqueda en vivo = FR-7, NO en esta meta).
8. El app stuff no importa `@scrapito/*` ni abre SQLite: solo HTTP al API.

## Verification

```bash
cd apps/stuff/scrap-many
bun run typecheck && bun run test && bun run build    # exit 0 cada uno
bun run dev &                                          # con el API de M1 arriba
# landing: ofertas renderizadas, chips con frescura
# /offers?q=lavadora: resultados filtrados
# chat: "¿cuánto cuesta una lavadora?" → respuesta con tienda+precio+link reales
# API: curl al endpoint de chat responde (o test unitario del flujo si no hay LLM key)
```

## Boundaries

- Permitido: `apps/stuff/scrap-many/**` en el worktree; `apps/scrap-many/api/**`
  SOLO para agregar los endpoints de chat y su config (sin tocar lo migrado por
  M1 salvo adiciones); env vars documentadas (`SCRAP_CHAT_*`, provider LLM).
- Denylist: importar o modificar `tari/**` (lectura como referencia de diseño
  únicamente); sin Redis/BullMQ; `infra/**`, `cli/**`, `apps/stuff/elite-coffee/**`
  intocado; no deploy real a Cloudflare (solo config `wrangler.jsonc` lista);
  no scrapers; no secrets commiteados.

## Stop conditions

- Tope: 2 spawns; presupuesto 2M tokens.
- Si no hay API key del provider LLM para smoke en vivo: validar el flujo con
  tests unitarios (mock del provider) + env documentado; la prueba con key real
  queda para H4 (integración). No bloquear por esto.
- Pausar y escalar solo si el diseño del endpoint requiere una decisión de
  producto (ej. streaming vs respuesta única) que el coordinador deba decidir.
- Si el API de M1 no está disponible para pruebas, bloquear (dependencia), no
  simular respuestas del API en producción del código.

<!-- FIN BLOQUE OBJETIVO -->

## Run log (append-only, coordinador)

| Fecha | Evento | Detalle |
|---|---|---|
| 2026-09-13 19:32 | Go del operador (H2) → `climier take T-m2-web-chat --as scrap-many:web-chat` (in_progress, claim 19:32:49Z). M1 ya done: API Elysia disponible como dependencia. |
| 2026-09-13 19:38 | **ENMIENDA DE CONTRATO** (decisión del operador): el backend del chat vive DENTRO de `apps/scrap-many/api` (self-contained, in-process, sin Redis/BullMQ, SIN importar `@tarileo/chat` — Scrap-Many corre independiente en su propio servidor). Steer enviado al worker con ack ✓ (estaba en fase de lectura). Tari/chat queda como referencia de diseño únicamente. |
| 2026-09-13 19:52 | **ENMIENDA 2**: motor del agente = **Tari por debajo** (`@tarileo/ai` in-process — el usuario aclaró "quise decir tari", no otro nombre); tools completas (search_offers, get_product, offer_history, stores_freshness). Steer ack ✓. |
| 2026-09-13 19:55 | **ENMIENDA 3**: diseño minimalista (una paleta, sin abuso de degradados), eslogan "Busca cualquier cosa, sin barreras.", sin autenticación, **budget por visitante** en el chat (env-configurable). Búsqueda en vivo en tiendas = FR-7 deferido (post-servidor). Steer ack ✓. |
| 2026-09-13 20:12 | Worker `climier submit` (commit `99da2b109`) con evidencia + smoke propio (seed 16 productos, browser headless). | |
| 2026-09-13 20:25–20:39 | **GATE del coordinador**: estructura/deps (solo `@tarileo/ai`, 0 tarileo-chat/bullmq/redis; site 0 @scrapito), eslogan en SearchHero, 4 tools en tools.ts, budget impl (config+guards), install+tests (api 11/0 + integration 32/0), site tc 0 + vitest 21/21 + build 0, root tc 0, aislamiento (solo rama scrap-many), borde compartido .prettierignore 1 línea espejo. **Smoke en vivo mío**: sesión creada, turno 1 presentación, turno 2 búsqueda honesta sin resultados + sugerencias, turno 3 **budgetExhausted:true** amable (límite=2). | |
| 2026-09-13 20:40 | `climier accept --as coordinator` → **done** (20:40:14Z). `newly_ready: []` — T-m3 sigue bloqueada por `G-vps-creds`. **M2 CERRADA.** | |

## Evidence

Commit `99da2b109` (rama `scrap-many`, tree limpio; elena `main` avanzó a
`1cf36634c` por trabajo propio del operador — anotado para el merge de H4):

1. Sitio `apps/stuff/scrap-many/`: TanStack Start espejo elite-coffee, hero con
   eslogan "Busca cualquier cosa, **sin barreras.**" (`SearchHero.tsx`),
   chips frescura, /offers con filtros+cursor, /products/:id con chart SVG +
   badges mínimo histórico, widget chat (fetch puro, visitorId anónimo). 0
   imports `@scrapito/*` (grep). typecheck 0 · vitest **21/21** · vite build 0.
2. Chat en `apps/scrap-many/api/src/chat/` sobre **`@tarileo/ai`**
   (`"workspace:*"`; createTari + AgentBuilder + tool factory + runtime
   in-process). Sin `@tarileo/chat`/bullmq/ioredis (grep package.json). 4 tools
   read-only (`search_offers`, `get_product`, `offer_history`,
   `stores_freshness`). Budget diario por visitante (`SCRAP_CHAT_BUDGET_TURNOS_DIA`),
   rate-limit sesión/proceso, Idempotency-Key replay, ownership 403, CORS
   POST /chat/* solo WEB_ORIGIN. Tests api **11/0** + security suite **32/32**.
3. **Smoke en vivo del coordinador** (gateway key runtime, sin commitear):
   sesión 201 → turno 1 presentación real del agente → turno 2 búsqueda
   honesta sin resultados + sugerencias (tools ejecutadas) → turno 3
   `budgetExhausted:true` con mensaje amable (límite=2).

## Findings out-of-scope

- OMP headless browser no alcanza loopback del host (netns distinto) — smokes
  necesitan IP Tailscale + `SCRAP_PUBLIC_READS=true` (procesos efímeros).
  Reportado por el worker; relevante para el runbook de M3.
