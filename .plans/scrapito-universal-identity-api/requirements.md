# Universal Identity API — Requirements

> Mode: Structured. Companion: `context.md`, `api-spec.md`, `flow-diagrams.md`,
> `decisions/*`, `phases/P-*.md`. Phase frontmatter is the source of truth for
> progress.

## Functional Requirements

### `FR-001` — Canonical identity hash
- **What:** `identityHash(storeId, externalId)` is a deterministic SHA-256 over `storeId + ':' + externalId.toLowerCase()`.
- **Why:** Cross-machine, cross-time stability so any SDK anywhere can compute the same value for the same product.
- **Done when:** `packages/contracts/src/identity.ts` exports `identityHash` + `IDENTITY_HASH_VERSION = 'identity-v1'`, and `apps/api` plus `apps/ingest` import it without reimplementing.

### `FR-002` — Canonical content identity hash
- **What:** `contentIdentityHashV1(product)` is a SHA-256 over a canonicalized JSON that includes the structural content (name, brand, seller, canonical URL no tracking, attributes sorted, variants sorted by external_id, image URLs sorted, canonical category, sponsored). Excludes prices.
- **Why:** Lets the server answer "did this product's *content* change on re-run?" without conflating it with "did the price change?".
- **Done when:** `packages/contracts/src/content-hash.ts` exports `computeContentIdentityHashV1` + `CONTENT_IDENTITY_HASH_VERSION = 'identity-v1'`. Test cases for ordering, lowercasing, and tracking-strip pass.

### `FR-003` — Canonical price fingerprint hash
- **What:** `priceFingerprintHashV1(price)` is a SHA-256 over `{regularCents, offerCents, cardCents}` cents only. Excludes seller, stock, content.
- **Why:** Lets an SDK predict "this snapshot will produce a price change" without recomputing on the server. v1 server-side behavior: store the field but only enforce it from v2.
- **Done when:** `packages/contracts/src/price-fingerprint.ts` (or co-located in `content-hash.ts`) exports `computePriceFingerprintHashV1` + `PRICE_FINGERPRINT_VERSION = 'price-v1'`.

### `FR-004` — Strip-tracking URL canonicalize helper
- **What:** `stripTracking(url)` removes a closed list of tracking query params (`utm_*`, `gclid`, `fbclid`, `msclkid`, `_ga`, etc.).
- **Why:** Two crawls of the same product over different campaigns produce different URLs but the same product. Without this in the hash, identity drifts.
- **Done when:** `packages/contracts/src/strip-tracking.ts` exports the function; tests cover the closed list and document the version.

### `FR-005` — `ProductInputSchema` extended for hashes
- **What:** `ProductInputSchema.contentIdentityHash` and `ProductInputSchema.priceFingerprintHash` are optional strings of shape `sha256:<alg>:<hex>`. Default prefix handlers ensure the server recomputes if absent.
- **Why:** Allow existing scrapers to keep working (the field is optional) while enabling forward SDKs to push explicitly verified identity.
- **Done when:** Zod validates the prefix `sha256:identity-v1:` and rejects malformed inputs; the currently-registered production scrapers (per the `scrapito` operator skill) keep compiling without changes. Oechsle-pe products are not part of this contract until the operator registers them on the skill.

### `FR-006` — `price_observations.source_hash` populated
- **What:** The `maybeInsertPrice` write path binds the `contentIdentityHash` into the INSERT statement so the change-log now carries the "why this row exists" signal it doesn't have today.
- **Why:** Retrospective diagnosis. Today, observing a row tells you nothing about whether the change was content-driven or price-driven.
- **Done when:** New migration `0011_price_observation_source_hash.sql` adds the nullable column. `catalog-store.ts:maybeInsertPrice` binds the value. Test asserts the column is populated with the row's `contentIdentityHash` whenever insertion happens.

### `FR-007` — Remote writer app (`apps/writer`)
- **What:** A new Hono app in `apps/writer` accepts `POST /v1/snapshots`, `POST /v1/runs/heartbeat`, `POST /v1/runs/finish`, `GET /v1/me`, plus admin `POST /v1/admin/tokens`, `DELETE /v1/admin/tokens/:id`. It opens the same `data/catalog.db` with the same `WriterLease` and translates HTTP requests into `CatalogStore.productSnapshot` calls.
- **Why:** Multi-caller fan-in behind a single writer lease without giving up the read-only API surface.
- **Done when:** Integration test asserts that two concurrent `POST /v1/snapshots` calls for the same `(storeId, externalId)` produce exactly one row in `products` and at most one new row in `price_observations` (idempotent re-run → `noop`).

### `FR-008` — Bearer token auth (admin RPC + scoped tokens)
- **What:** The admin RPC mints SHA-256-of-token records in `writer_tokens`. Tokens carry `(storeIds, capabilities, expiresAt)`. Server validates with constant-time SHA-256 compare. Revocation is hard-delete.
- **Why:** Allow personal-trust usage without bringing in OAuth/JWT. The writer is hosted by an operator who controls access posture.
- **Done when:** Test asserts: missing header → `AUTH_MISSING`, wrong token → `AUTH_INVALID`, cross-store use → `AUTH_INSUFFICIENT`, revoked token → `AUTH_INVALID`. `screenshot` tests cover constant-time compare exists.

### `FR-009` — Rate limit per token+route
- **What:** In-memory token bucket (no persistence) per `(sha256(token).prefix(8), route)`. Defaults in `api-spec.md`.
- **Why:** Defense-in-depth against runaway SDKs.
- **Done when:** Test asserts `RATE_LIMITED` after threshold crossed with correct `Retry-After`.

### `FR-010` — Server-side hash compute-or-verify gate
- **What:** Every `POST /v1/snapshots` either verifies the client's `contentIdentityHash` or recomputes it server-side. Mismatch ⇒ `CONTENT_HASH_MISMATCH` 400.
- **Why:** Trust boundary. The server does not assume the client's algorithm or canonicalization; it independently computes and rejects drift explicitly.
- **Done when:** Two tests: client-provided hash matches → 200; client hash with one byte changed → `CONTENT_HASH_MISMATCH` 400 with both hashes in `details`.

### `FR-011` — `priceInsertReason` taxonomy returned in HTTP response
- **What:** `SnapshotResult.priceInsertReason: 'noop' | 'price_changed' | 'content_changed' | 'first_observation'` is computed from the same logic that decides whether to insert.
- **Why:** Lets an SDK without direct DB access reason about its own deltas.
- **Done when:** Updated `SnapshotResult` schema adds the field with an enum Zod; shipped via the same snapshot schema (`@scrapito/contracts`).

### `FR-012` — `CatalogStore.productSnapshot` accepts `contentIdentityHash`
- **What:** Add optional `contentIdentityHash?: string` to the call signature. When present, it's used for the `products.source_hash` write and the `price_observations.source_hash` write.
- **Why:** Two callers must write the *same* hash for the same input. Today the field is `input.sourceHash` (which is intended for a different meaning: source-payload hash from the page). Renaming would break every test signature. Adding a new field keeps backward compat and gives a concrete name for our purpose.
- **Done when:** Existing tests still pass; new tests assert the column is populated from the new field; hash-everywhere factor rewrite is done.

### `FR-013` — Open `apps/writer` Hono server behind a non-public bind
- **What:** `apps/writer/src/serve.ts` rejects bind to public interfaces; only loopback or operator-allowlisted subnets are accepted.
- **Why:** The writer is *not* a public service. Nginx exposes `apps/web` and `apps/api`. `apps/writer` goes behind a non-internet-reachable vhost.
- **Done when:** `serve.ts` checks `WRITER_HOST` env; refuses mode where `WRITER_HOST === '0.0.0.0'` or missing. Tests assert the gate.

### `FR-014` — `apps/ingest` flag to push to remote writer
- **What:** `apps/ingest/src/cli/index.ts` accepts `--remote-writer <url>` and `--writer-token <token>` env vars, replacing the local SQLite write with HTTP fan-in.
- **Why:** An operator running `scrap-ingest run` on a laptop can point the same CLI at the remote writer without forking the code path.
- **Done when:** End-to-end test asserts that with `--remote-writer`, no local SQLite is opened but identical `InvocationResult` JSON is returned.

### `FR-015` — Native SDK reference example
- **What:** `apps/writer/examples/sdk-template.ts` shows how a TS SDK computes the hash and pushes a `POST /v1/snapshots`. A python-equivalent may be added but is not in scope for v1.
- **Why:** Lower the bar for future callers and act as the contract doc's executable reference.
- **Done when:** File compiles; tests do not import the example.

### `FR-016` — `getCapabilitiesByToken` semantics for admin
- **What:** Admin power is gated by `ADMIN_TOKEN` env, distinct from bearer tokens. `POST /v1/admin/tokens` requires this header (not bearer).
- **Why:** Avoid "admin token mints another admin token by design" footgun.
- **Done when:** Test asserts that bearer-only requests to `/v1/admin/*` return `403 AUTH_INSUFFICIENT`.

### `FR-017` — Public docs update
- **What:** `README.md` is extended with a section "Remote writer" that links to `api-spec.md`, `flow-diagrams.md`, and `examples/sdk-template.ts`.
- **Why:** Discoverability for future operator-driven SDKs.
- **Done when:** README contains the link and a 7-line example curl command.

## Non-Functional Requirements

### `NFR-001` — Single writer on disk, period
- Two HTTP callers cannot bypass the `WriterLease`. Fan-in is serialising-only.
- Verifiable: integration test issues two concurrent `POST /v1/snapshots`; the second is rejected by `WriterLease.acquire()` immediately with `WRITER_LOCKED` 409 (no server-side wait queue).

### `NFR-002` — No scheduler, queue, or retry loop in any path
- Reuses `NFR-002` from `agentic-catalog-maintenance/requirements.md`.
- Verifiable: grep for `cron`, `setInterval`, `setTimeout`, `queueState`, `enabled` over `apps/writer` and `apps/ingest` returns no new offenders.

### `NFR-003` — Fail closed on hash mismatch
- Server never masks `CONTENT_HASH_MISMATCH` in a "smart" way. No recompute-on-mismatch fallback. The mismatch causes the request to fail with a deterministic 400.
- Verifiable: test.

### `NFR-004` — Bearer tokens are stored only as SHA-256
- Plaintext bytes are returned exactly once on creation. After that, only the hash exists. Loss = revoke + re-mint.
- Verifiable: test of `POST /v1/admin/tokens` response shape.

### `NFR-005` — Additive migrations only
- `price_observations.source_hash` is added as nullable. No destructive changes. Existing rows remain valid.
- Verifiable: a row created before migration accepts the new column null with no error.

### `NFR-006` — Rate-limit is in-memory only
- Process restart resets the buckets. This is acceptable for the personal-trust posture.
- Verifiable: doc + test that asserts in-memory state.

### `NFR-007` — Server-bound detection of hash algorithm version
- A future client that sends `sha256:identity-v2:...` gets `CONTENT_HASH_ALGORITHM_UNKNOWN` until `apps/writer/src/hash-policy.ts` is updated to allow that version. No silent acceptance.
- Verifiable: test.

### `NFR-008` — OpenAPI export for `apps/writer`
- An optional `openapi.json` is generated for documentation purposes only. The runtime enforcement is still Zod. Both must agree.
- Verifiable: hand-checked at close-out.

### `NFR-009` — The HTTP-write path cannot be reached from `apps/api`
- Static graph walker test (already present as `tests/integration/security.test.ts`) extended to assert: `apps/api` does not import from `apps/writer`, and `apps/web` does not import from `apps/writer`.
- Verifiable: existing test is extended.

### `NFR-010` — Audit checkpoint at close-out
- Before marking the final phase `completed`, run `reports/scrapito-price-history-write-path-audit.md`-equivalent verification: every claim about idempotent re-runs, dedupe-by-`UNIQUE`, hash mismatch behavior must hold live in `bun run test`.
- Verifiable: a deterministic test runs and asserts.
