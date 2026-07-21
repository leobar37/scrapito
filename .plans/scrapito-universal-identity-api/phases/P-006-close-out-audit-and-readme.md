---
id: P-006
title: Close-out audit + README update + boundary tests
status: completed
phase_type: validation
entry_criteria: "P-001 P-002 P-003 P-004 P-005 all completed; bun run test passes across the workspace; bun run typecheck passes across the workspace"
exit_criteria: "reports/scrapito-universal-identity-api-impl-audit.md exists mirroring the structure of reports/scrapito-price-history-write-path-audit.md; README.md updated with a Remote writer section linking to api-spec.md flow-diagrams.md and the SDK example; tests/integration/security.test.ts extended asserting apps/api does not import apps/writer and apps/web does not import apps/writer; planner-checklist.js phase state updated to completed for all six phases in .state/checklist.json (derived cache); close-out audit inspector confirms every FR/NFR has an asserted-by-test path"
dependencies: [P-001, P-002, P-003, P-004, P-005]
requirements: [FR-017, NFR-008, NFR-009, NFR-010]
subagent: reviewer
---

# P-006 — Close-out audit + README + boundary tests

## Objective

Run an audit similar to the price-history one (`reports/scrapito-price-history-write-path-audit.md`),
document the public surface in `README.md`, and re-tighten the static
graph walker test so the HTTP write boundary cannot drift into
forbidden import directions.

## Expected Outcome

- A new audit report at `reports/scrapito-universal-identity-api-impl-audit.md`
  with the same structural rigor as the price-history audit (TL;DR,
  capabilities table, write-path mermaid, requirements-to-code matrix,
  findings, risks, open operational inputs).
- `README.md` extended with a `Remote writer` section that links to the
  spec, the flow diagrams, and the SDK example.
- The graph walker test fails loudly if any forbidden import direction
  appears.

## What To Preserve

- No code change. This phase is **validation only**.
- The audit must be honest: when a requirement isn't satisfied end-to-end,
  the audit states so explicitly, with a stage where the gap appeared.

## Validation

- `bun run test` — entire workspace passes.
- `bun run typecheck` — entire workspace passes.
- `bun run db:migrate` on a fresh data/ directory applies migrations
  `0001..0012` in order without error.

## Final Report Expectations

- Full audit report file path and length.
- Number of FR/NFR covered by tests, count of confirmed vs open items.
- README diff summary.

## Implementation Notes (non-binding)

- The audit subagent will use `scout` profile with the same contract
  language as the price-history audit.
- The graph walker test currently exists at
  `tests/integration/security.test.ts` and is referenced in the repo's
  `AGENTS.md` as part of the boundary enforcement. The new assertions
  are added inline.
- The close-out audit **does not redo the price-history audit** — it
  cross-references it. Two audits in one file would muddy the focus.
