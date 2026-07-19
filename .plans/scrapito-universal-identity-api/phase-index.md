# Universal Identity API — Phase Index

- Mode: Structured
- Slug: `scrapito-universal-identity-api`
- Requirements File: `requirements.md`
- Phase State: `phases/P-*.md` frontmatter
- Durable phases: 6
- Ownership: Scrapito stays one-shot, single-writer. The HTTP writer is a fan-in, not a scheduler.

## Summary

This plan introduces an HTTP write API, a canonical identity hashing scheme, and an additive change-log enrichment so any operator — local CLI or remote SDK — produces convergent, evidence-backed writes. The shape is intentionally small to preserve the read-only API surface and the single-writer lease.

## Sequential Pipeline

```
P-001 (hashes) ──▶ P-002 (DB enrichment) ──▶ P-003 (HTTP writer) ──▶ P-004 (adminRPC) ──▶ P-005 (CLI flag + SDK template) ──▶ P-006 (close-out audit)
```

P-001 must complete first because every downstream phase consumes its
exports. P-002 depends on P-001 because the column to populate references
the field the new shape defines. P-003 depends on P-002 because the HTTP
fan-in calls into the enriched writer. P-004 sits parallel to P-003 but
must precede P-005 so the SDK template can mint a token in tests. P-006
is the close-out audit.

## Requirements Coverage

| Requirement | Covered By |
| --- | --- |
| `FR-001` | `phases/P-001-canonical-hash-scheme.md` |
| `FR-002` | `phases/P-001-canonical-hash-scheme.md` |
| `FR-003` | `phases/P-001-canonical-hash-scheme.md` |
| `FR-004` | `phases/P-001-canonical-hash-scheme.md` |
| `FR-005` | `phases/P-001-canonical-hash-scheme.md` |
| `FR-006` | `phases/P-002-enrich-price-observations-source-hash.md` |
| `FR-007` | `phases/P-003-introduce-apps-writer.md` |
| `FR-008` | `phases/P-004-bearer-token-admin-rpc.md` |
| `FR-009` | `phases/P-003-introduce-apps-writer.md` |
| `FR-010` | `phases/P-003-introduce-apps-writer.md` |
| `FR-011` | `phases/P-002-enrich-price-observations-source-hash.md` |
| `FR-012` | `phases/P-002-enrich-price-observations-source-hash.md` |
| `FR-013` | `phases/P-003-introduce-apps-writer.md` |
| `FR-014` | `phases/P-005-remote-writer-cli-integration.md` |
| `FR-015` | `phases/P-005-remote-writer-cli-integration.md` |
| `FR-016` | `phases/P-004-bearer-token-admin-rpc.md` |
| `FR-017` | `phases/P-006-close-out-audit-and-readme.md` |
| `NFR-001` | `phases/P-003-introduce-apps-writer.md` |
| `NFR-002` | `phases/P-003-introduce-apps-writer.md` |
| `NFR-003` | `phases/P-003-introduce-apps-writer.md` |
| `NFR-004` | `phases/P-004-bearer-token-admin-rpc.md` |
| `NFR-005` | `phases/P-002-enrich-price-observations-source-hash.md` |
| `NFR-006` | `phases/P-003-introduce-apps-writer.md` |
| `NFR-007` | `phases/P-001-canonical-hash-scheme.md` |
| `NFR-008` | `phases/P-006-close-out-audit-and-readme.md` |
| `NFR-009` | `phases/P-006-close-out-audit-and-readme.md` |
| `NFR-010` | `phases/P-006-close-out-audit-and-readme.md` |

## Phase List

| Phase | Status | Type | Title |
| --- | --- | --- | --- |
| `P-001` | pending | design | Canonical hash scheme + Zod shape |
| `P-002` | pending | implementation | Enrich `price_observations.source_hash` and `maybeInsertPrice` |
| `P-003` | pending | implementation | `apps/writer` Hono server + remote write contract |
| `P-004` | pending | implementation | Bearer token admin RPC + scoped capability matrix |
| `P-005` | pending | integration | `scrap-ingest` remote-writer flag + SDK reference example |
| `P-006` | pending | validation | Close-out audit + README update + boundary tests |

## How to Update Status

```bash
node ./planner-checklist.js start scrapito-universal-identity-api P-001
node ./planner-checklist.js start scrapito-universal-identity-api P-002
# ... etc.
node ./planner-checklist.js completed scrapito-universal-identity-api P-006
node ./planner-checklist.js export scrapito-universal-identity-api
# → .plans/scrapito-universal-identity-api/.state/checklist.json (derived cache)
```

## Cross-Plan References

- `agentic-catalog-maintenance/requirements.md` — the sibling plan. Its `NFR-002` is reused; this plan adds no scheduling concept.
- `reports/scrapito-price-history-write-path-audit.md` — the verified baseline this plan extends.
