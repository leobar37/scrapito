---
id: P-005
title: scrap-ingest remote-writer flag + SDK reference example
status: completed
phase_type: integration
entry_criteria: "P-003 completed (apps/writer operational); P-004 completed (admin RPC operational); existing CLI commands scrap-ingest run and target run still pass bun run test"
exit_criteria: "apps/ingest/src/cli/index.ts accepts --remote-writer url and --writer-token-env NAME defaulting to WRITER_TOKEN; with flag no local SQLite is opened and the same openIngestWriter is bypassed in favor of HTTP POST; apps/ingest/src/services.ts introduces a RemoteWriterClient that mirrors the local openIngestWriter lease lifecycle; apps/writer/examples/sdk-template.ts is a runnable TS file that mints via admin RPC computes the hash and pushes via the HTTP writer; new integration test runs end-to-end CLI invocation with --remote-writer pushing to a local apps/writer instance and producing the same JSON result shape as local mode"
dependencies: [P-003, P-004]
requirements: [FR-014, FR-015]
subagent: Tester
---

# P-005 — CLI flag + SDK reference example

## Objective

Connect the existing CLI to the new HTTP writer with a single flag pair.
The local mode and the remote mode produce identical `InvocationResult`
JSON. Add a runnable SDK example so future external agents have a
copy-pasteable reference.

## Expected Outcome

- `bun run ingest -- run <scraperId> --remote-writer https://writer.local:3031 --writer-token-env WRITER_TOKEN` works without any code change in the scraper.
- The example SDK script lives at `apps/writer/examples/sdk-template.ts`
  and runs against a local writer to demonstrate the four endpoints.
- No local SQLite file is opened in remote mode. Verified by inspection
  of `openCatalogDatabase` call sites.

## What To Preserve

- The scraper registry, the policy chokepoint, and the four existing
  scrapers stay unchanged.
- The one-shot semantics and idempotency guarantees are unchanged.
- Local mode behavior (the default) is unchanged.

## Validation

- `bun test apps/ingest/src/services.test.ts` — covers:
  - flag detected, no `openCatalogDatabase` called.
  - HTTP client posts and parses the same shape as the local return.
  - With `WRITER_TOKEN` env var populated, header is sent. Missing env
    vars produces a clean exit-code error.
- The SDK example compiles and reads/writes the writer successfully when
  pointed at a local fixture.

## Final Report Expectations

- File:line citations for: flag parsing, `RemoteWriterClient`,
  `services.ts` glue, and the example.
- A note on debugging tip: how an operator inspects a deferred run when
  the HTTP writer doesn't open the local DB.

## Implementation Notes (non-binding)

- The existing `--json` flag in the CLI is the output mode, not the
  input mode. The new flags are input.
- The `--writer-token-env` style avoids passing the token as a CLI arg
  (which would leak through process listings). Default env var name is
  `WRITER_TOKEN` to match common conventions.
- The SDK example is intentionally short and standalone — it depends on
  the local `@scrapito/contracts` to compute hashes, not on the server's
  runtime.
