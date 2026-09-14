---
id: scrap-many:integration
meta: M4
status: pending
model: coordinador (sesión principal) + subagentes verifier
technique: Verificación cruzada end-to-end por capas
input: delegaciones M1–M3 (todas completas)
depends-on: [scrap-many:web-chat, scrap-many:vps-deploy]
token-budget: 500000
attempt-cap: 1
created: 2026-09-13
updated: 2026-09-13
report: reports/m4-integration.md
---

<!-- BLOQUE OBJETIVO (ejecutado por el coordinador, no por spawn) -->

## Objective

Validar el flujo completo de Scrap-Many end-to-end sobre el stack que el
operador levante con el runbook de M3, con verificación independiente por
capa (subagentes verifier), y mergear la rama `scrap-many` a `main` solo si
el flujo pasa: API arriba por el edge → web muestra ofertas reales → chat
responde con precios reales → cron dispara la ingesta diaria.

## Success criteria

1. `GET https://scrap-many-api.test.theelena.me/health` responde ok por el
   edge (y prod cuando exista).
2. La web en su URL de test muestra ofertas con frescura y detalle con
   historial.
3. El chat responde una pregunta de precio con datos reales del catálogo
   (tienda + precio + link), verificable contra el API.
4. El cron ejecutó una corrida de ingesta (evidencia en `GET /updates` o
   eventos de run) sin violar single-writer.
5. Verificadores por capa (API, web, chat, scheduler) reportan verde con
   evidencia propia y sin contradicciones entre sí.
6. Merge a `main` de theelena completado (o PR listo si el operador prefiere
   revisar).

## Verification

```bash
curl -fsS https://scrap-many-api.test.theelena.me/health
curl -fsS https://scrap-many-api.test.theelena.me/offers?limit=5
curl -fsS https://scrap-many-api.test.theelena.me/updates
# web y chat: verificación visual/asistida por verifier subagents con screenshots
# scheduler: run del día presente en /updates con status ok
```

## Boundaries

- Permitido: verificación de solo lectura del stack + merge/PR del worktree.
- Denylist: levantar contenedores yo mismo (el operador usa el runbook);
  cambiar código salvo fixes menores de integración previa autorización;
  tocar prod antes de que el operador lo habilite.

## Stop conditions

- Cualquier capa en rojo → no merge; diagnóstico y devolución a la meta dueña.
- El operador no levanta el stack → meta `paused` (bloqueo externo).

<!-- FIN BLOQUE OBJETIVO -->

## Run log (append-only, coordinador)

| Fecha | Evento | Detalle |
|---|---|---|
| — | — | — |

## Evidence

(vacío hasta la corrida)

## Findings out-of-scope

—
