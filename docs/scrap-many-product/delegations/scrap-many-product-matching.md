# Matching entre tiendas: grupos de producto y job diario (FR-6)

## Task Anchor

- Objetivo del usuario (verbatim): "cuando un producto está en ambas tiendas, podemos comparar los precios. ¿Cómo determinamos que es un mismo producto? ¿usamos IA para esto?" — decidido: estrategia por capas en la spec, IA solo como árbitro offline.
- Unidad autorizada: implementar el matching entre tiendas de FR-6 — migración aditiva `product_groups` + miembros, job de matching (capas exact keys → normalización → embeddings/LLM verificador por fases), exposición de grupos en la API read-only y consumo en web/chat.
- Condición observable de éxito: tras correr el job contra un catálogo de prueba con productos duplicados entre tiendas (fixtures), los duplicados quedan agrupados con confianza auto-agrupable, los ambiguos quedan marcados `unsure` para revisión, y `GET /offers` expone el grupo de modo que una card puede mostrar "mismo producto en N tiendas".

## Required Agent

`feature-executor`

## Context

- Repo: space `scrap-many` de elena (worktree del workspace Herdr, rama `scrap-many`); packages en `apps/scrap-many/*`.
- Spec normativa: `/home/leobar37/code/scrap-many/docs/scrap-many-product/spec.md` — **FR-6 completo** (leerlo; define las 3 capas y las reglas no negociables).
- Requisito previo: foundation migrada e integrada; cron diario corriendo (el job de matching se encadena serial **después** de la ingesta).
- Estado actual verificado: identidad es por tienda (`identityHash(storeId, externalId)` en `@scrapito/contracts`, `IDENTITY_HASH_VERSION`); `products` tiene `name`, `brand`, `canonical_url`, FTS5 sobre `name/brand/seller_name`; **no** hay columna de EAN/modelo ni grupos.
- VTEX (promart, oechsle) expone EAN en su API pública de búsqueda; Falabella/Ripley a veces lo incluyen en `__NEXT_DATA__` — verificar contra los fixtures ya checkeados antes de depender de ello.

## Objective

El catálogo agrupa productos idénticos entre tiendas de forma durable; la UI y el chat leen grupos (nunca calculan matching en runtime); el job corre offline post-ingesta y es serial.

## Scope

1. Migración numerada aditiva (siguiente número libre, mismo estilo de las existentes): `product_groups` (id, estado: `auto` | `review` | `merged`, señales usadas, timestamps) y `product_group_members` (product_id, group_id, confidence, método: `ean` | `model` | `normalize` | `embedding` | `llm`).
2. Extracción de señales: opcionalmente persistir EAN/model_code extraídos en la ingesta (columna nueva en `products` o tabla de atributos — decidir según fixtures; aditivo siempre).
3. Match job (`apps/scrap-many/ingest`): corre post-ingesta en el scheduler; capas en orden — EAN exacto → brand+model exacto → normalización de títulos + FTS/trigram candidates + scoring → (fase 2) embeddings como generador de candidatos → (fase 3) LLM verificador batch solo para ambiguos, con schema estricto `{same_product: yes|no|unsure, confidence, reason}`, cacheado por content hash. Solo auto-agrupa confianza alta; `unsure` a cola de revisión (estado `review`).
4. API read-only: exponer grupos en `GET /offers` y `GET /products/:id` (campo `group` con miembros y precios actuales por tienda) — GET only, cursor opaco intacto.
5. Web: la card/grupo muestra comparación "mismo producto en N tiendas: S/899 Promart · S/949 Ripley…" con el menor resaltado.
6. Chat: tool que consulta por grupo; sin grupo, match aproximado en la respuesta con el rótulo "probablemente el mismo producto" — nunca muta grupos.

## Final API / data contract

- `GET /offers` (y respuestas de grupo): cada offer puede llevar `groupId: string | null` y, cuando hay grupo, `groupStores: Array<{storeId, effectiveCents, productId}>` ordenado por precio ascendente.
- `product_groups`: `id INTEGER PK`, `status TEXT CHECK IN ('auto','review','merged')`, `method TEXT`, `confidence INTEGER 0-100`, `created_at/updated_at`. Miembros: `(group_id, product_id)` únicos, `signal TEXT`, `confidence INTEGER`.
- Invariantes: un producto pertenece a lo sumo a un grupo; el precio jamás participa como señal de matching; ninguna escritura fuera del job (single-writer del ingest).

## Non-Goals

- No implementar embeddings ni LLM verifier si las capas determinísticas cubren el MVP (fases 2–3 quedan preparadas como interfaces, no obligatorias en esta unidad).
- No modificar lógica de precios (`deriveOffer`, `current_offers`) ni scrapers de adquisición (salvo extracción aditiva de EAN/model si los fixtures lo justifican).
- No matching en runtime de queries; no IA en el camino de cada request.
- No tocar la cola de revisión como UI humana completa (basta el estado `review` consultable; la herramienta de revisión es unidad posterior).

## Ownership

- Autorizado escribir: `apps/scrap-many/{contracts,catalog,ingest,api}/**` (migraciones, stores read, job, API), secciones de web/chat que consumen `group` en `apps/stuff/scrap-many/**`.
- Solo lectura: `tari/**`, `infra/**`, spec normativa en este repo.
- Coordinar con el orquestador si el scheduler del VPS necesita cambios de contrato (borde con la delegación de deploy).

## Stop Criteria

Entregables y validación completos. Bloqueo externo (ej. fixtures sin EAN y sin modelos extraíbles en alguna tienda) pausa solo la capa afectada con reporte y propuesta.

## Out-of-Scope Findings

Hallazgos fuera de la unidad (bugs preexistentes de packages, API o web) se reportan con evidencia mínima sin reparar ni subdelegar. No auto-autorizar expansión.

## Implementation Constraints

- Single-writer intacto: solo el ingest escribe grupos; el API sigue readonly físico.
- Migración aditiva, numerada, sin editar migraciones existentes; `DB_NOT_READY` es stop condition.
- Determinismo primero: el resultado del job debe ser reproducible con los mismos datos (sin llamadas no cacheadas en fase determinística); el LLM verifier se cachea por content hash y registra modelo/versión.
- Precios en céntimos enteros PEN; nada de floats.
- Rate limit del LLM verifier acotado por budget del job; sin budget, la fase 3 se salta y deja pares en `review` (fail-open hacia revisión, nunca auto-agrupar dudoso).

## Likely Files

- `apps/scrap-many/catalog/src/migrations/0013_product_groups.sql` (crear; 0013 es el siguiente número libre — 0001..0012 contiguas).
- `apps/scrap-many/catalog/src/{read,write}/**` — queries de grupos y store de escritura del job (editar).
- `apps/scrap-many/contracts/src/**` — schemas de señales y campos de grupo en DTOs (editar).
- `apps/scrap-many/ingest/src/**` — job de matching y encadenado post-ingesta (editar).
- `apps/scrap-many/api/src/app.ts` — exposición de `groupId`/`groupStores` (editar).
- `apps/stuff/scrap-many/**` — comparación en card y tool de chat por grupo (editar).

## Validation

1. `bun run typecheck` y tests de los packages tocados exit 0.
2. Migración corre en SQLite temporal; re-corrida es idempotente.
3. Test de integración con catálogo seed (mismo producto en 2 tiendas con EAN; par de títulos ambiguos; producto único): EAN agrupa auto, ambiguo queda `review`, único queda sin grupo.
4. El job es serial y reproducible: dos corridas con mismos datos producen mismos grupos (sin LLM en el camino determinístico).
5. `GET /offers` devuelve `groupId`/`groupStores` para el seed y la web muestra la línea comparada.
6. Prettier/eslint limpio en archivos tocados.

## Expected Final Report

Comienza reafirmando el Task Anchor (objetivo, unidad, condición de éxito). Luego: contrato implementado, qué capa de matching quedó activa (fases 2–3 preparadas o activas), resultados de validación (exit codes, escenario seed → resultado), evidencia de hallazgos sobre disponibilidad de EAN por tienda, bloqueos, y hallazgos out-of-scope como evidencia mínima.
