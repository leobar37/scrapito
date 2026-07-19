# D-001 — Hash versioning and scope

## Status

Accepted.

## Context

A canonical hash has to be unambiguous to remote callers. Without explicit
versioning, a future change in canonicalization would silently invalidate
historical identity. Worse, two callers on different algorithm versions
would emit "the same" hash value with different semantics, breaking
convergence.

## Decision

Two hashes with explicit version constants:

- `IDENTITY_HASH_VERSION = 'identity-v1'` and `CONTENT_IDENTITY_HASH_VERSION = 'identity-v1'` (same version, deliberate).
- `PRICE_FINGERPRINT_VERSION = 'price-v1'`.

The wire format is one of:

```
sha256:identity-v1:<64-hex>
sha256:price-v1:<64-hex>
sha256:identity-v1:<base64-no-padding>     // future option
```

(no padding) so the format parses uniformly. For v1 we standardize on hex.

The server only accepts `identity-v1` and `price-v1`. A request that sends
`sha256:identity-v2:` is rejected with `CONTENT_HASH_ALGORITHM_UNKNOWN`
(NFR-007).

## Consequences

- Future algorithm migrations are explicit. A new `identity-v2` ships
  server-side first; old clients keep working on `identity-v1` until the
  operator opens both.
- Documentation is precise: "contentIdentityHashV1" reads as a contract
  promise.
- The same `identity-v1` version constant applies to both `identityHash`
  and `contentIdentityHash` because they share canonicalization rules
  *only* for the part they have in common (store + externalId). The
  content-level canonicalization (fields, sortings, tracking strip) is
  pinned in `content-hash.ts` and any change there is a new algorithm
  under a new version constant.
