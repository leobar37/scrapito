---
id: scrap-many:matching
meta: M5
status: pending
model: zai/glm-5.3
technique: Capas incrementales con catálogo seed (TDD): EAN/modelo → normalización → embeddings → LLM verificador
input: delegations/scrap-many-product-matching.md
depends-on: [scrap-many:integration]
token-budget: 2000000
attempt-cap: 2
created: 2026-09-13
updated: 2026-09-13
report: reports/m5-matching.md
---

<!-- BLOQUE OBJETIVO (verbatim a la sesión OMP) -->

## Objective

Implementar el matching entre tiendas (FR-6): migración aditiva
`0013_product_groups.sql` + job de matching offline serial post-ingesta
(capa EAN exacto → brand+modelo → normalización+FTS; embeddings y LLM
verificador como fases preparadas), exposición `groupId`/`groupStores` en la
API, comparación de precios en la web y lectura por grupos en el chat. Nunca
matching en runtime; el precio jamás es señal de matching.

## Success criteria

1. Migración `0013` aditiva corre en SQLite temporal y es idempotente.
2. Test de integración con catálogo seed: duplicado con EAN → grupo `auto`;
   par ambiguo → queda en `review`; producto único → sin grupo.
3. Job reproducible: dos corridas con mismos datos producen los mismos
   grupos (sin IA en el camino determinístico).
4. `GET /offers` expone `groupId` y `groupStores` (ordenado precio asc) para
   el seed; la web muestra la línea comparada entre tiendas.
5. El job corre serial tras la ingesta (single-writer intacto); sin budget
   LLM, la fase IA se salta y los ambiguos quedan en `review` (fail-open).
6. `bun run typecheck` + tests verdes; prettier/eslint limpio.

## Verification

```bash
bun run db:migrate                # migración 0013 aplicada (SQLite temporal)
bun run test                      # incluye test seed del matching
bun run ingest -- <run de prueba sobre seed>   # job encadena post-ingesta
# dos corridas del job → diff de grupos vacío
bun run dev:api & curl /offers    # groupId/groupStores presentes
```

## Boundaries

- Permitido: `apps/scrap-many/{contracts,catalog,ingest,api}/**` y consumo de
  grupos en `apps/stuff/scrap-many/**`.
- Denylist: no modificar `deriveOffer`/`current_offers`; no escribir grupos
  fuera del job; no matching en el camino de request; no editar migraciones
  0001–0012; no auto-agrupar confianza baja/dudosa.

## Stop conditions

- Tope: 2 spawns; presupuesto 2M tokens.
- Si los fixtures no exponen EAN/modelo en alguna tienda, pausar ESA capa con
  evidencia y propuesta (las demás capas siguen).
- Escalar si el LLM verificador requiere proveedor/credenciales sin definir
  (open question de la spec): la fase queda preparada, no bloqueante.

<!-- FIN BLOQUE OBJETIVO -->

## Run log (append-only, coordinador)

| Fecha | Evento | Detalle |
|---|---|---|
| — | — | — |

## Evidence

(vacío hasta la primera corrida)

## Findings out-of-scope

—
