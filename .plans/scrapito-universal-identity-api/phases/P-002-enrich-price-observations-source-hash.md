---
id: P-002
title: Enrich price_observations.source_hash and maybeInsertPrice
status: completed
phase_type: implementation
entry_criteria: "P-001 completed; identityHash, computeContentIdentityHashV1, computePriceFingerprintHashV1, stripTrackingUrl all exported from @scrapito/contracts; existing catalog tests are green under bun test packages/catalog"
exit_criteria: "packages/catalog/src/migrations/0011_price_observation_source_hash.sql created and adds source_hash TEXT (nullable) on price_observations; catalog-store.ts maybeInsertPrice binds the new contentIdentityHash onto the INSERT statement; maybeInsertPrice returns a priceInsertReason discriminator (noop|price_changed|content_changed|first_observation); SnapshotResult schema extended with priceInsertReason as enum; existing tests adjusted so any direct use of productSnapshot passes contentIdentityHash through (default to identityHash fallback for legacy callers); new tests for re-run identical yield 0 new rows + priceInsertReason='noop'; rename produces priceInsertReason='content_changed' with one new row; price change produces priceInsertReason='price_changed' with one new row"
dependencies: [P-001]
requirements: [FR-006, FR-011, FR-012, NFR-005]
subagent: Tester
---

# P-002 — Enrich price_observations.source_hash + maybeInsertPrice

## Objective

Persist the canonical `contentIdentityHash` on every `price_observations`
row the writer decides to insert, so retrospective diagnosis can answer
"why does this row exist". Compute the `priceInsertReason` server-side
to give external callers a deterministic per-request signal of what
happened.

## Expected Outcome

- `price_observations.source_hash` is nullable. Rows inserted **after** the
  migration has run carry the `contentIdentityHash` value. Rows from before
  the migration have it `NULL` (preserved).
- `CatalogStore.productSnapshot` returns a typed reason for every snapshot.
  The reason is enum-typed in the contract.
- Future SDKs calling `maybeInsertPrice` can dedupe-net-zero (the
  `samePrice` gate) and additionally know whether their action was "no-op"
  or "real change".

## What To Preserve

- `prodcut_snapshot`'s atomicity inside `this.db.transaction(...)` is
  preserved. The new bind on `maybeInsertPrice` happens inside the same
  transaction boundary.
- The `samePrice` gate stays. We only enrich, never replace.
- Existing test signatures adjust through compat: if a test does not supply
  `contentIdentityHash`, the writer falls back to `identityHash` so legacy
  callers keep producing valid `products.source_hash` updates.
- Retention semantics (visibility of legacy products in
  `current_offers`) are untouched.

## Validation

- `bun test packages/catalog/src/price-write-path.test.ts` (new):
  - Same snapshot twice produces 1 `price_observations` row, the second
    call's `priceInsertReason === 'noop'`.
  - Name-change produces 2 rows with `priceInsertReason === 'content_changed'`
    on the second call.
  - Price-change produces 2 rows with `priceInsertReason === 'price_changed'`
    on the second call.
  - First-ever snapshot returns `'first_observation'` and inserts a row.
- `bun test packages/catalog` (existing) must stay green; add new assertions
  rather than rewrite existing ones.
- A migration-equivalence check: starting with the pre-migration DB file and
  running `bun run db:migrate` produces the new schema without losing data.

## Final Report Expectations

- File:line citations for: new migration, the column-bind change in
  `maybeInsertPrice`, the new return shape, and the new contract type.
- A small table mapping each `samePrice × contentMatch` combination to its
  reason. Use the matrix from
  `.plans/scrapito-universal-identity-api/flow-diagrams.md#3-matrix` as
  the source of truth.
- A diff summary (just line counts) for changed test files.
- An honest note about any backward-compat tension (e.g. callers that
  somehow depended on `priceInserted === true` even when the row was a
  duplicate; that contract changes).

## Implementation Notes (non-binding)

- The migration is **additive only**. No DROP, no ALTER on existing
  columns. The directory `migrations/` already follows the additive
  pattern from `0007_target_observation_foundation.sql`.
- The 32-character placeholder for the previous numbering convention
  inside the repo (`0010_oechsle_store.sql` is the latest) means new
  filenames should be `0011_*`. Verify the latest in
  `packages/catalog/src/migrations/` before naming.
- `priceInsertReason` in the `SnapshotResult` is optional in the contract
  for backwards compat (callers that don't request it get `undefined`),
  but the writer will always populate it in `catalog-store.ts`.
