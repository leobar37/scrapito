# Universal Identity API — Context

## Overview

Scrapito will expose a **writer HTTP API** so multiple remote callers (laptops, cron runners, future SDKs) can push catalog deltas without each one opening the SQLite file. The contract between caller and server includes a **portable identity fingerprint** so two callers touching the same product converge byte-for-byte, and so the server can reject drift explicitly instead of silently upserting noise.

The fingerprint is **two complementary hashes with explicit versions**, computed canonically inside `@scrapito/contracts`:

- `identityHash(storeId, externalId)` — derived from the existing primary key logic. Stable, cross-machine, cross-time.
- `contentIdentityHashV1(product)` — over the structural content only (name, brand, seller, canonical URL, attributes, variants, image URLs, canonical category, sponsored). **Prices are excluded by design.**
- `priceFingerprintHashV1(price)` — over `(regular, offer, card)` cents only.

The two-hash split is what your "order the data that doesn't change" intuition asks for: identity is the part that stays put when price moves; price fingerprint is the part that moves. The server's job is to remember both signals cleanly in the change-log so future diagnosis can answer "why does this `price_observations` row exist?" — a question today's schema cannot answer because `price_observations.source_hash` is not yet populated.

The end state, when complete, is that any authorized bearer token holder can `POST /snapshots` to a remote scrapito, knowing:

1. The server will compute-or-verify the hash, fail closed on mismatch, and reject landscape drift that the local mode would have silently logged.
2. The server's writer lease prevents two callers from double-writing even concurrently.
3. The catalog on disk stays exactly what it would have been if scraped locally — same dedupe, same `samePrice` gate, same append-only history — minus the silent drift.

## Background

What already exists in the repo and gets re-used (verified, not inferred):

- `apps/api` and `apps/web` are physically read-only. They never import `@scrapito/catalog/write` (`apps/api/src/app.ts:1–7`).
- `packages/catalog/src/write/writer-lease.ts` exposes a global `catalog-ingest` lease with 60 s TTL and ~10 s heartbeat. `apps/ingest/src/cli/index.ts:122–688` is the only `openIngestWriter` caller today.
- `packages/catalog/src/write/catalog-store.ts:36–45` defines `samePrice(prev, next)` over `(regular, offer, card, sellerId, inStock)`. `catalog-store.ts:264–285` implements `maybeInsertPrice`, which is the existing idempotent re-run gate.
- `products` already has a `source_hash` column (`packages/catalog/src/migrations/0001_init.sql:30`). `ProductInputSchema` already accepts `sourceHash?: string` (`packages/contracts/src/schemas.ts:111`).
- `price_observations.source_hash` column exists (`packages/catalog/src/migrations/0007_target_observation_foundation.sql:88–89`) **only on `product_sightings`** — not on `price_observations` itself. Today's INSERT (`catalog-store.ts:279–282`) does not write any hash. Confirmed by re-reading the SQL.
- Existing tests that pin today's behavior: `packages/catalog/src/p002-target-observation.test.ts`, `packages/contracts/src/observations.test.ts`, `apps/api/src/app.test.ts`.

The shape of the missing piece is therefore small: a canonical hash scheme, one new nullable column on `price_observations`, one new write path through `apps/writer`, and one bearer-token handshake.

## Goal

When this plan is complete:

1. Any authorized SDK can `POST https://writer.scrapito.example/snapshots` with a token, push a `ProductSnapshot` payload, and receive back the same `SnapshotResult` JSON shape as the local CLI today.
2. Two SDKs racing the same `(storeId, externalId)` produce one row, append-only history, and zero double-pricing — same guarantees `samePrice` already provides locally, extended to remote callers.
3. The server validates (or computes) the `contentIdentityHashV1` on every snapshot, rejects `CONTENT_HASH_MISMATCH` explicitly with a deterministic error code, and writes the hash into `price_observations.source_hash` so the change-log gains a "why does this row exist" signal it doesn't have today.
4. Bearer tokens are issued by a small admin RPC that proves ownership of `ADMIN_TOKEN`. Tokens are hashed at rest (SHA-256), revocable, scoped per `(tenant, store?)`, and rate-limited per token.
5. Nothing in `apps/api`, `apps/web`, or any existing scraper changes shape. The currently-registered production scrapers (per the `scrapito` operator skill) keep producing identical `ProductInput` JSON; the server fingerprint is transparent to them. Oechsle is referenced as a registered `storeId` in `StoreIdSchema` and a migration exists (`0010_oechsle_store.sql`), but it is not yet declared production-ready by the skill; this plan treats it the same as the historic Acme/Roca combinations for now: covered by the schema, but not part of the MUST-stable list.

## Key Decisions

- One writer on disk stays true. The HTTP `apps/writer` is a fan-in for the same SQLite file and the same `WriterLease`. Two HTTP callers cannot run concurrently; the second gets `WRITER_LOCKED` 409 immediately per `WriterLease.acquire()` and the SDK handles backoff+retry (no server-side queue, per `NFR-002`).
- Hash versioning is explicit and starts at `identity-v1`. Introducing a new field automatically bumps to `identity-v2` so any SDK anywhere can detect "I have the old algorithm" without coordination.
- Server is the source of truth for the hash. Client-supplied hashes are **validated**, not trusted. Mismatch returns `CONTENT_HASH_MISMATCH`, not a recomputed-and-logged silent pass.
- No scheduler, no queue, no retry loop anywhere — same as today's contract. Push is one HTTP call per snapshot per attempt.
- Tokens are simple bearer strings, SHA-256 hashed at rest. No JWT, no OAuth, no expiry refresh — admin can mint and revoke. Matches the existing pattern of "this is a personal server, not a marketplace".

## Out of Scope (explicit, do not expand without re-planning)

- Canonical category taxonomy across stores. We left that on the table as a separate feature.
- Lead-form intake in `apps/web`. Outside this plan.
- Nginx domain setup, public web deploy, `apps/web` route changes. Outside this plan.
- Replacing `samePrice` semantics. The five-field comparison stands; `priceFingerprintHashV1` is a parallel signal, not a replacement.
- `priceFingerprintHashV1` is **defined in the contract but not enforced server-side in v1**. It exists so SDKs and future migrations can use it; the server-side write path reads `input.priceFingerprintHash` only if the publisher sends it, otherwise leaves it null. Other inventory of price-fingerprint enforcement is a separate plan.
- Per-tenant catalog isolation / multi-tenancy. The store is the tenant key. No `tenant_id`.

## Likely Files Or Areas Involved

- `packages/contracts/src/identity.ts` — new file. Defines `identityHash`, version constants.
- `packages/contracts/src/content-hash.ts` — new file. Defines `contentIdentityHashV1`, `priceFingerprintHashV1`, canonicalization helpers.
- `packages/contracts/src/schemas.ts:111` — `ProductInputSchema.sourceHash` already exists; add a docstring pointer to the canonical algorithm.
- `packages/contracts/src/price-fingerprint.ts` — new file or part of `content-hash.ts`. Defines `PriceFingerprint` Zod schema.
- `packages/catalog/src/migrations/0011_price_observation_source_hash.sql` — additive. One nullable column.
- `packages/catalog/src/write/catalog-store.ts:264–285` — extend `maybeInsertPrice` to bind `source_hash` and accept optional `contentIdentityHash` from input.
- `packages/catalog/src/read/queries.ts` — add a `SELECT` that exposes per-product `latest_content_identity_hash` and `latest_price_fingerprint_hash` for inspection.
- `apps/writer/` — new workspace. Hono server. Mirrors `openIngestWriter` lease acquisition. Routes `POST /snapshots`, `POST /runs/heartbeat`, `POST /runs/finish`, `POST /admin/tokens` (gated by `ADMIN_TOKEN`).
- `apps/writer/src/auth.ts` — bearer token validation, SHA-256 hash compare, constant-time compare.
- `apps/writer/src/routes/snapshots.ts` — accepts `ProductSnapshot`, runs the same Zod validation as the local CLI, computes/verifies hash, calls `CatalogStore.productSnapshot`.
- `apps/ingest/src/cli/index.ts` — add `--remote-writer <url>` and `--writer-token <token>` flags to existing commands so any current operator can opt in.
- New SDK template (optional, scope-tiny): `examples/sdk-template.ts` in `apps/writer/examples/` — exemplifies how an external caller computes the hash and pushes a snapshot.

## Verification (per audit)

The plan's invariants are verifiable end-to-end because every write path goes through `CatalogStore.productSnapshot`. Existing tests under `packages/catalog/src/` and `tests/integration/pipeline.test.ts` already cover the local behavior; the new phases extend that surface, not replace it.

- `reports/scrapito-price-history-write-path-audit.md` (price-history audit, F-1 to F-10) is the verified baseline. No change to its conclusions is implied by this plan.
- A new audit at close-out phases will compare today's behavior vs. the new behavior on the four-matrix combinations of {identity, price, source-from-server-or-client}.

## Risks

- **Backward compatibility for existing rows.** Today `products.source_hash` and `product_sightings.source_hash` exist; backfill is not required. `price_observations.source_hash` will be added nullable and remain null for historic rows. SDK must tolerate null.
- **`UNIQUE` collisions are impossible by construction** (the hash is derived from existing PK fields), so a hash-only dedupe layer is redundant. We will not add one.
- **The `apps/writer` server has no quiet retry.** If an HTTP call drops mid-flight, callers retry. `CatalogStore.productSnapshot` is in a transaction; partial commits can leave behind a product row or a variant row but **never** a partial `price_observations` row. Test must assert that.
- **Token leakage.** Tokens are not encrypted at rest, only hashed. Operator doc must explicitly call out "rotate on suspected leak", not "rotate on schedule".

## Open Questions Carried Forward

These were discussed in conversation. The plan answers the one accepted path (hashes + remote writer + bearer), explicitly excludes the others, and re-does planning if user re-opens them.

1. Canonical category taxonomy across stores — **excluded**. Re-open as a separate plan.
2. Public lead-intake form — **excluded**.
3. Nginx public web deploy — **excluded**. The writer is read-only-public-API + write-internal, not the same vhost as the marketing site.

# end
