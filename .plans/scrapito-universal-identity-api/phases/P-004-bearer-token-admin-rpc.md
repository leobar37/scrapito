---
id: P-004
title: Bearer token admin RPC + scoped capability matrix
status: completed
phase_type: implementation
entry_criteria: "P-003 completed; apps/writer's POST /v1/admin/tokens route resolves to a stub that returns 501; migration pattern from previous migrations confirmed; latest migration is 0011 (added by P-002)"
exit_criteria: "migration 0012_writer_tokens.sql creates writer_tokens table with id label sha256 sha256_prefix(8) store_ids_json capabilities_json expires_at created_at last_used_at; apps/writer/src/routes/admin.ts implements POST /v1/admin/tokens and DELETE /v1/admin/tokens/:id; apps/writer/src/auth.ts reads SHA-256 of bearer token from header and locates the row via sha256_prefix index then constant-time compares the full hash; app-level middleware enforces storeIds capability check (product.store must be in token.storeIds or token.storeIds empty); app-level middleware enforces capabilities check (route must be in token.capabilities); tests/integration/admin-rpc.test.ts covers happy-path mint cross-store rejection expired token revoked token missing capability"
dependencies: [P-003]
requirements: [FR-008, FR-016, NFR-004]
subagent: Tester
---

# P-004 — Bearer token admin RPC + scoped capability matrix

## Objective

Replace the stub admin endpoints with a working mint-and-revoke system that
admins use to onboard remote SDKs. Tokens are bearer strings stored as
SHA-256 of plaintext. Plaintext is returned exactly once on creation.

## Expected Outcome

- `POST /v1/admin/tokens` returns the token once and never again.
- `DELETE /v1/admin/tokens/:id` is idempotent and irreversible.
- Per-token scope: `storeIds`, `capabilities`, optional expiry.
- Bound routes reject requests with `AUTH_INSUFFICIENT` when the token's
  scope doesn't match.

## What To Preserve

- `apps/api` is unaffected. Token mechanics live entirely in `apps/writer`.
- The `WriterLease` is unchanged. Token failure does not skip the lease.
- The 32-byte token format is the source of truth. Custom schemes like JWT
  are explicitly out of scope per `D-003`.

## Validation

- `bun test apps/writer/admin.test.ts`:
  - mint: response includes `token` exactly once, raw bytes are 32-byte
    base64url, hash matches when re-hashing the plain bytes.
  - authenticate: bearer header valid ⇒ 200; missing ⇒ `AUTH_MISSING`;
    wrong ⇒ `AUTH_INVALID`; expired ⇒ `AUTH_INVALID`; revoked ⇒
    `AUTH_INVALID`.
  - capability: token without `snapshots.write` rejected with
    `AUTH_INSUFFICIENT` from `POST /v1/snapshots`.
  - store scope: token scoped to `ripley-pe` only is rejected from
    `POST /v1/snapshots` with `store=promart-pe` ⇒ `AUTH_INSUFFICIENT`.
  - revocation: `DELETE` returns 204; subsequent `POST /v1/snapshots`
    becomes 401 `AUTH_INVALID`.
  - rate-limit: `POST /v1/admin/tokens` 11th call within a day returns
    `429 RATE_LIMITED` with `Retry-After`.
- A test that asserts the `writer_tokens.sha256_prefix` index is used for
  lookup (i.e. wrong-prefix lookup returns nothing without scanning).

## Final Report Expectations

- Migration file:line.
- File:line of the constant-time compare.
- A curl-style snippet for the mint-and-revoke flow.
- Note on what's NOT in scope: rate-limit persistence, multi-tenant
  capability variants beyond the simple list.

## Implementation Notes (non-binding)

- The migration is additive only. It must be after `0011_*` to keep
  numbering aligned with `migrate.ts`.
- The lookup queries `writer_tokens` by `sha256_prefix(8)`, then
  constant-time compares against the full `sha256` stored value. This
  bounds the constant-time compare to a row-countable set so we don't
  leak timing on the wrong hash via a tunable prefix length.
- The server-side `DELETE /v1/admin/tokens/:id` should not expose any
  property of the deleted token — no echo of label, storeIds, capabilities.
