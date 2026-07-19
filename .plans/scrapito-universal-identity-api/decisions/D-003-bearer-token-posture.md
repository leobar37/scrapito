# D-003 — Authentication and rate-limit posture

## Status

Accepted.

## Context

The HTTP writer is hosted by an operator, not a marketplace. Auth must be:

1. Easy to mint by a single operator who holds `ADMIN_TOKEN` (env, never
   written to disk either).
2. Easy to revoke by same mechanism.
3. Easy to revoke on suspected leak (i.e., no key escrow, no rotation
   schedule — operator rotates when needed).

JWT/OAuth add machinery that does not fit this posture. Basic auth with
static passwords is unacceptable because `password_file` is itself a
target.

## Decision

A two-token posture:

- One `ADMIN_TOKEN` from environment. Constant-time env-compare on the
  `X-Admin-Token` header (or `Authorization: Admin <token>`). Used only
  for `POST /v1/admin/tokens` and `DELETE /v1/admin/tokens/:id`.
- Many bearer tokens issued by the admin RPC. Each is a 32-byte random
  base64url string. SHA-256 stored. Constant-time compare.

Capabilities per token: `snapshots.write`, `runs.heartbeat`,
`runs.finish`, `tokens.read` (admin-only). Stored as a Zod-confirmed
JSON-encoded array in `writer_tokens.capabilities_json`.

Stores per token: `[] | ['ripley-pe', ...]`. Empty array = no per-store
restriction. Non-empty = token cannot write products for stores outside
the list.

Expiry: nullable `expires_at`. After expiry, the token is rejected with
`AUTH_INVALID` instantly.

Rate limit: in-memory token bucket per `(sha256_prefix, route)` tuple.
Six buckets: `POST /v1/snapshots` (60/min), `POST /v1/runs/heartbeat`
(6/min), `POST /v1/runs/finish` (6/min), `POST /v1/admin/tokens`
(10/day), `DELETE /v1/admin/tokens/:id` (10/day), `GET /v1/me` (60/min).
Restart resets.

## Consequences

- No JWT, no OAuth, no DB-side key derivation. Operator-friendly.
- Plaintext token is shown **once** on creation. After that, only SHA-256
  is stored. Operator copying the token is a one-shot operation; loss is
  permanent.
- Endpoints are easy to reason about: bearer token holders push snapshots
  and own their runner lifecycle; admin token holder manages bearer minting.
- Rate-limit restart is acceptable; the personal-trust posture doesn't
  promise DDoS-grade resilience.
