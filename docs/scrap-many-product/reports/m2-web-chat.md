# Reporte M2 — Web + Chat (Hito 2)

**Meta:** `scrap-many:web-chat` (M2) · **Task climier:** `T-m2-web-chat`
**Estado:** ✅ **COMPLETE** — aceptada por `coordinator` el 2026-09-13 20:40:14Z
**Ejecución:** 19:32 → 20:40 (~68 min; 3 enmiendas de contrato en caliente absorbidas sin reinicio)

## Objetivo (reafirmado, con enmiendas)

Sitio stuff `apps/stuff/scrap-many/` (plantilla elite-coffee) con landing
minimalista + eslogan "Busca cualquier cosa, sin barreras.", /offers con
filtros, detalle con historial; y chat **dentro del API** con **motor
`@tarileo/ai` por debajo** (in-process, sin `@tarileo/chat`/Redis/BullMQ),
sin autenticación, con **budget por visitante** y toolset completa de búsqueda.

## Entregado (commit `99da2b109`, rama `scrap-many`)

- **Sitio**: TanStack Start espejo elite-coffee (stuff.config, wrangler sin
  deploy); hero con eslogan (`SearchHero.tsx`), chips con dot de frescura,
  "Ofertas de hoy", atajos de categoría; `/offers` con filtros
  tienda/calidad/precio/orden en URL + cursor opaco; `/products/:id` con chart
  SVG de historial + badges de mínimo histórico; widget de chat (fetch puro,
  visitorId anónimo). **0 imports `@scrapito/*`, 0 SQLite.**
- **Chat in-API** (`api/src/chat/`): agente REAL sobre `@tarileo/ai`
  (createTari + AgentBuilder + createTariToolFactory + runtime in-process +
  credencial vercel-ai-gateway). 4 tools read-only espejo del GET surface:
  `search_offers`, `get_product`, `offer_history`, `stores_freshness`.
  Budget diario por visitante anónimo (`SCRAP_CHAT_BUDGET_TURNOS_DIA`, día
  Lima, rechazo amable), rate-limit por sesión y proceso, Idempotency-Key con
  replay, ownership visitorId (403), CORS POST /chat/* solo `WEB_ORIGIN`.
  Estado de chat en memoria — jamás toca `scrap.sqlite`.

## Gate del coordinador (reproducido)

| Verificación | Resultado |
|---|---|
| Deps API: `@tarileo/ai` workspace ✓, sin tarileo-chat/bullmq/ioredis | ✓ |
| Site sin `@scrapito` (grep=0) | ✓ |
| Eslogan en hero · 4 tools en `tools.ts` · budget en `config.ts`+`guards.ts` | ✓ |
| install 0 · api tests **11/0** · integration **32/32** (security suite) | ✓ |
| Site: typecheck 0 · vitest **21/21** · vite build 0 · root typecheck 0 | ✓ |
| **Smoke en vivo (gateway key runtime)**: sesión 201 → presentación del agente → búsqueda honesta sin resultados + sugerencias (tools ejecutadas) → 3er turno `budgetExhausted:true` con mensaje amable (límite=2) | ✓ |
| Aislamiento: `99da2b109` solo en `scrap-many`; main avanzó por trabajo del operador (merge H4 lo considera) | ✓ |
| Borde compartido: 1 línea `.prettierignore` (espejo elite-coffee, documentado) | ✓ |

## Enmiendas de contrato absorbidas en caliente

1. 19:38 — chat dentro del API (sin @tarileo/chat)
2. 19:52 — motor Tari (`@tarileo/ai`) + toolset completa
3. 19:55 — diseño minimalista, eslogan, sin auth, budget por visitante

## Hallazgos out-of-scope

- OMP headless browser no alcanza loopback del host (netns distinto): los
  smokes con browser necesitan IP Tailscale + `SCRAP_PUBLIC_READS=true`
  (procesos efímeros). Relevante para el runbook de M3.
- Búsqueda en vivo en tiendas (propuesta del operador) → **FR-7 diferida**
  (post-M4, respeta single-writer).

## Estado del DAG

`T-m2 done` · **T-m3-vps-deploy bloqueada por `G-vps-creds`** (alias SSH del
VPS) · T-m4 bloqueada por T-m3 + `G-domain-prod`.
