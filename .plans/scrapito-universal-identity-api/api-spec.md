# Universal Identity API — HTTP Spec

> Versioning of this document: `v1`. The first ship. Backwards-incompatible
> changes bump to `v2` and freeze `v1` server-side so legacy SDKs stay stable.

## Purpose

This is the contract a remote SDK follows when pushing catalog deltas to a
Scrapito writer host. It is **only the write side**. Reads stay on the existing
`apps/api` GET routes which already exist and are not changing.

## Authentication

All write endpoints require a bearer token issued by the admin RPC.

| Field | Value |
| --- | --- |
| Scheme | `Bearer` HTTP header |
| Token format | 32 bytes, base64url-encoded (256 bits of entropy) |
| At rest | SHA-256 of the token bytes, in `writer_tokens.sha256` |
| On the wire | Sent verbatim in `Authorization: Bearer <token>` |
| Validation | Constant-time SHA-256 compare against the dropped `sha256_prefix` column |
| Expiry | Optional `expires_at` column, **null = no expiry** |
| Revocation | `DELETE FROM writer_tokens WHERE id=?` — immediate |
| Re-issue | Same path as creation |

`apps/writer` accepts only one of two principals per route:

1. **Bearer token** — for `POST /snapshots`, `POST /runs/heartbeat`,
   `POST /runs/finish`, `GET /me`. Scoped by `(store_id, capabilities)`.
2. **`ADMIN_TOKEN` header** (env-derived, never written to DB) — for
   `POST /admin/tokens`, `DELETE /admin/tokens/:id`. Out-of-band TLS.

## Rate Limit

Per `(token_sha_prefix, route)`. Defaults:

| Route | Limit |
| --- | --- |
| `POST /snapshots` | 60 / minute |
| `POST /runs/heartbeat` | 6 / minute (writer lease is 60 s; we expect ~10 s; 6/minute is generous) |
| `POST /runs/finish` | 6 / minute |
| `POST /admin/tokens` | 10 / day per `ADMIN_TOKEN` |

`429 RATE_LIMITED` carries `Retry-After` in seconds. Limit is enforced server-side
through an in-memory token bucket per `(sha_prefix, route)` tuple. No persistence;
restart resets.

## Writer Lease Behavior

The HTTP write path does **not** open a SQLite write transaction for the
duration of an HTTP call. Instead it acquires the same `catalog-ingest` lease
(`packages/catalog/src/write/writer-lease.ts:13–58`) for the lifetime of each
`POST /snapshots` request, refreshes every ~10 s, and releases on response or
on `WRITER_LOCKED`. SDK must handle `WRITER_LOCKED` by waiting + retrying
client-side, not by server-side queueing. **Server-side queuing is forbidden
by `NFR-002` of the existing catalog-maintenance plan.**

## Endpoints

### `POST /v1/snapshots`

Accepts a single `ProductSnapshot` per request. Multiple products = multiple
requests. Server treats each request as one logical ingestion event.

#### Request body (`Content-Type: application/json`)

```jsonc
{
  "store": "ripley-pe",
  "runId": "inv-2026-07-19-001",            // operator-supplied; idempotency hint
  "scraperId": "ripley-pe-products",
  "invocationId": "inv-2026-07-19-001",     // same value; required for traceability
  "coverageId": null,                       // null unless target identifier provided
  "capturedAt": "2026-07-19T14:30:00Z",
  "product": {
    "store": "ripley-pe",
    "externalId": "MLM1234567890",
    "canonicalUrl": "https://simple.ripley.com.pe/...",
    "name": "...",
    "brand": "...",
    "sellerId": null,
    "sellerName": null,
    "sponsored": false,
    "attributes": { },
    "categories": [ { "externalId": "tecnologia/televisores", "name": "Televisores" } ],
    "images": [ { "url": "https://..." } ],

    // === THE NEW HASH FIELDS ===
    "contentIdentityHash": "sha256:identity-v1:a3b2c1...",
    "priceFingerprintHash": "sha256:price-v1:ff00ee..."   // optional in v1

  },
  "variants": [ /* VariantInput[] */ ],
  "variantsObserved": true
}
```

#### Validation (server-side)

1. Same Zod parse as `ScraperRunParamsSchema` for the surrounding envelope
   (`runId`, `invocationId`, `coverageId`, `capturedAt`).
2. `ProductInputSchema.parse(product)`. **Updated** to require
   `contentIdentityHash` matching prefix `sha256:identity-v1:` and exactly
   64 hex chars after the prefix. Server recomputes; mismatch ⇒ 400.
3. `VariantInput[]` goes through `validateVariants` identical to local CLI.

#### Server response (`200 OK`)

Same shape as local CLI's `SnapshotResult` extended with one field:

```jsonc
{
  "productId": 12345,
  "created": false,
  "priceInserted": true,
  "priceObservationId": 67890,
  "priceInsertReason": "content_changed",     // new
  "sightingId": null,
  "sightingInserted": false,
  "variantsUpserted": 0,
  "variantsDeactivated": 0,
  "imageTargetsLinked": 1,
  "contentIdentityHash": "sha256:identity-v1:a3b2c1...",
  "priceFingerprintHash": "sha256:price-v1:ff00ee...",
  "serverIdentityHashMatch": "verified"        // new
}
```

`priceInsertReason` is one of:

| Value | When |
| --- | --- |
| `"noop"` | `samePrice(prev, next) == true` and prev existed; no row inserted |
| `"price_changed"` | `samePrice == false`, `contentIdentityHash == prev.products.source_hash` |
| `"content_changed"` | `contentIdentityHash != prev.products.source_hash` (and/or `prevId` was null) |
| `"first_observation"` | first time we see this `product_id` |

The server computes `priceInsertReason` exactly once per request and embeds it
in both the HTTP response and the persisted `price_observations` row's
`source_hash` (per `api-spec`'s migration). See `priceFingerprintHash` decision
in `decisions/D-002-server-validates-client-hash.md` for why it's optional on
input but always computed on output.

#### Error codes (exhaustive)

| HTTP | `error.code` | Cause |
| --- | --- | --- |
| `400` | `BAD_REQUEST` | Zod parse failed |
| `400` | `CONTENT_HASH_MISMATCH` | client hash doesn't match recomputed hash |
| `400` | `CONTENT_HASH_MALFORMED` | missing `sha256:identity-v1:` prefix or wrong length |
| `400` | `CONTENT_HASH_ALGORITHM_UNKNOWN` | future versions must be allowed by server config; currently `identity-v1` only |
| `401` | `AUTH_MISSING` | no `Authorization` header |
| `401` | `AUTH_INVALID` | token not found or revoked |
| `403` | `AUTH_INSUFFICIENT` | token's `store_id` doesn't match `product.store` |
| `404` | `COVERAGE_NOT_FOUND` | `coverageId` supplied but doesn't exist for this run + store |
| `409` | `WRITER_LOCKED` | another writer holds `catalog-ingest`; see Writer Lease Behavior |
| `422` | `INVARIANT_BROKEN` | server-side recompute of hash produced a `source_hash` argument that the writer refused (paranoid guard) |
| `429` | `RATE_LIMITED` | `Retry-After` in seconds |
| `500` | `DB_ERROR` | SQLite-level failure, captures the `ScrapError.code` |

The shape of an error response is unified across all writer routes:

```jsonc
{
  "error": {
    "code": "CONTENT_HASH_MISMATCH",
    "message": "Client hash did not match server recomputation",
    "details": {
      "clientHash": "sha256:identity-v1:aaaa...",
      "recomputedHash": "sha256:identity-v1:bbbb...",
      "diffFields": ["name", "attributesJson"]
    }
  }
}
```

### `POST /v1/admin/tokens` (admin-only)

Mints a new bearer token. Lifetime is operator-controlled.

**Request:**

```jsonc
{
  "label": "laptop-mac-mini",
  "storeIds": ["ripley-pe", "promart-pe"],     // empty array = all
  "capabilities": ["snapshots.write", "runs.heartbeat", "runs.finish"],
  "expiresAt": null                            // ISO 8601 or null
}
```

**Response (200 OK) — `token` is returned ONCE, never again:**

```jsonc
{
  "id": 17,
  "label": "laptop-mac-mini",
  "storeIds": ["ripley-pe", "promart-pe"],
  "capabilities": ["snapshots.write", "runs.heartbeat", "runs.finish"],
  "expiresAt": null,
  "createdAt": "2026-07-19T14:30:00Z",
  "token": "Bearer eyJhbGciOi...REDACTED-IN-RESPONSE-ONLY-AT-CREATION"
}
```

After this response, only the SHA-256 of the token exists on the server. The
plain bytes cannot be recovered. Operators must store the bearer string on
their side. Loss ⇒ revoke + re-mint.

### `DELETE /v1/admin/tokens/:id` (admin-only)

`204 No Content` on success. Immediately invalidates.

### `POST /v1/runs/heartbeat`

Maintains the `WriterLease` heartbeat for a `runId` the caller already started.
SDK-side run lifecycle:

1. Acquire lease by sending the first `POST /snapshots`; the server takes the
   lease for the duration of the request.
2. For long ingestion batches, use a single `POST /snapshots` per product —
   re-acquiring the lease per request is fine because the lease is 60 s.
3. There's **no persistent "run" on disk** today matching the closure of a
   HTTP batch. `runs/finish` writes a `scraper_runs` row to record the
   caller-reported batch.

### `POST /v1/runs/finish`

```jsonc
{
  "runId": "inv-2026-07-19-001",
  "store": "ripley-pe",
  "scraperId": "ripley-pe-products",
  "productsSaved": 412,
  "productsRejected": 3,
  "requestsMade": 98,
  "finishedAt": "2026-07-19T14:35:00Z"
}
```

`scraper_runs.status` is set to `"completed"` if `productsRejected == 0` and no
error reported, else `"partial"`. Server computes the final shape; nothing
operator-side decides this.

### `GET /v1/me`

Returns the caller's token metadata for sanity checks:

```jsonc
{
  "id": 17,
  "label": "laptop-mac-mini",
  "storeIds": ["ripley-pe", "promart-pe"],
  "capabilities": ["snapshots.write", "runs.heartbeat", "runs.finish"],
  "expiresAt": null,
  "createdAt": "2026-07-19T14:30:00Z"
}
```

## Optional v1 fields (out-of-spec-1 clients)

Three fields are **optional in v1** but their presence is preferred:

- `capturedAt` — outside-the-product time the snapshot was captured. Server
  uses `now()` if absent.
- `runId`, `invocationId` — caller's idempotency hint. Server logs both in the
  resulting `scraper_runs.invocation_id`.
- `priceFingerprintHash` — defined in `@scrapito/contracts` but not enforced
  in v1. Server accepts it if present and embeds it in response; if absent,
  server computes and embeds. If both are present and disagree, server logs
  warning but still accepts (the strict rejection is planned for v2).

## Versioning & Cap Matrix

| Hash | Version constant | Algorithm |
| --- | --- | --- |
| identityHash | `identity-v1` | `sha256(\`${storeId}:${externalId.toLowerCase()}\`)` |
| contentIdentityHash | `identity-v1` | `sha256(canonicalize(product))` per `content-hash.ts` |
| priceFingerprintHash | `price-v1` | `sha256(JSON.stringify({regular,offer,card}))` |

`canonicalize(product)` field rules (in stable order, derived from the contract):

- `name` → `input.name.trim().toLowerCase()`
- `brand` → `input.brand?.trim().toLowerCase() ?? null`
- `sellerId` → `input.sellerId ?? null`
- `sellerName` → `input.sellerName?.trim().toLowerCase() ?? null`
- `canonicalUrl` → `stripTracking(input.canonicalUrl)`
- `sponsored` → `!!input.sponsored`
- `attributes` → `sortJsonDeep(input.attributes ?? {})`
- `variants[]` → sort by `externalId.localeCompare(...)`, lowercase + trim text fields
- `imageUrls[]` → sort + `stripTracking`
- `canonicalCategory` → `input.canonicalCategory ?? null`

`stripTracking(url)` keeps the path, drops query parameters known to be
session/tracking (a list maintained in `strip-tracking.ts`; v1 ships with the
common 12 params: `utm_*`, `gclid`, `fbclid`, `msclkid`, `_ga`, etc.).
