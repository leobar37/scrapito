---
id: P-001
title: Canonical hash scheme + Zod shape
status: completed
phase_type: design
entry_criteria: ".plans/scrapito-universal-identity-api/context.md and requirements.md exist; no identityHash or contentIdentityHashV1 exports yet in packages/contracts"
exit_criteria: "packages/contracts/src/identity.ts exports identityHash and IDENTITY_HASH_VERSION; content-hash.ts exports computeContentIdentityHashV1 and CONTENT_IDENTITY_HASH_VERSION; price-fingerprint.ts exports computePriceFingerprintHashV1 and PRICE_FINGERPRINT_VERSION; strip-tracking.ts exports stripTrackingUrl with closed list; ProductInputSchema extended with contentIdentityHash and priceFingerprintHash as sha256-prefixed optional strings; tests under bun test packages/contracts pass"
dependencies: []
requirements: [FR-001, FR-002, FR-003, FR-004, FR-005, NFR-007]
subagent: code-quality-reviewer
---

# P-001 — Canonical hash scheme + Zod shape

## Objective

Define the canonical, version-pinned hashing scheme so any SDK — TypeScript,
Python, Go, anything — can compute the same hash for the same input. Bake it
into `@scrapito/contracts` plus an extended `ProductInputSchema`. The future
remote-writer involves zero algorithm ambiguity.

## Expected Outcome

When this phase is complete, an SDK running this code locally produces the
exact same `contentIdentityHashV1` byte-for-byte as another SDK composing
the same input. The `ProductInputSchema` accepts the new optional fields
informatively, rejecting malformed prefixes.

## What To Preserve

- The existing `ProductInputSchema.sourceHash` field stays — its semantic is
  unrelated to our content hash and changing it would break every existing
  scraper test signature.
- Existing scraper code stays unchanged. The new fields are additive optional.
- Existing migrations stay unchanged. No new columns yet (that's P-002).
- Single-writer lease semantics stay unchanged.

## Validation

- `bun test packages/contracts/src/identity.test.ts` — deterministic byte-level
  outputs for stable inputs.
- `bun test packages/contracts/src/content-hash.test.ts` — covers:
  - sorting variants by `externalId` regardless of input order
  - lowercasing + trim for `name`, `brand`, `sellerName`
  - tracking-strip on `canonicalUrl` and per-image URLs
  - `attributesJson` deep-sort produces same hash given permuted input
  - **price field never enters** the hash (assert with side-by-side input)
- `bun test packages/contracts/src/price-fingerprint.test.ts` — covers:
  - same `(regular, offer, card)` ⇒ identical hash
  - differing by 1 cent ⇒ different hash
  - seller/stock changes don't affect hash
- `bun test packages/contracts` (existing) — schema accepts new fields,
  rejects malformed prefix.

## Final Report Expectations

The agent completing this phase must report, in their final message:

- A pass/fail summary per test file added.
- File:line citations for each new export.
- A short example: same input bytes computed twice from a fresh Bun reboot
  must yield identical hex output. The example must use the actual SHA-256
  value produced by the canonical function (no fabricated value).
- Any inputs whose canonicalization edge case the implementer punted on.

## Implementation Notes (non-binding)

These are reference points, not contracts. The writing agent should expand
or correct as needed:

- Use Bun's `Bun.hash` or `crypto.subtle` — whichever fits the existing
  `packages/contracts/src` runtime. The repo uses Bun-native APIs elsewhere.
- The `IDENTITY_HASH_VERSION` constant is `'identity-v1'`. Use
  `crypto.subtle.digest('SHA-256', ...)` to keep the algorithm choice
  obvious.
- The expected wire format on the client is `sha256:identity-v1:<64-hex>`.
  Zod patterns must confirm the prefix and length.
- A 64-hex check is cleaner than a base64-no-padding check; that's why v1
  chose hex.
- The `stripTrackingUrl` v1 list: `utm_source`, `utm_medium`, `utm_campaign`,
  `utm_term`, `utm_content`, `gclid`, `fbclid`, `msclkid`, `_ga`, `mc_cid`,
  `mc_eid`, `yclid`.
