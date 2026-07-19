# D-002 — Server-side hash compute-or-verify

## Status

Accepted.

## Context

The server has two options for the role of `contentIdentityHash` from the
client:

1. **Trust and use.** Whatever the client sends gets written. Cheap, but
   allows drift — a buggy SDK could populate the column with garbage.
2. **Compute and verify.** Server recomputes the hash from the rest of
   the input. If the client also sent one, the server compares them and
   rejects `CONTENT_HASH_MISMATCH` on disagreement. More expensive but
   gives a trust boundary.

## Decision

Server **always recomputes**. Client's value (if present) is **verified**
against the recomputed value. Disagreement ⇒ `CONTENT_HASH_MISMATCH` 400.

`priceFingerprintHash` is computed server-side and returned in the response
regardless of whether the client sent it. Mismatch is **logged** but **not
rejected** in v1; rejection-only behavior belongs to a future policy.

## Consequences

- Cheap in CPU terms. SHA-256 over a few hundred bytes is microseconds.
- Trust boundary is clear: clients cannot manufacture identity values
  different from their content. This protects the change-log's "why does
  this row exist" signal.
- v1 ships a 400 error on identity mismatch. v2 may tighten price
  fingerprint, but the boundary is set already.
- The new error code path needs `apps/writer/src/routes/snapshots.ts` to
  catch the hash-mismatch error from the catalog writer specifically,
  rather than letting it surface as a 500 `DB_ERROR`.
