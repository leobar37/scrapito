---
id: scrap-many:scraper-factory
meta: M7
status: draft
model: por definir
technique: Pipeline agente generador (discovery → adapter → fixtures → aprobación humana → canary)
input: por escribir (FR-5 de spec.md)
depends-on: [scrap-many:matching]
token-budget: null
attempt-cap: null
created: 2026-09-13
updated: 2026-09-13
report: reports/m7-scraper-factory.md
---

<!-- BLOQUE OBJETIVO (borrador — se fija al activar la meta) -->

## Objective

Pipeline de generación asistida de scrapers para escalar a "todas las tiendas
del Perú": un agente analiza una tienda nueva (VTEX/Shopify/Next.js SSR),
genera un adapter contra los templates existentes, valida offline con
fixtures + `selfCheck()`, y pasa por aprobación humana antes de promocionarlo
al registry con canary (el lane repair/canary hash-bound del repo fuente es
el template).

## Success criteria

(por definir: binarios por etapa del pipeline; nada llega a producción sin
aprobación humana explícita)

## Verification

(por definir)

## Boundaries

(ya fijos: todo scraper nuevo pasa por el chokepoint de política de red;
honest UA; sin ejecución de código remoto arbitrario)

## Stop conditions

(por definir)

<!-- FIN BLOQUE OBJETIVO -->

## Run log (append-only, coordinador)

| Fecha | Evento | Detalle |
|---|---|---|
| — | — | — |

## Evidence

—

## Findings out-of-scope

—
