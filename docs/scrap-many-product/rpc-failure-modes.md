# Modos de fallo RPC (`omp --mode rpc`) — investigación y mitigaciones

Fuente: `docs/rpc.md` del paquete local `@oh-my-pi/pi-coding-agent@17.4.2`
(leído completo) + verificación de `rpc-mode.ts`/`rpc-types.ts` locales.
Errores ordenados por probabilidad de mordernos en el plan de metas.

## 1. Confusión ack ≠ completado (EL más probable)

**Síntoma:** el coordinador cree que la meta terminó porque `prompt` respondió
`success: true`.

- `prompt`/`abort_and_prompt` son **ack inmediato** (aceptado ≠ ejecutado).
- Fin real de turno: `agent_end` con `isTerminal !== false`. Con
  `isTerminal: false` hay trabajo de mantenimiento/async agendado — NO es fin.
- Prompts locales (sin agente): completan vía `data.agentInvoked: false` en la
  respuesta o un `prompt_result` posterior; no emiten `agent_end`.
- `abort_and_prompt` no emite `agentInvoked` ni `prompt_result`: guiarse por
  eventos de sesión (path legado).

**Mitigación (nuestra):** el ciclo §1.2 de `goals.md` exige esperar
`agent_end isTerminal` y luego re-corro el gate yo mismo. Nunca cerrar meta
por ack.

## 2. Fallo diferido con el MISMO id

`prompt` responde success y **después** puede emitir una respuesta de error
con el mismo `id` si el agendado falló async. Si el coordinador deja de
escuchar ese id tras el ack, pierde el fallo.

**Mitigación:** mantener el mapa id→pendiente abierto hasta `agent_end`
(isTerminal) o error; correlacionar SIEMPRE por `id`, nunca por orden de
emisión (el ordering entre comandos concurrentes no está garantizado).

## 3. Muerte silenciosa por stdin cerrado

Cuando stdin se cierra: requests pendientes se rechazan, la sesión se
disposea y el proceso **exita 0** (parece "éxito"). Un script spawner de bun
que termine su propio stdin, o un pipe roto, mata la meta sin error.

**Mitigación:** el spawner mantiene stdin abierto mientras viva la meta
(proceso coordinador persistente o stream dedicado); monitorear también la
salida del proceso hijo (exit 0 inesperado = incidente a bitacorear).

## 4. Framing y límites de trama

- v1: trama física máx **1 MiB** por línea en stdout; salida sobredimensionada
  degrada (fallback acotado) o falla.
- v2 (opt-in): negociar con `negotiate_protocol {protocolVersion: 2}` → tramas
  grandes llegan como secuencia `rpc_chunk` (validar `chunkId/index/count/
  byteLength`, reensamblar en orden, límite de reensamblado **64 MiB**; sobre
  eso falla explícito).
- `get_messages` monolítico puede desbordar; usar `get_messages_page`
  (máx 256 mensajes/página, cursor opaco).

**Mitigación:** negociar v2 al conectar; paginar historiales; nunca asumir
que una respuesta grande llega entera en v1.

## 5. Errores de paginación con códigos específicos

`get_messages_page` puede fallar con `code`:
- `session_busy` — la sesión está streameando o compactando.
- `stale_cursor` — el snapshot cambió entre páginas (ej. un bash de fondo
  agregó mensajes).

**Mitigación:** ante cualquiera de los dos, descartar páginas parciales y
reintentar cuando `get_state.isStreaming === false && isCompacting === false`.

## 6. Errores de comando (recuperables, el proceso sigue vivo)

| Comando | Fallo | Mitigación |
|---|---|---|
| `set_model` | `Model not found: provider/model` | Validar contra `get_available_models` ANTES de cada spawn; el catálogo de config (`zai/glm-5.3`, `-flash`, `openai-codex/gpt-5.6-sol/luna`, `muse-code/muse-spark-1.3`) puede cambiar |
| `set_fast_mode` | "Fast mode is unavailable…" en modelos sin tier | Solo usarlo si se confirma soporte; disable es idempotente |
| `set_session_name` | Nombre vacío rechazado | Siempre setear `scrap-many:<meta>` |
| JSONL malformado | Respuesta `command: "parse"` con `id: undefined`; el loop sigue | Serializar con JSON.stringify (escapa `\n`); una línea = un comando no vacío |
| Comando desconocido | Respuesta con `id: undefined` aunque el request tuviera id | No correlacionar por id en estos casos; leer `command` de la respuesta |

## 7. Gap de goal mode por RPC (verificado en fuente)

No existe comando RPC para goal (`create/get/complete/resume/drop`); solo el
evento `goal_updated` llega al stream. `/goal` y `/guided-goal` son TUI/ACP
(upstream issue #8171). Por eso el plan **embebe el contrato de meta en el
prompt** (bloque objetivo de 5 secciones + reglas) — es portable y auditable,
y funciona idéntico en TUI si algún día se corre interactivo.

## 8. Compaction y contexto a mitad de meta

- `auto_compaction_start/end` pueden ocurrir en plena meta; el objetivo se
  re-inyecta por nuestro contrato (el bloque objetivo viaja en el prompt y las
  reglas exigen auditar contra el estado del repo, no contra memoria de
  sesión).
- Si el contexto se satura sin auto-compact: comando `compact` (con
  `customInstructions` opcional) o `set_auto_compaction`.
- Riesgo asociado: post-compaction la meta puede "olvidar" detalles finos →
  las Success criteria binarias del goal file son el ancla; el agente puede
  releer su archivo (`goals/<meta>.md`) desde el worktree — indicarlo en el
  prompt.

## 9. Fallos de provider / retry

Eventos `auto_retry_start/end`, `retry_fallback_applied/succeeded`: errores
transitorios del provider se auto-recuperan. `abort_retry` corta un retry
largo. Presupuesto de la meta (token-budget) es nuestro límite de costo:
`budget-limited` en el goal file, no reintento infinito.

## 10. Concurrencia y abortos

- `bash` se despacha concurrente: respuestas llegan por `id` cuando terminan;
  `abort_bash` para cortar.
- `abort` durante streaming: interrupción inmediata o diferida según
  `set_interrupt_mode` (`immediate|wait`).
- Orden entre comandos concurrentes NO garantizado — nunca programar lógica
  que dependa del orden de respuestas.

## Tabla resumen para el coordinador

| Síntoma observado | Causa probable | Acción |
|---|---|---|
| `prompt` success y no pasa nada | ack≠done; local-only | Esperar `agent_end isTerminal` / `prompt_result` |
| Error tardío con id conocido | fallo async del agendado | Marcar spawn fallido, bitacorar, decidir relanzar |
| Proceso omp exit 0 de golpe | stdin cerrado | Re-spawn; arreglar el spawner antes |
| Respuesta gigante truncada/rala | v1 sin negociar | Negociar v2; paginar |
| `session_busy` al leer historial | streaming/compacting | Reintentar post `get_state` limpio |
| `Model not found` en set_model | catálogo cambió | `get_available_models` y elegir alternativa |
| Meta "termina" sin evidencia | auto-calificación | Gate propio del coordinador (§1.2) antes de `complete` |
