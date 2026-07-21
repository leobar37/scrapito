/**
 * Remote writer CLI end-to-end tests (P-005 / FR-014).
 *
 * Spawns the real `scrap-ingest` CLI as a subprocess (same convention as
 * apps/ingest/src/cli/offers-handoff.test.ts) against an in-process
 * apps/writer Hono server bound to a random loopback port. The subprocess is
 * preloaded with fixture-fetch-preload.ts so every non-loopback fetch is
 * served from checked-in fixtures — no real network, deterministic.
 *
 * Contracts defended:
 *   - with --remote-writer the CLI opens NO local SQLite (the SCRAP_DB_PATH
 *     file and its -wal/-shm siblings never appear) yet the result JSON keeps
 *     the exact local-mode shape (IngestionRunResult / InvocationResult);
 *   - products land in the writer's catalog through the HTTP boundary, with
 *     the server-computed source_hash, and exactly one scraper_runs row is
 *     recorded per batch (runs/finish);
 *   - a `target run` remote InvocationResult is schema-valid and key-for-key
 *     identical in shape to a local-mode run of the same invocation;
 *   - missing token env var -> exit 1 + WRITER_TOKEN_MISSING, wrong token ->
 *     exit 1 + AUTH_INVALID, and in both cases nothing is written anywhere.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import { openCatalogWriter, type CatalogWriter } from "@scrapito/catalog/write";
import { IngestionRunResultSchema, InvocationResultSchema } from "@scrapito/contracts";
import { createWriterApp } from "../../apps/writer/src/app.ts";
import { fixtureProductsScraper } from "../../apps/ingest/src/scrapers/fixture-products.ts";

const ROOT = resolve(import.meta.dir, "../..");
const CLI = resolve(import.meta.dir, "../../apps/ingest/src/cli/index.ts");
const PRELOAD = resolve(import.meta.dir, "fixture-fetch-preload.ts");
const ADMIN_TOKEN = "e2e-admin-token-0123456789abcdef";
const HONEST_UA = "ScrapMany/1.0 (+https://operator.example/bot-info)";

const EXPECTED_PRODUCTS = fixtureProductsScraper.selfCheck();
const EXPECTED_SAVED = EXPECTED_PRODUCTS.length;
const EXPECTED_DISTINCT = new Set(EXPECTED_PRODUCTS.map((p) => p.externalId)).size;

let dir: string;
let writer: CatalogWriter;
let app: Hono;
let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
let token = "";

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function cliEnv(extra: Record<string, string>, localDbPath: string): Record<string, string> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    SCRAP_DB_PATH: localDbPath,
    SCRAP_USER_AGENT: HONEST_UA,
    SCRAP_STORAGE_DIR: join(dir, "cli-storage"),
    SCRAP_DISCOVERY_DIR: join(dir, "cli-discovery"),
  };
  // Never let an operator shell leak credentials into the subprocess.
  delete env.WRITER_TOKEN;
  delete env.E2E_WRITER_TOKEN;
  delete env.E2E_MISSING_TOKEN;
  return { ...env, ...extra };
}

async function runCli(args: string[], env: Record<string, string>, stdinText?: string): Promise<CliResult> {
  const proc = Bun.spawn(["bun", "--preload", PRELOAD, CLI, ...args], {
    cwd: ROOT,
    env,
    stdin: stdinText === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (stdinText !== undefined && proc.stdin) {
    proc.stdin.write(stdinText);
    proc.stdin.end();
  }
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

function countProducts(): number {
  return writer.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM products").get()?.n ?? 0;
}

function countRuns(): number {
  return writer.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM scraper_runs").get()?.n ?? 0;
}

function expectNoLocalSqlite(localDbPath: string): void {
  expect(existsSync(localDbPath)).toBe(false);
  expect(existsSync(`${localDbPath}-wal`)).toBe(false);
  expect(existsSync(`${localDbPath}-shm`)).toBe(false);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "scrapito-remote-writer-test-"));
  writer = openCatalogWriter(join(dir, "catalog.db"), { migrate: true });
  app = createWriterApp({ writer, adminToken: ADMIN_TOKEN });
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
  baseUrl = `http://127.0.0.1:${server.port}`;

  const mint = await app.fetch(
    new Request("http://writer.test/v1/admin/tokens", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-token": ADMIN_TOKEN },
      body: JSON.stringify({
        label: "e2e-remote-writer",
        storeIds: ["falabella-pe"],
        capabilities: ["snapshots.write", "runs.heartbeat", "runs.finish"],
        expiresAt: null,
      }),
    }),
  );
  if (mint.status !== 200) throw new Error(`mint failed: ${mint.status} ${await mint.text()}`);
  token = ((await mint.json()) as { token: string }).token;
});

afterAll(() => {
  server.stop(true);
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("scrap-ingest run --remote-writer", () => {
  test("pushes products over HTTP with no local SQLite and the local-mode result shape", async () => {
    const localDbPath = join(dir, "cli-run.sqlite");
    const productsBefore = countProducts();
    const runsBefore = countRuns();

    const result = await runCli(
      [
        "run",
        "fixture-products",
        "--remote-writer",
        baseUrl,
        "--writer-token-env",
        "E2E_WRITER_TOKEN",
        "--json",
        "--no-images",
      ],
      cliEnv({ E2E_WRITER_TOKEN: token }, localDbPath),
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain("WRITER_LOCKED");
    const parsed = IngestionRunResultSchema.parse(JSON.parse(result.stdout.trim()));
    expect(parsed.status).toBe("completed");
    expect(parsed.scraperId).toBe("fixture-products");
    expect(parsed.storeId).toBe("falabella-pe");
    expect(parsed.productsSaved).toBe(EXPECTED_SAVED);
    expect(parsed.productsRejected).toBe(0);
    expect(parsed.imagesDownloaded).toBe(0);
    expect(parsed.error).toBeNull();

    // FR-014 done-when: no local SQLite was opened.
    expectNoLocalSqlite(localDbPath);

    // Products landed in the writer's catalog through the HTTP boundary.
    expect(countProducts() - productsBefore).toBe(EXPECTED_DISTINCT);
    const hashed = writer.db
      .query<{ n: number }, []>(
        "SELECT COUNT(*) AS n FROM products WHERE store_id = 'falabella-pe' AND source_hash LIKE 'sha256:identity-v1:%'",
      )
      .get();
    expect(hashed?.n).toBe(EXPECTED_DISTINCT);

    // The batch was recorded exactly once via acquire->...->runs/finish.
    expect(countRuns() - runsBefore).toBe(1);
    const runRow = writer.db
      .query<{ status: string; products_saved: number }, []>(
        "SELECT status, products_saved FROM scraper_runs ORDER BY id DESC LIMIT 1",
      )
      .get();
    expect(runRow?.status).toBe("completed");
    expect(runRow?.products_saved).toBe(EXPECTED_SAVED);
  });

  test("missing token env var exits 1 with WRITER_TOKEN_MISSING and writes nothing", async () => {
    const localDbPath = join(dir, "cli-missing-token.sqlite");
    const productsBefore = countProducts();
    const runsBefore = countRuns();

    const result = await runCli(
      ["run", "fixture-products", "--remote-writer", baseUrl, "--writer-token-env", "E2E_MISSING_TOKEN", "--json"],
      cliEnv({}, localDbPath),
    );

    expect(result.exitCode).toBe(1);
    const body = JSON.parse(result.stdout.trim()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("WRITER_TOKEN_MISSING");
    expect(body.error.message).toContain("E2E_MISSING_TOKEN");
    expectNoLocalSqlite(localDbPath);
    expect(countProducts()).toBe(productsBefore);
    expect(countRuns()).toBe(runsBefore);
  });

  test("unknown bearer token exits 1 with AUTH_INVALID and opens no SQLite", async () => {
    const localDbPath = join(dir, "cli-bad-token.sqlite");
    const productsBefore = countProducts();

    const result = await runCli(
      [
        "run",
        "fixture-products",
        "--remote-writer",
        baseUrl,
        "--writer-token-env",
        "E2E_WRITER_TOKEN",
        "--json",
      ],
      cliEnv({ E2E_WRITER_TOKEN: "not-a-real-token" }, localDbPath),
    );

    expect(result.exitCode).toBe(1);
    const body = JSON.parse(result.stdout.trim()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INVALID");
    expectNoLocalSqlite(localDbPath);
    expect(countProducts()).toBe(productsBefore);
  });
});

describe("scrap-ingest target run --remote-writer", () => {
  test("emits an InvocationResult key-for-key identical in shape to local mode", async () => {
    const localDbPath = join(dir, "cli-target-local.sqlite");
    // Local mode needs a migrated DB; remote mode must never create one.
    const localWriter = openCatalogWriter(localDbPath, { migrate: true });
    localWriter.close();

    const makeInvocation = (invocationId: string) =>
      JSON.stringify({
        schemaVersion: 1,
        invocationId,
        intent: "acquire",
        site: "falabella-pe",
        strategy: "category",
        target: { kind: "category", externalId: "tecnologia" },
        constraints: { maxRequests: 5, pages: 1, downloadImages: false },
      });

    // Local mode (no --remote-writer): the shape reference.
    const local = await runCli(
      ["target", "run", "-"],
      cliEnv({}, localDbPath),
      makeInvocation("e2e-shape-local-001"),
    );
    expect(local.exitCode).toBe(0);
    const localResult = InvocationResultSchema.parse(JSON.parse(local.stdout.trim()));

    // Remote mode: same invocation, HTTP writer, untouched SCRAP_DB_PATH.
    const remoteDbPath = join(dir, "cli-target-remote.sqlite");
    const remote = await runCli(
      ["target", "run", "-", "--remote-writer", baseUrl, "--writer-token-env", "E2E_WRITER_TOKEN"],
      cliEnv({ E2E_WRITER_TOKEN: token }, remoteDbPath),
      makeInvocation("e2e-shape-remote-001"),
    );
    expect(remote.exitCode).toBe(0);
    const remoteResult = InvocationResultSchema.parse(JSON.parse(remote.stdout.trim()));

    // Same shape: identical key sets at every level of the result envelope.
    expect(Object.keys(remoteResult).sort()).toEqual(Object.keys(localResult).sort());
    expect(Object.keys(remoteResult.usage).sort()).toEqual(Object.keys(localResult.usage).sort());
    expect(remoteResult.run).not.toBeNull();
    expect(localResult.run).not.toBeNull();
    expect(Object.keys(remoteResult.run!).sort()).toEqual(Object.keys(localResult.run!).sort());
    expect(remoteResult.coverage).not.toBeNull();
    expect(localResult.coverage).not.toBeNull();
    expect(Object.keys(remoteResult.coverage!).sort()).toEqual(Object.keys(localResult.coverage!).sort());

    // Same behavior: both completed and saved the same products.
    expect(remoteResult.status).toBe("completed");
    expect(remoteResult.usage.productsSaved).toBe(localResult.usage.productsSaved);
    expect(remoteResult.usage.productsSaved).toBe(EXPECTED_SAVED);
    expect(remoteResult.run?.scraperId).toBe("falabella-pe-products");
    expect(remoteResult.error).toBeNull();

    // Remote mode wrote through HTTP only; its SCRAP_DB_PATH never appeared.
    expectNoLocalSqlite(remoteDbPath);
    // The batch was recorded server-side under this invocation's id with the
    // same product count the local run saved.
    const runRow = writer.db
      .query<{ status: string; products_saved: number }, [string]>(
        "SELECT status, products_saved FROM scraper_runs WHERE invocation_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get("e2e-shape-remote-001");
    expect(runRow?.status).toBe("completed");
    expect(runRow?.products_saved).toBe(localResult.usage.productsSaved);
    const productRow = writer.db
      .query<{ id: number }, [string]>(
        "SELECT id FROM products WHERE store_id = 'falabella-pe' AND external_id = ?",
      )
      .get(EXPECTED_PRODUCTS[0]!.externalId);
    expect(productRow).not.toBeNull();
  }, 60_000);
});
