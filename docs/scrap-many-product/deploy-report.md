# Scrap-Many — Reporte de Deployment (Handoff)

> **Para**: cualquier agente u operador que necesite entender cómo se
> deployó este producto, qué decisiones se tomaron, y cómo operarlo.
> **Fecha**: 2026-09-14 · **Rama**: `scrap-many` (worktree de theelena)

---

## 1. Qué está deployado y dónde

| Capa | Tecnología | Dónde | URL | Estado |
|---|---|---|---|---|
| **Web** | TanStack Start + Cloudflare Workers | Cloudflare (global) | `https://scrap-many.theelena.me` | ✅ 200, custom domain |
| **API** | Elysia 1.4.29 (Bun) | Docker en VPS Vultr | `https://scrap-many-api.theelena.me` | ✅ 200, TLS LE |
| **Chat** | `@tarileo/ai` in-process (dentro del API) | Mismo contenedor del API | `POST /chat/sessions/:id/turns` | ✅ agente Tari con 4 tools |
| **Scheduler** | Bun script serial | Contenedor Docker | 04:30 Lima diariamente | ✅ 2/4 tiendas OK |
| **Edge/TLS** | Caddy 2.11 (contenedor) | VPS | 80/443 → reverse_proxy API | ✅ LE HTTP-01 |

## 2. Infraestructura física

### VPS (Vultr)
```
Hostname:     scrap-many
IP:           45.77.199.28
Región:       Miami, US (AMER)
Plan:         Cloud Compute vc2-1c-2gb ($10/mes)
Backups:      Enabled (+$2/mes) → total $12/mes
OS:           Ubuntu 24.04 LTS x64
Docker:       29.8.0 + Compose v5.5.1
Firewall:     ufw — 22, 80, 443
SSH:          root via clave ed25519 (alias `scrap-many` en ~/.ssh/config)
Repo:         /opt/theelena (rama scrap-many)
```

### Cloudflare
```
Zone:         theelena.me
DNS:          A scrap-many-api → 45.77.199.28 (DNS-only, TTL 300)
Workers:      scrap-many (custom domain scrap-many.theelena.me)
              version bba80208-cf2d-4cdf-af56-4c9ca298539c
```

### Doppler (secrets)
```
elena-tech/prd:    CLOUDFLARE_API_TOKEN (DNS:Edit, solo theelena.me)
                   CLOUDFLARE_ACCOUNT_ID
scrap-many/prd:    CLOUDFLARE_DEPLOY_TOKEN (Workers deploy)
                   NOTE (placeholder, web-only no necesita secrets)
elena backend .env: AI_GATEWAY_API_KEY (LLM del chat, se inyecta al VPS .env)
```

## 3. Repositorio

```
Repo fuente:    /home/leobar37/code/scrap-many (docs, spec, delegaciones)
Repo producto:  /home/leobar37/code/theelena (rama scrap-many)
Worktree:       /home/leobar37/.herdr/worktrees/theelena/scrap-many
Rama:           scrap-many (12+ commits, NO mergeada a main aún)
Commits clave:
  4256493ec  M1: migración 4 packages + deps elena + Elysia
  99da2b109  M2: stuff site + chat in-API sobre @tarileo/ai
  fbecec7e5  custom domain scrap-many.theelena.me (Workers)
  06ab6874c  M3: compose stack + edge + scheduler + env + runbook
  (7 fixes)  hotfixes de imagen Docker (testing, closure, caddy)
```

## 4. Contenedores Docker (stack en VPS)

```bash
# Desde /opt/theelena:
docker compose --env-file .env -f infra/compose/scrap-many.yml ps

# Servicios:
scrap-many-migrate    one-shot (corre migraciones y exit 0)
scrap-many-api        Bun/Elysia, puerto interno 3010, healthcheck
scrap-many-scheduler  scheduler serial (04:30 Lima, 1 tienda por vez)
scrap-many-edge       Caddy 2.11 (80/443 → reverse_proxy api:3010)

# Volúmenes:
scrap-many-data       → /data/scrap.sqlite (catálogo)
scrap-many-storage    → /storage (imágenes)
scrap-many-caddy-data → /data (certs LE)
scrap-many-caddy-config
```

### Dockerfile (infra/docker/Dockerfile.scrap-many)

- Base: `oven/bun:1.3.14`
- Copia closure completo del workspace: apps/scrap-many/* + tari/{ai,config,events,files,platform,utils,testing,credits/database,rbac}
- `bun install --filter` con: @scrapito/api, @scrapito/ingest, @tarileo/testing
- Playwright Chromium instalado (`browser:install`) para agent-browser
- Scheduler + daily-invocations.json copiados a /app/

### Compose (infra/compose/scrap-many.yml)

- `scrap-many-migrate`: one-shot, depende de nada
- `scrap-many-api`: depende de migrate (service_completed_successfully), healthcheck HTTP
- `scrap-many-scheduler`: depende de api (service_healthy), serial
- `scrap-many-edge`: depende de api (service_healthy), puertos 80/443, monta Caddyfile.scrap-many

### Caddy edge (infra/caddy/Caddyfile.scrap-many)

```caddy
scrap-many-api.theelena.me {
    reverse_proxy scrap-many-api:{$API_PORT}
}
```

## 5. DNS y TLS

| Registro | Tipo | Valor | Proxy | Uso |
|---|---|---|---|---|
| `scrap-many-api.theelena.me` | A | 45.77.199.28 | DNS-only | API desde VPS |
| `scrap-many.theelena.me` | (auto) | Workers custom domain | CF | Web desde Workers |

- TLS del API: Let's Encrypt HTTP-01 (Caddy auto)
- TLS de la web: Cloudflare (Workers custom domain)
- CORS: `WEB_ORIGIN=https://scrap-many.theelena.me` (exact-origin, sin wildcards)

## 6. Proceso de deployment (paso a paso)

### Web (Cloudflare Workers)

```bash
# Desde el worktree, apps/stuff/scrap-many:
VITE_PUBLIC_API_BASE_URL=https://scrap-many-api.theelena.me bun run build

CLOUDFLARE_API_TOKEN=$(doppler secrets get CLOUDFLARE_DEPLOY_TOKEN \
  -p scrap-many -c prd --plain) \
CLOUDFLARE_ACCOUNT_ID=<account-id> \
bun run deploy
# → vite build && wrangler deploy
```

### API + Scheduler (VPS)

```bash
# 1. Transferir repo al VPS (primera vez):
git bundle create /tmp/sm.bundle scrap-many
scp /tmp/sm.bundle root@45.77.199.28:/tmp/
ssh root@45.77.199.28 'git clone /tmp/sm.bundle /opt/theelena -b scrap-many'

# 2. Crear .env real (nunca commitear):
ssh root@45.77.199.28
cd /opt/theelena
cp infra/compose/scrap-many.env.example .env
# Editar: SCRAP_CHAT_API_KEY=<gateway-key>, resto deja defaults
chmod 600 .env

# 3. Desactivar caddy nativo (si existe de bootstrap):
systemctl disable --now caddy

# 4. Levantar stack:
docker compose --env-file .env -f infra/compose/scrap-many.yml up -d --build

# 5. Verificar:
curl https://scrap-many-api.theelena.me/health   # {"data":{"status":"ok"}}
curl https://scrap-many-api.theelena.me/freshness

# 6. Primera ingesta:
docker exec -e SCRAP_SCHEDULER_ONCE=true scrap-many-scheduler bun /app/scheduler.ts
```

### Actualizar (código nuevo)

```bash
# Desde el worktree:
git format-patch main..scrap-many --stdout > /tmp/updates.patch
scp /tmp/updates.patch root@45.77.199.28:/tmp/
ssh root@45.77.199.28 'cd /opt/theelena && git apply /tmp/updates.patch && \
  docker compose --env-file .env -f infra/compose/scrap-many.yml up -d --build'
```

## 7. Scheduler (ingesta diaria)

```json
// infra/docker/scrap-many/daily-invocations.json
[
  { "site": "ripley-pe",     "strategy": "search", "target": { "kind": "search", "query": "laptop" } },
  { "site": "falabella-pe",  "strategy": "search", "target": { "kind": "search", "query": "celular" } },
  { "site": "promart-pe",    "strategy": "search", "target": { "kind": "search", "query": "refrigerador" } },
  { "site": "oechsle-pe",    "strategy": "search", "target": { "kind": "search", "query": "televisor" } }
]
```

- Corre a las **04:30 America/Lima**, estrictamente serial (FR-3)
- `WRITER_LOCKED`/`CHALLENGE_DETECTED`/`CIRCUIT_OPEN`/`BUDGET_EXHAUSTED` → log y continuar
- Manual: `docker exec -e SCRAP_SCHEDULER_ONCE=true scrap-many-scheduler bun /app/scheduler.ts`

### Estado actual de tiendas

| Tienda | Tipo | Estado | Nota |
|---|---|---|---|
| promart-pe | VTEX API | ✅ 44 productos | Funciona desde cualquier IP |
| oechsle-pe | VTEX API | ✅ 87 productos | Funciona desde cualquier IP |
| ripley-pe | SSR HTML | ⚠️ CAPTCHA | IP datacenter (Miami) detectada |
| falabella-pe | SSR HTML | ⚠️ CAPTCHA | IP datacenter (Miami) detectada |

**Soluciones propuestas para ripley/falabella**: agent-browser headless,
proxy residencial peruano, o estrategia category en vez de search.

## 8. Chat (detalles técnicos)

```
Motor:        @tarileo/ai (createTari + AgentBuilder + tool factory)
Modelo:       deepseek/deepseek-v4-flash via vercel-ai-gateway
Auth:         Sin login; visitorId anónimo (8-64 chars)
Budget:       SCRAP_CHAT_BUDGET_TURNOS_DIA=30 por visitante/día (Lima)
Rate limit:   Por sesión + por proceso
Idempotencia: Header Idempotency-Key (replay sin duplicar)
Ownership:    403 si visitorId no coincide con el de la sesión
CORS:         POST /chat/* solo desde WEB_ORIGIN
Estado:       Memoria in-process (NO scrap.sqlite)
```

### Tools del agente
| Tool | Hace | Datos |
|---|---|---|
| `search_offers` | Busca ofertas con filtros (q, store, sort, precio, quality) | queries.ts |
| `get_product` | Detalle + variantes de un producto | queries.ts |
| `offer_history` | Historial de precio de un producto | queries.ts |
| `stores_freshness` | Frescura por tienda | queries.ts |

## 9. Bugs corregidos durante el deploy (lecciones)

| # | Bug | Fix | Archivo |
|---|---|---|---|
| 1 | `bun install --filter` no instala @tarileo/testing | Agregar al filter | Dockerfile L33 |
| 2 | tari/ai no declara @tarileo/testing (packaging bug) | 1 línea en package.json | tari/ai/package.json |
| 3 | Fuentes tari/testing no copiadas al Dockerfile | `COPY tari/testing/` | Dockerfile L48 |
| 4 | Closure incompleto (database en credits/, rbac) | `COPY` ambos | Dockerfile L49-50 |
| 5 | Caddy `reverse_proxy host {port}` = 2 upstreams | `host:{port}` con colon | Caddyfile.scrap-many L21 |
| 6 | `bun run ingest` via `--filter` no forwardea stdin | Invocar CLI directo | scheduler.ts L158 |
| 7 | VPS ufw solo tenía puerto 22 | `ufw allow 80,443` | VPS |

## 10. Operación

### Logs
```bash
ssh scrap-many 'docker logs -f scrap-many-api --tail 50'
ssh scrap-many 'docker logs -f scrap-many-scheduler --tail 20'
ssh scrap-many 'docker logs -f scrap-many-edge --tail 10'
```

### Backup
```bash
ssh scrap-many 'docker exec scrap-many-api bun -e "
  const db = require(\"bun:sqlite\");
  const d = new db.Database(\"/data/scrap.sqlite\", {readonly:true});
  d.exec(\"VACUUM INTO /data/backup-$(date +%Y%m%d).sqlite\");
"'
scp scrap-many:/opt/theelena/data/backup-*.sqlite ~/backups/
```

### Rollback
```bash
ssh scrap-many 'cd /opt/theelena && \
  docker compose --env-file .env -f infra/compose/scrap-many.yml down && \
  git checkout <commit-anterior> && \
  docker compose --env-file .env -f infra/compose/scrap-many.yml up -d --build'
```

### Verificar salud del producto
```bash
# API viva:
curl -fsS https://scrap-many-api.theelena.me/health

# Catálogo con datos:
curl -fsS 'https://scrap-many-api.theelena.me/offers?limit=1' | jq '.data | length'

# Frescura por tienda:
curl -fsS https://scrap-many-api.theelena.me/freshness | jq '.data[] | {storeId, lastSuccessfulAt}'

# Web accesible:
curl -fsS -o /dev/null -w '%{http_code}' https://scrap-many.theelena.me/

# Chat responde:
SID=$(curl -s -X POST https://scrap-many-api.theelena.me/chat/sessions \
  -H 'content-type: application/json' \
  -d '{"visitorId":"health-check"}' | jq -r .data.id)
curl -s -X POST https://scrap-many-api.theelena.me/chat/sessions/$SID/turns \
  -H 'content-type: application/json' \
  -H 'idempotency-key: hc-1' \
  -d '{"text":"que puedes hacer","visitorId":"health-check"}' | jq -r .data.reply | head -c 200
```

## 11. Pendientes conocidos

| Ítem | Estado | Prioridad |
|---|---|---|
| Ripley/Falabella CAPTCHA | Pendiente decisión (browser/proxy/category) | Alta (2/4 tiendas) |
| Merge a main | Diferido por operador | Cuando operador diga |
| M5 Matching (FR-6) | Delegación lista, esperando merge | Post-decisión |
| UI fixes | Gate G-ui-review abierto | Cuando operador revise |
| Rotar root password VPS | Pendiente del operador | Baja (key-based ya) |
| PR climier upstream | Abierto (#1) | Baja |
