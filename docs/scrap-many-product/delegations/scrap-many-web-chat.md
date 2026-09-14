# Sitio stuff scrap-many: ofertas UI + chat tari

## Task Anchor

- Objetivo del usuario (verbatim): "la web será scrap-many… quiero usar nuestro agente para poder probar el chat y preguntar sobre los productos… input muy grande… abajo las tiendas, por ejemplo Ripley, Promart, y rápidamente las ofertas que los agentes han hecho de manera diaria".
- Unidad autorizada: crear el sitio stuff `apps/stuff/scrap-many/` con landing de búsqueda (hero input grande, chips de tiendas con freshness, ofertas del día) y **chat self-contained dentro del API de Scrap-Many** (endpoints de sesión/turno en `apps/scrap-many/api`, ejecución in-process, tool `search_offers` propia — SIN `@tarileo/chat`, sin Redis/BullMQ), consumiendo el catálogo read-only directamente.
- Condición observable de éxito: el sitio corre en dev, la landing muestra ofertas reales desde el API local, y el chat responde "¿cuánto cuesta una lavadora?" citando ofertas reales (tienda, precio, link) obtenidas vía tool `search_offers`.

## Required Agent

`feature-executor`

## Context

- Repo: space `scrap-many` de elena (worktree del workspace Herdr, rama `scrap-many`).
- Spec normativa: `/home/leobar37/code/scrap-many/docs/scrap-many-product/spec.md` (secciones Boundary, FR-1, FR-2).
- Requisito previo: la delegación `scrap-many-foundation-migration.md` completada (API corriendo en local; si el API no está disponible, mockear el contrato `GET /offers` para desarrollo pero dejar la URL configurable).
- Patrón de sitio stuff a copiar: `apps/stuff/elite-coffee/` (TanStack Start + `stuff.config.json` con `deploy.cloudflare`, `wrangler.jsonc`, `@cloudflare/vite-plugin`).
- Chat (enmiendas 2026-09-13): endpoints en `apps/scrap-many/api` con **motor `@tarileo/ai` por debajo** (agent runtime in-process: sesiones, tools, gateway — leer `tari/ai/src/index.ts` y su README; NO `@tarileo/chat`, sin Redis/BullMQ, server independiente). Sin autenticación; **budget por visitante anónimo** (límite de turnos/tokens por env `SCRAP_CHAT_*`, agotado → respuesta amable; estado en store propio del API, nunca `scrap.sqlite`).
- Toolset completa del agente: `search_offers`, `get_product` (detalle+variantes), `offer_history`, `stores_freshness`; system prompt en español citando tienda/precio/edad y enlazando la tienda; honesto sin resultados (búsqueda en vivo = FR-7, fuera de alcance).
- Origen CORS: el API es exact-origin allow-list; en dev configurar `WEB_ORIGIN` del API con el origen del sitio dev.

## Objective

Un sitio publicable en Cloudflare Workers con: (1) landing de ofertas funcional contra el API, (2) widget de chat anónimo que responde preguntas de ofertas con datos reales y links, (3) configuración de despliegue lista (sin desplegar).

## Scope

1. Scaffold `apps/stuff/scrap-many/` siguiendo la convención stuff (nombre, `stuff.config.json`, wrangler, Tailwind v4, TanStack Start).
2. Landing: hero con input de búsqueda grande (guarda en URL state `?q=`), chips de tiendas con dot de frescura (`GET /freshness`), grid "Ofertas de hoy" (`quality=verified_discount&sort=updated_desc`), links de categoría precocinados (`/offers?q=televisor`, etc.), contador "hace Xh" por card.
3. Ruta `/offers` con grilla + paginación por cursor opaco + filtros básicos (store, quality, precio máx).
4. Ruta de producto con historial de precio (`GET /offers/:id/history`).
5. Chat: widget consumiendo los endpoints del PROPIO API; motor `@tarileo/ai`; toolset completa (`search_offers`, `get_product`, `offer_history`, `stores_freshness`); rate-limit + budget por visitante; provider LLM por env (`SCRAP_CHAT_*`) sin secrets; sin key → tests con mock.
6. Diseño: minimalista, UNA paleta coherente, tipografía limpia, sin abuso de degradados; eslogan "Busca cualquier cosa, sin barreras." en el hero; sin autenticación. Env vars documentadas: `VITE_PUBLIC_API_BASE_URL`, `SCRAP_CHAT_*`.

## Non-Goals

- No desplegar a Cloudflare (solo dejar config lista; el deploy va con la delegación de VPS/edge).
- No implementar WhatsApp ni alertas.
- No modificar `tari/**` ni importarlo; el resto de `apps/scrap-many/*` solo recibe las ADICIONES de chat del API (endpoints + config).
- No login/cuentas de usuario (chat anónimo del runtime).
- No lógica de precios en el cliente: el precio efectivo y "verificado" vienen del API.

## Ownership

- Autorizado escribir: `apps/stuff/scrap-many/**`, `apps/scrap-many/api/**` (solo adiciones de chat), entradas de registro del sitio (índice de stuff si el CLI lo requiere).
- Si el registro de sitios stuff requiere tocar `cli/src/` o config compartida, coordinar con el orquestador antes de editar (borde compartido).

## Stop Criteria

Entregables y validación completos. Bloqueo externo (ej. API no disponible y contrato ambiguo) pausa solo esta unidad con reporte.

## Out-of-Scope Findings

Hallazgos fuera de la unidad (bugs de tari/chat, del API o de otros sitios stuff) se reportan con evidencia mínima sin repararlos ni subdelegar. No auto-autorizar expansión.

## Implementation Constraints

- El chat es read-only: ninguna tool puede disparar scraping, escrituras o mutaciones; el system prompt lo prohíbe explícitamente.
- Cursor opaco: pasarlo verbatim, nunca decodificarlo.
- Precios solo en céntimos enteros y formateo a soles en presentación (`/100`).
- Respuestas del chat citan edad de la observación ("visto hace Xh") usando `/freshness` o campos del API — no inventar frescura.
- Mobile-first (grid 2 columnas en móvil), Tailwind v4 del repo.

## Likely Files

- `apps/stuff/scrap-many/**` — sitio completo (crear).
- `apps/stuff/scrap-many/stuff.config.json`, `wrangler.jsonc` — deploy config (crear, sin ejecutar deploy).
- Posible entrada en índice/registro de stuff del CLI (editar solo si el patrón lo exige; coordinar borde).

## Validation

1. `bun install` y `bun run dev` (o el comando del sitio) levantan el sitio sin errores.
2. Con el API local corriendo: la landing muestra ≥1 oferta real y los chips muestran frescura por tienda.
3. Búsqueda con `?q=` filtra resultados (ej. "lavadora").
4. Chat: enviar "¿cuánto cuesta una lavadora?" → respuesta con ≥1 oferta real, tienda, precio y link a la tienda (verificar que la tool se invocó).
5. `bun run typecheck` del sitio exit 0; prettier/eslint limpio.
6. Build del sitio exit 0 (sin desplegar).

## Expected Final Report

Comienza reafirmando el Task Anchor (objetivo, unidad, condición de éxito). Luego: estructura del sitio creada, cómo se montó el chat (runtime, tools, system prompt), resultados de validación (exit codes, capturas o output del chat), decisiones tomadas (ej. mock vs API real), bloqueos, y hallazgos out-of-scope como evidencia mínima.
