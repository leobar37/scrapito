---
id: P-003
title: apps/writer Hono server + remote write contract
status: completed
phase_type: implementation
entry_criteria: "P-002 completed; P-004 cannot start until P-003 establishes the routes P-004 will hit, but P-004's POST /v1/admin/tokens and DELETE /v1/admin/tokens/:id are stubbed in P-003 to let P-004 be integratable"
exit_criteria: "apps/writer package exists in workspace with package.json declaring it; apps/writer/src/serve.ts binds only to WRITER_HOST (rejects 0.0.0.0); apps/writer/src/app.ts mounts POST /v1/snapshots GET /v1/me POST /v1/runs/heartbeat POST /v1/runs/finish; apps/writer/src/routes/snapshots.ts calls CatalogStore.productSnapshot through openIngestWriter; apps/writer/src/hash-policy.ts refuses hashes whose algorithm isn't currently active; apps/writer/src/auth.ts implements bearer token validation with constant-time SHA-256 compare (token persistence stubbed until P-004 wires the DB layer); apps/writer/src/rate-limit.ts implements in-memory token-bucket per (sha_prefix, route); tests/integration/writer.test.ts runs the full HTTP-driven pipeline end-to-end"
dependencies: [P-002]
requirements: [FR-007, FR-009, FR-010, FR-011, FR-013, NFR-001, NFR-002, NFR-003, NFR-006, NFR-009]
subagent: Tester
---

# P-003 — apps/writer + remote write contract

## Objective

Bring a real HTTP write boundary into existence. Any token holder can
push one `ProductSnapshot` per request and receive the same `SnapshotResult`
JSON that the local CLI does. The HTTP write boundary sits behind a
strictly non-public bind.

## Expected Outcome

- A new workspace package `apps/writer` with a Hono app exposing the
  six endpoints from `api-spec.md`.
- A safe bind default (`WRITER_HOST=127.0.0.1`) and a refuse-to-bind
  pattern when the variable is unset.
- The `WriterLease` is acquired per request, not held across requests.
  Two concurrent requests fall through to `WRITER_LOCKED` for the loser
  after `app/retry-policy.ts` returns a 409 (clients retry).
- No JWT, no OAuth, no scheduler inside this app. Rate limit is in-memory.

## What To Preserve

- `apps/api` and `apps/web` stay read-only. No mutation routes leak into
  them.
- `packages/catalog/src/write/catalog-store.ts` and the existing writer
  lease stay their only write path. `apps/writer` is **only** an HTTP
  fan-in.
- Single SQLite file, one writer lease. Don't fork.
- The currently-registered production scrapers (per the `scrapito` operator skill) keep producing identical `ProductInput` JSON. Oechsle-pe coverage is out of scope until the operator extends the skill.

## Validation

- `bun test apps/writer` — covers:
  - bind rejects `WRITER_HOST === '0.0.0.0'`.
  - bind refuses when env var missing entirely.
  - `POST /v1/snapshots` happy path produces the same `SnapshotResult`
    JSON shape as local CLI (same keys: `productId`, `created`,
    `priceInserted`, `priceObservationId`, plus new keys
    `priceInsertReason`, `contentIdentityHash`, `serverIdentityHashMatch`).
  - `POST /v1/snapshots` with mismatched `contentIdentityHash` returns
    `CONTENT_HASH_MISMATCH` 400 with both hashes in `details`.
  - `POST /v1/snapshots` twice with identical payload — second call's
    `priceInsertReason === 'noop'` and no new `price_observations` row.
  - Two concurrent requests; the second gets `WRITER_LOCKED` 409.
- `bun run typecheck workspaces=apps/writer` must pass.
- `tests/integration/security.test.ts` extended to assert that
  `apps/api`, `apps/web` do not import from `apps/writer`.

## Final Report Expectations

- File:line citations for: Hono routes, lease acquire/release, hash
  verification, the new error codes.
- The `package.json` declarations.
- A curl-style snippet showing one happy-path request and one
  mismatch request — copy-pastable into a terminal.
- A short note on what edge case would mislead an SDK author (the most
  common one being "if same payload twice, the priceInserted boolean
  becomes `false` even though other fields exist" — confirm this is
  documented).

## Implementation Notes (non-binding)

- The `openIngestWriter` factory exported by `packages/catalog/src/write/index.ts`
  is already in use by `apps/ingest/src/cli/index.ts`. Reuse it directly.
- The `WriterLease.acquire()` API is in `packages/catalog/src/write/writer-lease.ts:33-58`.
  Reference: the audit pinned this.
- `apps/writer` mirrors the Bun-workspace pattern of the existing apps — no
  path aliases, manifest under `package.json#exports`.
- Constant-time compare: `crypto.timingSafeEqual` (Bun-supported) or a
  hand-rolled XOR loop if the package runtime doesn't expose it.
  Reference: `packages/contracts/src/coverage-handoff.ts` for the existing
  cursor codec pattern.
