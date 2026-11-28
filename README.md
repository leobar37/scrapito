# scrapito

**On-demand Peru storefront search from your terminal.** One command queries
Ripley, Falabella, Promart and Oechsle, normalizes the results, and prints a
table (or JSON) of live prices in **PEN** — no database, no server, no browser.

```bash
bun run scrapito -- search "laptop gamer" --limit 5
```

```
store    name                                                regular     offer       stock  url
-------  --------------------------------------------------  ----------  ----------  -----  ---
Oechsle  Laptop Gamer Lenovo LOQ AMD Ryzen 7 250 16GB RAM 5  S/ 6199.00  S/ 4499.00  yes    https://www.oechsle.pe/...
Oechsle  Laptop ASUS Vivobook Go 15 Intel N150 8GB RAM 128G  S/ 1899.00  S/ 1299.00  yes    https://www.oechsle.pe/...
Promart  Laptop Lenovo V15 G5 IRL Intel Core i3 1315U 8GB R  S/ 1919.00  S/ 1799.00  yes    https://www.promart.pe/...
```

Under the hood it is a Bun workspace monorepo with two halves:

- **`packages/cli`** — the `scrapito` CLI described in this README: stateless,
  read-only, one process per lookup.
- **The catalog stack** — `apps/ingest` (`scrap-ingest`, the only writer),
  `packages/catalog` (shared SQLite), `apps/api` (read-only HTTP), `apps/web`
  (TanStack Start UI). That half is a *history* of offers; the CLI is a
  *right-now* lookup that never needs any of it.

> The golden rule of the catalog half: **exactly one writer at a time**, and
> **everything else only reads**. The `scrapito` CLI touches neither.

---

## Requirements

- [Bun](https://bun.sh) ≥ 1.1 — runtime, package manager, and test runner.
  Node is not used.
- Outbound HTTPS to the four storefronts.

No `.env`, no database, no API server, no `SCRAP_USER_AGENT`. The CLI sends its
own honest, self-identifying user agent.

---

## Install

```bash
git clone https://github.com/leobar37/scrapito.git
cd scrapito
bun install
```

Run it from the repo root:

```bash
bun run scrapito -- --help
```

Or expose a global `scrapito` binary:

```bash
cd packages/cli && bun link
scrapito stores
```

Also available inside the workspace:

```bash
bun run --filter @scrapito/cli scrapito search "tv 55"
```

---

## Commands

| Command | Purpose |
|---|---|
| `scrapito search <query>` | Search every store (or `--stores`) and print a table. |
| `scrapito compare <query>` | Group results per store and point out the cheapest. |
| `scrapito images <query> --out <dir>` | Download the first image of each matching product. |
| `scrapito export kuati <query> --out <file>` | Emit a Kuati catalog-import batch (with resale markup). |
| `scrapito stores` | List the four stores, their host, and their block risk. |

Stores run **sequentially**, one polite request at a time per host (see
[Politeness](#politeness-and-anti-blocking)).

### `search`

```bash
bun run scrapito -- search "laptop"                           # all stores, 10 each
bun run scrapito -- search "laptop" --stores oechsle-pe,promart-pe --limit 5
bun run scrapito -- search "laptop" --min-price 1500 --max-price 3500 --in-stock
bun run scrapito -- search "laptop" --json > laptops.json
```

| Option | Default | Meaning |
|---|---|---|
| `--stores <list>` | all four | Comma-separated store ids. Unknown ids abort with a listing of valid ones. |
| `--limit <n>` | `10` | Max results **per store**. |
| `--min-price <soles>` | — | Drop results cheaper than this (uses the offer price when present). |
| `--max-price <soles>` | — | Drop results pricier than this. |
| `--in-stock` | off | Keep only rows the store reports as in stock. |
| `--json` | off | Print the raw row array instead of a table. |

`--json` emits a flat array of `ProductRow` objects — prices are **decimal
soles** here, not cents:

```json
[
  {
    "store": "oechsle-pe",
    "name": "Laptop ASUS Vivobook Go 15 Intel N150 8GB RAM 128GB SSD",
    "brand": "ASUS",
    "regularPrice": 1899,
    "offerPrice": 1299,
    "inStock": true,
    "imageUrl": "https://...",
    "productUrl": "https://www.oechsle.pe/.../p"
  }
]
```

### `compare`

```bash
bun run scrapito -- compare "iphone 15" --limit 8
```

Prints each store's cheapest hits and ends with a `Más barato: …` line. It does
not download images and has no `--json`/price filters — use `search --json` for
machine-readable work.

### `images`

```bash
bun run scrapito -- images "laptop" --out ./out/laptops --limit 10
# → Descargadas 8/10 imágenes en ./out/laptops
```

One HTTP GET per product, first image only, no retries. Files are named
`NN-<store>-<slug>.<ext>` and the extension comes from the response
content-type. Per-product failures are logged to stderr and do not abort the run.

### `export kuati`

```bash
bun run scrapito -- export kuati "laptop" --out ./kuati-laptops.json --markup 1.4
```

Writes `{ "source": "scrapito", "products": [...] }` in the shape Kuati's
`AgentCatalogImportProductInput` accepts:

- `costPrice` = scraped offer (or regular) price, 2-decimal string in soles;
- `basePrice` = `costPrice × --markup` (default `1.4`), 2-decimal string;
- `images` = the first image as `{ "kind": "url", "url": … }`;
- `externalRef` = `{ "source": "scrapito", "canonicalUrl": … }`;
- `unit` is always `"unidad"`, `isActive` always `true`.

Rows without a positive price are skipped (they cannot be a resale cost basis).
Any `target` other than `kuati` exits non-zero. These are **new product drafts**
— Kuati never matches them against existing products.

---

## Stores

| id | Store | Search strategy | Block risk |
|---|---|---|---|
| `promart-pe` | Promart | Public VTEX Search API (JSON) | low |
| `oechsle-pe` | Oechsle | Public VTEX Search API (JSON) | low |
| `falabella-pe` | Falabella | Search results page (SSR HTML) | may need a browser/unblocker |
| `ripley-pe` | Ripley | Next.js `_next/data` route, build id read from an allowed page | may need a browser/unblocker |

Ripley's `/search/` page is disallowed by `robots.txt` for generic agents; the
CLI instead reads the Next.js `buildId` from a category page and fetches the
Data route backing that same search, which carries the identical product
subtree.

A store that fails (403, challenge page, timeout) is reported on **stderr** and
simply contributes zero rows — the other stores still print. The command only
fails when you pass an invalid store id or a broken export target, so pipelines
never silently misinterpret a blocked store as "no products":

```
[scrapito] ripley-pe: unavailable — blocked (403): unexpected status 403 — likely needs a browser/unblocker (e.g. ZenRows)
```

---

## Politeness and anti-blocking

`packages/cli/src/http.ts` is the only network entry point:

- **Honest UA**: `scrapito-cli/1.0 (+https://github.com/leobar37/scrapito; on-demand, low-volume)`.
- **Per-host pacing**: minimum **1.2 s** between two requests to the same host;
  stores are queried **sequentially**, never concurrently.
- **Timeout**: 20 s per request (AbortController).
- **Challenge detection**: non-2xx and bot-protection bodies are turned into
  `BlockedError` — shared with the ingest app's crawl policy — so failures are
  reported instead of producing a misleading empty table.
- **No cache, no queue, no database, no browser**: each invocation is a handful
  of requests and then the process exits.

This is a low-volume, on-demand lookup tool. Do not loop it as a crawler; for
bulk/historical ingestion use `scrap-ingest` (below), which has an allowlist,
robots.txt handling, a circuit breaker, budgets, and a single-writer lease.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `[scrapito] falabella-pe: unavailable — blocked (403)` | Cloudflare/challenge. Retry later, or use `--stores promart-pe,oechsle-pe`, or back the store with a browser/unblocker. |
| `unknown store(s): …, (expected one of …)` | Typo in `--stores`; run `scrapito stores` for valid ids. |
| Empty table | No matches, or every store was blocked — check the stderr lines. |
| `Esperando…`/slow first result | Per-host pacing, and Ripley needs an extra request to read `buildId`. |
| `Descargadas 0/10` | Image hosts blocked, or the results carry no image URL. |
| Table columns truncated at 50/60 chars | Display only — use `--json` for full values. |

---

## Testing

```bash
bun run --filter @scrapito/cli test        # unit tests for the CLI (offline)
bun run --filter @scrapito/cli typecheck
bun run test                               # every workspace package + integration
```

CLI tests cover money/cent conversions, row flattening and filters, store-list
parsing, and the Kuati export mapping. Nothing in the suite hits the network.

---

## The catalog half (ingestion, API, web)

Use this when you need history, price tracking, or a queryable catalog instead
of a one-shot lookup.

```bash
bun run db:migrate        # create ./data/scrap.sqlite
bun run dev:api           # read-only API on http://127.0.0.1:3000

# The only writer: one synchronous pass, guarded by a 60s single-writer lease.
export SCRAP_USER_AGENT="YourBot/1.0 (+https://you.example/bot-info)"
bun run ingest -- run oechsle-pe --category tecnologia --pages 1-2 --json
```

Then query it through the web UI (`bun run dev:web`, port 3001), the HTTP API
(`GET /offers`, `/products`, `/coverages/:id/offers`, …), or the ingest CLI
(`offers query`, `offers handoff <coverageId>`). Conventions:

- all prices stored as **integer cents** in **PEN**;
- `verified_discount` requires a regular price strictly above the effective
  price; otherwise the offer is `promotional_price`;
- a concurrent `run`/`discover` fails fast with `WRITER_LOCKED`;
- `apps/api` opens the catalog read-only and exposes GET routes only.

Full details live in [`AGENTS.md`](./AGENTS.md) and in the CLI's own help
(`bun run ingest -- --help`).

Registered scrapers: `ripley-pe`, `falabella-pe`, `promart-pe`, `oechsle-pe`
(`fixture-products` is test-only).

---

## Project layout

```
apps/
  api/      read-only Hono HTTP API        (routes, bind gate, CORS)
  ingest/   scrap-ingest CLI + scrapers    (policy, scrapers, images, discovery)
  web/      TanStack Start web app         (routes, API client)
  agent/    scrap-agent one-shot invoker   (scrap-agent-cli over pi)
packages/
  cli/        scrapito — stateless storefront search CLI   ← this README
  contracts/  shared Zod schemas/types/codecs (runtime-neutral)
  catalog/    SQLite owner: read/ (readonly) + write/ (migrations, lease, stores)
scripts/
  reports/  ready-made report + cron wrapper
tests/
  integration/  cross-app pipeline + security/boundary tests
  live/         opt-in smoke tests against real sites (never in CI)
```

`packages/cli` is deliberately thin: it imports the **reviewed normalizers**
from `@scrapito/ingest` (`apps/ingest/src/scrapers/*/normalize.ts`) plus
`isChallengeBody` from the crawl policy, and nothing else — no catalog, no
database, no browser, no scrape framework. That keeps one source of truth for
how each storefront's payload becomes a product.

The catalog half keeps hard package boundaries (enforced by
`tests/integration/security.test.ts`): `apps/api` never imports
`@scrapito/catalog/write` or `apps/ingest`; `apps/web` talks to the API over
HTTP only; `apps/ingest/src/scrapers/registry.ts` and `discovery/**` never
import each other.
