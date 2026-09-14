# Runbook — Deploy de Scrap-Many en el VPS dedicado

> **Alcance:** llevar el stack `scrap-many` de cero a levantado y verificado en
> el VPS aislado, y operarlo (backups, rollback, actualizaciones). Todo el
> deploy es Docker/compose (decisión del operador); nada se ejecuta a mano
> dentro de contenedores salvo los comandos declarados aquí.
>
> **Archivos del stack (viven en el monorepo elena, rama `scrap-many`):**
> - `infra/compose/scrap-many.yml` — stack: migración one-shot + API read-only + scheduler serial + edge Caddy
> - `infra/compose/scrap-many.env.example` — plantilla de env (sin secrets)
> - `infra/caddy/Caddyfile.scrap-many` — edge del stack (prod explícito + wildcard test)
> - `infra/caddy/Caddyfile.test` — matcher `scrap-many-api.test.theelena.me` en el edge dev (inerte salvo deploy test local)
> - `infra/docker/Dockerfile.scrap-many` — imagen única (API + scheduler)
> - `infra/docker/scrap-many/scheduler.ts` + `daily-invocations.json` — cron serial (FR-3)
>
> **Convención de este runbook:** los comandos `docker compose ...` asumen
> `--env-file infra/compose/scrap-many.env -f infra/compose/scrap-many.yml`
> ejecutados desde la raíz del monorepo en el VPS (`/opt/theelena`). Se abrevia
> como `compose`.

## 0. Precondiciones

| Requisito | Verificación |
|---|---|
| VPS con Docker + Compose | `ssh scrap-many 'docker --version && docker compose version'` |
| ufw con 22/80/443 | `ssh scrap-many 'ufw status'` |
| DNS prod apuntando al VPS | `dig +short scrap-many-api.theelena.me` (debe devolver la IP del VPS) |
| Alias SSH local `scrap-many` | `grep -A2 '^Host scrap-many' ~/.ssh/config` |
| CLI elena operativo (para pasos 1 y 2) | `bun run elena --help` desde la raíz del monorepo local |

Puertos 80/443 del VPS deben estar libres antes del primer `up`: el Caddy del
stack los toma (ver paso 4).

## 1. Registrar el target en elena-cli (máquina local)

Ejecutar desde la raíz del monorepo local. Es una escritura local (valida el
alias contra `~/.ssh/config`; no abre conexiones):

```bash
bun run elena target add scrap-many --type ssh --ssh-alias scrap-many --repository-root /opt/theelena
# Salida esperada: Target "scrap-many" registrado (ssh, repository: /opt/theelena).
bun run elena target list   # debe listar scrap-many
```

`/opt/theelena` es la ruta canónica del monorepo EN el VPS (paso 3). Para
des-registrar: `bun run elena target remove scrap-many`.

## 2. DNS del host de test (opcional) y de la web

- **API prod** `scrap-many-api.theelena.me`: ya creado (A → VPS, DNS-only).
- **API test** `scrap-many-api.test.theelena.me` (solo si se quiere el host
  test): crear el A hacia la misma IP del VPS:

```bash
bun run elena cloudflare dns set theelena.me scrap-many-api.test.theelena.me <IP_DEL_VPS> --type A --ttl 300
```

  Este host usa certificado wildcard `*.test.theelena.me` por DNS-01 y exige
  `CLOUDFLARE_API_TOKEN` en el env del stack (paso 5).
- **Web** `scrap-many.theelena.me` / `scrap-many.test.theelena.me`: las sirve
  Cloudflare Workers (sitio stuff, delegación propia). NUNCA apuntan a este
  VPS; aquí solo existen como orígenes CORS en `WEB_ORIGIN`.

## 3. Preparar el monorepo en el VPS

```bash
ssh scrap-many
sudo mkdir -p /opt/theelena && sudo chown "$USER" /opt/theelena
git clone <URL_DEL_MONOREPO> /opt/theelena
cd /opt/theelena && git checkout scrap-many   # rama con el stack hasta el merge a main
```

La imagen se construye en el VPS desde este checkout (`build.context` raíz del
repo); no requiere registry ni credenciales extra. Un clone fresco no trae
`node_modules` (el `.dockerignore` del repo lo excluye del contexto).

## 4. Transición del edge nativo (una sola vez)

El VPS tiene un Caddy nativo (systemd) con placeholder en 80/443. El Caddy del
stack lo reemplaza en la misma transición:

```bash
ssh scrap-many 'sudo systemctl disable --now caddy && sudo ss -tlnp | grep -E ":80 |:443 " || echo "puertos libres"'
```

Si algo más escucha en 80/443, resolverlo ANTES de continuar: el `up` del paso
6 fallaría al publicar los puertos.

## 5. Configurar el env

```bash
cd /opt/theelena
cp infra/compose/scrap-many.env.example infra/compose/scrap-many.env
chmod 600 infra/compose/scrap-many.env
```

Editar `infra/compose/scrap-many.env` y completar:

| Variable | Acción |
|---|---|
| `SCRAP_USER_AGENT` | Dejar el placeholder ajustando el contacto si corresponde (honesto, obligatorio). |
| `WEB_ORIGIN` | Dejar `https://scrap-many.theelena.me,https://scrap-many.test.theelena.me` (orígenes exactos del sitio Workers; sin wildcards). |
| `API_PORT` | Dejar `3010` (puerto interno de la red compose; no se publica al host). |
| `SCRAP_CHAT_API_KEY` | Vacía = chat deshabilitado (`/chat/*` responde 503, el resto del API funciona). |
| `CLOUDFLARE_API_TOKEN` | Token CF con DNS edit en `theelena.me`, SOLO si se usa el host test (wildcard DNS-01). Vacío = solo prod. |
| `SCRAP_SCHEDULER_AT` / `SCRAP_SCHEDULER_TZ` | Hora diaria de ingesta (default `04:30` `America/Lima`). |

Nunca commitear este archivo.

## 6. Levantar el stack

```bash
cd /opt/theelena
docker compose --env-file infra/compose/scrap-many.env -f infra/compose/scrap-many.yml up -d --build
```

Orden garantizado por compose:

1. `scrap-many-migrate` corre `bun run ingest -- db migrate` (idempotente) y
   sale 0. Si falla, nada más arranca (los otros servicios esperan
   `service_completed_successfully`).
2. `scrap-many-api` abre el reader contra `/data/scrap.sqlite` y hace
   healthcheck `GET /health` interno.
3. `scrap-many-scheduler` arranca el loop diario serial (log
   `scheduler-start` con `serial: true`).
4. `caddy` (espera API healthy) publica 80/443 y emite certificados:
   prod por HTTP-01; test por DNS-01 (si hay token).

Ver arranque:

```bash
docker compose --env-file infra/compose/scrap-many.env -f infra/compose/scrap-many.yml ps
docker compose --env-file infra/compose/scrap-many.env -f infra/compose/scrap-many.yml logs scrap-many-migrate caddy
```

## 7. Verificación post-arranque

```bash
# Salud (prod): {"data":{"status":"ok"}}
curl -fsS https://scrap-many-api.theelena.me/health
# Frescura por tienda (vacío recién desplegado: sin ingestas aún)
curl -fsS https://scrap-many-api.theelena.me/freshness
# Catálogo legible (puede estar vacío antes de la primera ingesta)
curl -fsS 'https://scrap-many-api.theelena.me/offers?limit=3'
```

CORS exacto (la web de Workers debe poder entrar; otros orígenes, 403):

```bash
curl -fsS -D- -o /dev/null -H 'Origin: https://scrap-many.theelena.me' https://scrap-many-api.theelena.me/health   # 200 + access-control-allow-origin exacto
curl -s  -o /dev/null -w '%{http_code}\n' -H 'Origin: https://ejemplo-malo.com' https://scrap-many-api.theelena.me/health   # 403
```

Host test (si se configuró DNS + token en paso 2/5):

```bash
curl -fsS https://scrap-many-api.test.theelena.me/health
```

Smoke del chat (requiere `SCRAP_CHAT_API_KEY`; sin key responde 503
`CHAT_NOT_CONFIGURED` y es el comportamiento esperado):

```bash
curl -fsS -X POST -H 'Origin: https://scrap-many.theelena.me' -H 'Content-Type: application/json' \
  -d '{"visitorId":"smoke-runbook"}' https://scrap-many-api.theelena.me/chat/sessions
```

## 8. Primera ingesta (manual, serial)

Una pasada completa (una invocación por tienda, estrictamente secuencial) y
sale; el loop diario sigue aparte:

```bash
compose run --rm -e SCRAP_SCHEDULER_ONCE=true scrap-many-scheduler
```

(`compose` = `docker compose --env-file infra/compose/scrap-many.env -f infra/compose/scrap-many.yml`.)

Eventos esperados en stdout (JSON por línea): `pass-start` → por tienda
`target-run-completed` / `target-run-deferred` / `target-run-failed` →
`pass-end`. Luego verificar:

```bash
curl -fsS 'https://scrap-many-api.theelena.me/updates?limit=5'   # corridas registradas
curl -fsS 'https://scrap-many-api.theelena.me/offers?limit=5'    # ofertas visibles
```

Invocación manual de UNA tienda (mismo contrato `target run`; stdin JSON):

```bash
echo '{"schemaVersion":1,"invocationId":"manual-1-ripley-pe","intent":"acquire","site":"ripley-pe","strategy":"search","target":{"kind":"search","query":"laptop"},"constraints":{"maxRequests":10}}' \
  | compose run --rm -T scrap-many-scheduler bun run ingest -- target run -
```

Si quedaran imágenes pendientes de una corrida (download interrumpido),
drenarlas explícitamente (herramienta one-shot del paquete ingest):

```bash
compose run --rm -e RUN_ID=<id> scrap-many-scheduler bun apps/scrap-many/ingest/drain-images.ts
```

## 9. Backups

SQLite + imágenes viven en los volúmenes nombrados `scrap-many-data` y
`scrap-many-storage`. Backup consistente (snapshot online de SQLite) sin
detener el stack:

```bash
ssh scrap-many '
  set -e
  STAMP=$(date +%F-%H%M)
  mkdir -p /opt/scrap-many-backups
  docker run --rm -v scrap-many-data:/data -v /opt/scrap-many-backups:/backup alpine \
    sh -c "apk add -q sqlite && sqlite3 /data/scrap.sqlite \".backup /backup/scrap-$STAMP.sqlite\""
  docker run --rm -v scrap-many-storage:/storage:ro -v /opt/scrap-many-backups:/backup alpine \
    tar -czf /backup/storage-$STAMP.tar.gz -C /storage .
  ls -lh /opt/scrap-many-backups | tail -4
'
```

Cron diario en el host (ejemplo, 03:15 Lima, antes de la ingesta de 04:30) —
`/etc/cron.d/scrap-many-backup` en el VPS:

```cron
CRON_TZ=America/Lima
15 3 * * * root /opt/theelena/scripts/backup-scrap-many.sh >> /var/log/scrap-many-backup.log 2>&1
```

(Crear `scripts/backup-scrap-many.sh` en el VPS con el cuerpo del ssh de arriba
sin el wrapper `ssh`; `chmod +x`.)

**Restore** (con el stack detenido para el volumen de datos):

```bash
compose stop scrap-many-api scrap-many-scheduler
docker run --rm -v scrap-many-data:/data -v /opt/scrap-many-backups:/backup alpine \
  sh -c "apk add -q sqlite && sqlite3 /data/scrap.sqlite '.restore /backup/scrap-<STAMP>.sqlite'"
compose start scrap-many-api scrap-many-scheduler
```

Retención sugerida: conservar 14 diarios + 8 semanales (`ls -1t | tail -n +15 | xargs rm -f` en el cron).

## 10. Rollback

1. **Aplicación** (release previa, sin tocar datos):

```bash
cd /opt/theelena
git fetch && git checkout <TAG_O_SHA_PREVIO>
compose up -d --build   # migraciones son aditivas e idempotentes; el API valida el estado del schema al arrancar
```

2. **Datos** (si la release previa exige un estado anterior del catálogo):
   restore del paso 9 con el backup previo al deploy conflictivo.

3. **Edge** (volver al Caddy nativo y dejar el VPS como estaba):

```bash
compose down
sudo systemctl enable --now caddy   # reactiva el placeholder nativo en 80/443
```

`compose down` NO borra volúmenes nombrados (datos e imágenes persisten).

## 11. Actualizaciones corrientes

```bash
cd /opt/theelena
git pull --ff-only
compose up -d --build
```

Las migraciones nuevas se aplican en el arranque (`scrap-many-migrate`,
idempotente); el scheduler retoma su loop y el API re-abre el reader tras el
recreate. Observar `compose logs -f scrap-many-migrate` durante el deploy.

## Apéndice A — Hostnames y responsabilidades

| Hostname | Quién lo sirve | Dónde se configura |
|---|---|---|
| `scrap-many-api.theelena.me` | Caddy del stack (sitio explícito, HTTP-01) | `infra/caddy/Caddyfile.scrap-many` |
| `scrap-many-api.test.theelena.me` | Caddy del stack (wildcard `*.test`, DNS-01) | `infra/caddy/Caddyfile.scrap-many`; matcher también en `infra/caddy/Caddyfile.test` (edge dev) |
| `scrap-many.theelena.me` | Cloudflare Workers (sitio stuff) | Delegación web; CORS en `WEB_ORIGIN` |
| `scrap-many.test.theelena.me` | Cloudflare Workers (sitio stuff) | Delegación web; CORS en `WEB_ORIGIN` |

Los cuatro hostnames son consistentes entre Caddy
(`infra/caddy/Caddyfile.scrap-many` + `Caddyfile.test`), env
(`infra/compose/scrap-many.env.example`) y este runbook.

## Apéndice B — Puertos, volúmenes y red

- Red compose `scrap-many` (bridge dedicada). El API NO publica puertos al
  host; solo `caddy` publica 80/443 (+443/udp).
- `scrap-many-data:/data` — SQLite del catálogo (`/data/scrap.sqlite`); API
  (reader) y scheduler (writer único) comparten el volumen.
- `scrap-many-storage:/storage` — imágenes servidas en `/images/:sha256`.
- `scrap-many-caddy-data` / `scrap-many-caddy-config` — estado de certificados
  del edge del stack.

## Apéndice C — Scheduler serial (FR-3)

- Una invocación `target run` **por tienda por día** (`daily-invocations.json`
  define tienda/estrategia/target/constraints; ajustable y reconstruible con
  `compose up -d --build scrap-many-scheduler`).
- **Estrictamente serial**: la siguiente tienda espera a la anterior (+gap
  `SCRAP_SCHEDULER_GAP_MS`). Nunca hay dos writers contra el SQLite.
- Códigos protectivos — se **registran y se continúa** con la siguiente tienda
  (evento `target-run-deferred`): `WRITER_LOCKED`, `CHALLENGE_DETECTED`,
  `CIRCUIT_OPEN`, `BUDGET_EXHAUSTED`. El lease jamás se fuerza.
- Horario: `SCRAP_SCHEDULER_AT` (wall-clock en `SCRAP_SCHEDULER_TZ`); el
  proceso duerme entre pases (no hay crond en el contenedor).
- `SCRAP_SCHEDULER_ONCE=true` = una pasada y exit (ingesta manual / smoke).
