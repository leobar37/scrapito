# Scrap-Many Spec

## Purpose

Scrap-Many is the Elena Tech product for **searching offers across Peruvian
e-commerce stores** (initially Ripley PE, Falabella PE, Promart PE, Oechsle PE).
It scrapes product prices daily, stores them in a catalog, serves them through a
read-only HTTP API, and answers user questions through an AI chat. The product
vision: **"buscar todas las tiendas de Perú muy fácil"** — one search box, every
store, verified prices.

Source repository: `/home/leobar37/code/scrap-many` (name: `scrapito`). This
spec governs its integration into theelena as a new product.

## Boundary

Scrap-Many owns scraper implementations, the catalog storage, the read-only
offers API, the offers web UI, and the offers chat experience. **Scrap-Many
runs standalone on its own server** (amendment 2026-09-13): no runtime
dependency on `tari/**` or the elena cluster — the chat backend lives inside
`apps/scrap-many/api` (in-process, no Redis/BullMQ; `tari/chat` is a design
reference only). Stuff hosting conventions (`apps/stuff/*`,
`stuff.config.json`) are consumed for the web site.

Non-negotiable rules inherited from the source repo:

1. **Single writer.** Only the ingest CLI writes the catalog, guarded by a
   SQLite writer lease (`WRITER_LOCKED` on concurrency). Never run two ingest
   operations concurrently; never open the SQLite file from other processes.
2. **Read-only API.** The HTTP API exposes GET routes only and opens the
   catalog through a physically read-only connection. Consumers (web, chat,
   reports) read over HTTP; they never import catalog write code.
3. **Integer cents in PEN.** `150000` = S/ 1,500.00. Never floats.
4. **Honest user agent.** Live scraping requires an operator-supplied
   `SCRAP_USER_AGENT` identifying a real bot. No browser impersonation.
5. **No scheduling inside the engine.** Scrap-Many engine never schedules its
   own runs; an external scheduler (cron on the VPS) invokes one-shot
   `target run` invocations serially.

## Product & Domain Mapping

| Surface | Value |
| --- | --- |
| Product name | Scrap-Many |
| API (test) | `https://scrap-many-api.test.theelena.me` |
| API (prod) | `https://scrap-many-api.theelena.me` |
| Web (test) | `https://scrap-many.test.theelena.me` |
| Web (prod) | `https://scrap-many.theelena.me` |
| Runtime host | Dedicated VPS (isolated deployment target), separate from existing product targets |
| Web hosting | Stuff site on Cloudflare Workers (same pattern as `apps/stuff/elite-coffee`) |

The web site consumes the API over public HTTPS with the strict exact-origin
CORS allow-list (`WEB_ORIGIN` must list the scrap-many site origins; GET/HEAD
only). `SCRAP_PUBLIC_READS=true` is required on the API host because it binds
outside loopback.

## Repository Layout (target state)

The four source workspace packages move under one product directory, keeping
their internal `@scrapito/*` package names for the first migration (renaming
scopes is a later, mechanical pass):

```text
apps/scrap-many/
  contracts/   # Zod schemas/types (was packages/contracts, @scrapito/contracts)
  catalog/     # SQLite owner: /read (readonly) + /write (migrations, lease) (was packages/catalog)
  ingest/      # scrap-ingest CLI: policy chokepoint, scrapers, runner (was apps/ingest)
  api/         # read-only Elysia HTTP API (Hono → Elysia rewritten in M1)
apps/stuff/scrap-many/   # public web: offers UI + chat widget (new, stuff convention)
```

The source TanStack Start web app is **not** migrated; the web is rebuilt as a
stuff site. The source `apps/agent` (OMP wrapper) stays in the source repo for
now; it is optional for the product.

Workspace glob `apps/*/*` already covers every new package.

## How Data Is Stored

One SQLite file (default `data/scrap.sqlite`, WAL mode) owned by
`@scrapito/catalog`:

- `catalog/write` runs numbered migrations, acquires the `catalog-ingest`
  writer lease (60s TTL, ~10s heartbeat), and owns all mutating stores.
- `catalog/read` opens a readonly connection; only the API uses it.
- Key tables/views: `products`, variants, `price_observations` (full price
  history), image sources/targets, `runs`, `coverages` (frozen sighting
  evidence), and the `current_offers` view (SQL mirror of best-price logic:
  `effectiveCents` = lower of public vs card; `verified_discount` requires a
  real higher `regularCents`).
- One file = trivial backup/restore on the VPS (SQLite backup API or file
  snapshot while no writer holds the lease).

## API Surface (read-only, GET only)

`GET /offers` search params (validated by `@scrapito/contracts`):
`q`, `store` (repeatable), `categoryId`, `brand`, `quality`
(`verified_discount` | `promotional_price`), `priceAccess` (`public` | `card`),
`inStock`, `minEffectiveCents`/`maxEffectiveCents`, `minDiscountBps`
(`2000` = 20%), `sort` (`relevance` | `discount_desc` | `price_asc` |
`price_desc` | `updated_desc`), `cursor` (opaque), `limit` (1–100).
Response: `{ data, nextCursor, facets }`. Cursor is opaque — pass back verbatim.

Other routes: `GET /products/:id` (with variants), `GET /offers/:id/history`
(price history + historical lows), `GET /updates` (ingest run log),
`GET /freshness` (per-store data age), `GET /coverages/:id/offers`
(evidence-bound handoff), `GET /images/:sha`, `GET /health`.

Current scraper strategies (all HTTP, **no browser needed**): Promart and
Oechsle use the public VTEX catalog search API; Ripley and Falabella parse SSR
HTML `__NEXT_DATA__`. A local Chromium (`agent-browser`) exists in the source
repo only for discovery/repair tooling and fields genuinely absent from SSR —
it is not required for daily acquisition.

## Requirements

### FR-1 — Offers web (scrap-many site)

- Landing: large search input (hero) + slogan **"Busca cualquier cosa, sin
  barreras."**, store chips with live freshness dots (`GET /freshness`),
  "Ofertas de hoy" (sort `updated_desc` + `quality=verified_discount`), and
  category shortcuts as prebuilt queries.
- **Design direction (operator, 2026-09-13)**: minimalist — one careful,
  coherent color palette; clean typography; generous whitespace; gradients
  only when they add meaning, never as default decoration.
- No authentication: anonymous visitors only; nothing may assume a logged-in
  user.
- Offer cards show: image, name, store, effective price (and card price when
  lower), discount, "hace Xh" freshness, deep link to the store product page.
- Product page: price history chart, historical-low badges.

### FR-2 — Chat sobre ofertas (self-contained, dentro del API)

Chat endpoints live inside `apps/scrap-many/api` (session + turn), powered
UNDERNEATH by the **Tari agent runtime** (`@tarileo/ai` as a bundled in-process
library — sessions, tools, gateway; NOT `@tarileo/chat`, no Redis/BullMQ,
server stays standalone). Anonymous visitors get a **per-user usage budget**
(configurable turn/token limits per visitor; when exhausted the chat answers
politely). The agent registers the full search toolset reading the catalog
directly (`search_offers`, `get_product`, `offer_history`, `stores_freshness`).
The chat must answer:

| User asks | Chat does |
| --- | --- |
| "¿Cuánto cuesta X?" | `GET /offers?q=X&sort=relevance` → top offers + links |
| "¿Dónde está más barato X?" | same query sorted `price_asc`, compares stores |
| "¿Bajó de precio X?" | `GET /offers/:id/history` → trend + historical low |
| "menos de S/1500", "solo descuentos verificados" | `maxEffectiveCents`, `quality` filters |
| "¿qué hay nuevo hoy?" | `sort=updated_desc` + freshness context |

Chat answers must cite store, price, and observation age, and link the store
page. The chat is read-only: it cannot trigger scraping, writes, or mutations
(catalog SQLite is physically read-only for the API; chat session/budget state
lives in its own API-owned store, never in `scrap.sqlite`).
Out of scope for F1: purchases, carts, per-user alerts.

### FR-3 — Daily ingestion (cron on the VPS)

- Cron (serial, never parallel — single writer) runs one
  `bun run ingest -- target run` invocation per store per day with an honest
  `SCRAP_USER_AGENT`, bounded budgets, and JSON results logged for `/updates`.
- On `WRITER_LOCKED`, `CHALLENGE_DETECTED`, `CIRCUIT_OPEN`,
  `BUDGET_EXHAUSTED`: log and continue next run; never bypass the lease.
- Optional weekly retention invocation (explicit, bounded, operator-approved).


### FR-4 — Phase 2: WhatsApp digest (deferred)

Daily/triggered offers messages through the existing WhatsApp stack
(`tari/whatsapp`, Elena backend Evolution API patterns). Requires FR-1..FR-3
stable. Design deferred; the only F1 obligation is keeping the API
self-contained enough for a future worker to read offers without engine access.

### FR-5 — Vision: "todas las tiendas del Perú" (deferred)

Agent-assisted scraper generation: analyze a new store (VTEX? Shopify? Next.js
SSR?), generate an adapter against the existing templates, validate offline via
fixtures + `selfCheck()`, human approval, registry promotion with canary. The
source repo's hash-bound repair/canary lane is the template for this. Deferred
until FR-1..FR-3 are stable.

### FR-6 — Cross-store product matching (price comparison)

Determine when the same product exists in multiple stores so the UI can show
one compared price line ("S/899 Promart · S/949 Ripley · S/979 Falabella") and
the chat can answer "¿dónde está más barato?" across stores. Today identity is
per-store only (`identityHash(storeId, externalId)`); matching is a new,
additive layer.

Layered strategy — deterministic first, AI as arbiter only:

1. **Exact keys (law when present):** EAN/GTIN equality, and brand + manufacturer
   model code (MPN). VTEX stores (promart, oechsle) expose EAN via the public
   catalog API; Falabella/Ripley `__NEXT_DATA__` sometimes includes it — verify
   against checked-in fixtures before relying on it.
2. **Deterministic normalization:** strip marketing noise, extract brand, model
   code, capacity/size tokens; generate candidates via FTS5/trigram over
   normalized titles within the same brand and category; score pairs (exact
   model + brand = high confidence).
3. **AI, offline and bounded:**
   - Embeddings as a wide-recall candidate generator within brand/category.
   - An LLM verifier over ambiguous pairs only, batched after ingestion, strict
     JSON schema (`{same_product: yes|no|unsure, confidence, reason}`), small
     model, cached by content hash. `unsure` goes to a human review queue.

Rules:

- Matching runs **offline after ingestion** (part of the daily job, serial) and
  writes durable groups; it never runs per user query. UI and chat only read
  groups.
- Price is **not** a matching signal (cross-store differences are the product's
  point); use it only post-match to flag gross data errors.
- Storage: additive migration — `product_groups` + members (same numbered
  migration style); unmatched products simply have no group.
- Chat fallback: with no group, the agent may fuzzy-match in its answer and
  must label it "probablemente el mismo producto"; it never mutates groups.
- Phasing: MVP = layers 1–2 (VTEX EANs make it useful immediately) →
  embeddings → LLM verifier. Ship after FR-1..FR-3 are stable.

### FR-7 — Live on-demand store search (deferred until on the server)

Operator proposal (2026-09-13): when the product is on its server, a search
may go beyond the catalog — the user asks "los mejores zapatos, ¿dónde los
encuentro?" and the system can either answer from the DB or trigger a bounded
live search against the stores (search-intent ingest run), then answer with
fresh results. Constraints when designed: single-writer lease respected
(queue behind the scheduler or a short-lived lease), honest UA, bounded
budgets, catalog updated as a side effect, and honest "no está en el catálogo
aún" answers until then. Design deferred to post-M4.

## Deployment (isolated VPS target)

- New deployment target in elena-cli; compose stack `scrap-many` on a dedicated
  VPS, following `specs/build-deployment-standards.md` (compose contains the
  target service).
- Services: `scrap-many-api` (Bun, serves the read-only API, binds private
  interface, public reads enabled), cron/scheduler sidecar (serial ingestion),
  persistent volume for `data/scrap.sqlite` + `storage/images`.
- Edge: Caddy host matchers `scrap-many-api.(test.)theelena.me` routing to the
  stack network (same pattern as `avileo.test.theelena.me`); web served from
  Cloudflare Workers as a stuff site with `VITE_PUBLIC_API_BASE_URL` pointing
  at the public API origin.
- Secrets/env (never committed): `SCRAP_USER_AGENT`, `SCRAP_DB_PATH`,
  `SCRAP_PUBLIC_READS=true`, `WEB_ORIGIN` allow-list, chat provider config
  (`SCRAP_CHAT_*`: provider/model/key) — self-contained, no queue/redis.

## Constraints

- Bun only (no Node/npm). Dependencies converge to elena's versions (gate
  `G-dep-policy`, resolved 2026-09-13): zod 3.24.1 → **4.4.3** (census: 8×
  one-arg `z.record` must become two-arg; 5× deprecated `.url()`; no
  `.default`+transform usages), TypeScript 5.7.2 → **5.9.3**, bun-types
  **1.4**, plus the repo's prettier/eslint/turbo toolchain. The API is
  rewritten from Hono to **Elysia 1.4.29** (`@elysiajs/cors`) inside M1 with
  the security suite (read-only bind, exact-origin CORS, 404, module graph)
  re-validated. Tests stay on **`bun test`** (no vitest).
  `agent-browser` and `robots-parser` remain — no elena equivalent, they are
  product-domain deps.
- New packages must satisfy repo CI: prettier, eslint, turbo pipeline entries,
  typecheck.
- `tests/integration/security.test.ts` module-graph rules from the source repo
  must keep holding after the move: api never imports ingest or catalog/write;
  scrapers never import discovery.
- Migrations run explicitly (`bun run db:migrate` inside the ingest/api
  package); `DB_NOT_READY` is a stop condition, never auto-migrate prod data.

## Meta Orchestration (OMP goal sessions)

Work happens in theelena in an isolated space created **from `main`**: a
Herdr workspace brought up by elena's CLI (`bun run elena workspace up
scrap-many` — neutral workspace, branch `scrap-many`; verified absent today).
Each delegation executes as an **independent OMP session** (RPC mode)
spawned and coordinated by the orchestrator session — see
[`goals.md`](./goals.md) for the full registry (task name, model, technique,
gate, dependencies) and the RPC playbook:

1. `omp --mode rpc --cwd <worktree>` + `set_model` + `set_session_name` +
   `set_todos` (pre-seeded phases from the delegation).
2. The opening prompt carries the goal contract (objective verbatim, budget,
   audit-before-done rules) plus the delegation path. RPC rejects `@file` CLI
   args, and native goal mode is not exposed over RPC (verified against the
   local install, pi-coding-agent 17.4.2), so the contract is embedded in the
   prompt.
3. Coordinate via `get_state` / `steer`; a turn ends only on `agent_end` with
   `isTerminal !== false`. The orchestrator re-runs each acceptance gate before
   a goal closes; goal reports land in `docs/scrap-many-product/reports/`.
4. Live progress and per-goal state live in [`PROGRESS.md`](./PROGRESS.md)
   (orchestrator log + completion checklist) and one persisted file per goal
   under `goals/` (canonical objective block + run log + evidence). RPC
   failure modes and mitigations: [`rpc-failure-modes.md`](./rpc-failure-modes.md).

Delegation files live in this repo under
`docs/scrap-many-product/delegations/` (format per `subagent-delegation`):

| File | Unit | Depends on |
| --- | --- | --- |
| `delegations/scrap-many-foundation-migration.md` | Move + wire the 4 packages, tests green | — |
| `delegations/scrap-many-web-chat.md` | Stuff site (offers UI) + self-contained chat in the API | foundation |
| `delegations/scrap-many-vps-deploy.md` | VPS target, compose, Caddy domains, cron | foundation |
| `delegations/scrap-many-product-matching.md` | Cross-store matching: groups migration + daily match job (FR-6) | foundation integrated on the VPS (cron running) |

Wave 1 = foundation alone. Wave 2 = web/chat and deploy **in parallel** (non-
overlapping ownership: stuff app + edge/infra). One integration owner (the
orchestrator session) merges the space back to `main` after validating the full
flow: API up → web shows offers → chat answers with real prices → cron fires.
Wave 3 = cross-store matching (FR-6), after the integrated flow is stable; its
matching job joins the daily scheduler serially after ingestion.

## Open Questions

- Exact production domain root for this product (`theelena.me` confirmed by
  existing Caddy/avileo configs; `theelena.tech` marketing domain separate).
- ~~Chat worker placement~~ **RESUELTO (2026-09-13)**: el chat vive dentro del
  API en el VPS propio (in-process, sin queue/redis) — producto independiente.
- Store logos/assets for the web chips.
- Optional temporal filter (`since`) on `GET /offers` for strict "solo hoy"
  views (currently only `sort=updated_desc` exists).
- EAN/GTIN availability per store (inspect VTEX payloads and `__NEXT_DATA__`
  fixtures) — decides how much weight layer 1 of FR-6 carries at MVP.
- Embedding/LLM providers for FR-6 verifier (cost per daily batch) and who owns
  the `unsure` human review queue.
