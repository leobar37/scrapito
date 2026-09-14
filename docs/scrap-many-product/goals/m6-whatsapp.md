---
id: scrap-many:whatsapp
meta: M6
status: draft
model: por definir
technique: por diseñar
input: por escribir (FR-4 de spec.md)
depends-on: [scrap-many:integration]
token-budget: null
attempt-cap: null
created: 2026-09-13
updated: 2026-09-13
report: reports/m6-whatsapp.md
---

<!-- BLOQUE OBJETIVO (borrador — se fija al activar la meta) -->

## Objective

Digest/envío de ofertas por WhatsApp usando el stack existente
(`tari/whatsapp` + Evolution API del backend elena). Diseño diferido hasta
que FR-1..FR-3 estén estables; la única obligación previa ya cubierta es
mantener el API auto-contenido para que un worker futuro lea ofertas sin
acceso al engine.

## Success criteria

(por definir: al menos criterios binarios de entrega, opt-in, y unloj de
mensajes)

## Verification

(por definir)

## Boundaries

(por definir; ya fijos: no acoplarse al engine de ingesta, respetar
single-writer y API readonly)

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
