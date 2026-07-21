/**
 * apps/writer HTTP write boundary integration tests (P-003).
 *
 * Drives the real Hono app over app.fetch against a real (temp-file, WAL)
 * catalog database — no network, no server bind. Covers the contracts that
 * can actually break:
 *   - happy path returns the extended SnapshotResult (FR-011) and persists
 *     products.source_hash / price_observations.source_hash (P-002);
 *   - idempotent re-run → priceInsertReason 'noop', no second price row
 *     (FR-007 done-when);
 *   - verify-or-compute gate: mismatch fails closed 400 with both hashes in
 *     details (FR-010 / NFR-003), malformed → CONTENT_HASH_MALFORMED, unknown
 *     algorithm version → CONTENT_HASH_ALGORITHM_UNKNOWN (NFR-007);
 *   - single-writer lease: a competing lease holder → 409 WRITER_LOCKED
 *     (NFR-001);
 *   - in-memory token bucket: threshold → 429 RATE_LIMITED + Retry-After
 *     (FR-009 / NFR-006);
 *   - bind posture: unset / wildcard WRITER_HOST refused (FR-013).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import { openCatalogWriter, type CatalogWriter } from "@scrapito/catalog/write";
import {
  ProductInputSchema,
  computeContentIdentityHashV1,
  type ProductInput,
} from "@scrapito/contracts";
import { createWriterApp } from "../../apps/writer/src/app.ts";
import { resolveBindHost } from "../../apps/writer/src/serve.ts";

let dir: string;
let dbPath: string;
let writer: CatalogWriter;
let app: Hono;

function makeProduct(overrides: Partial<ProductInput> = {}): ProductInput {
  return ProductInputSchema.parse({
    store: "ripley-pe",
    externalId: "MLM1234567890",
    canonicalUrl: "https://simple.ripley.com.pe/p/mlm1234567890",
    name: "Televisor LG 55 Pulgadas",
    brand: "LG",
    sellerId: null,
    sellerName: null,
    sponsored: false,
    attributes: { color: "negro" },
    categories: [{ externalId: "tecnologia/televisores", name: "Televisores" }],
    images: [{ url: "https://rimage.ripley.com.pe/images/tv-55.jpg" }],
    price: { regularCents: 250000, offerCents: 199900, currency: "PEN", inStock: true },
    variants: [],
    variantsObserved: true,
    ...overrides,
  });
}

function snapshotBody(product: ProductInput): Record<string, unknown> {
  return {
    store: product.store,
    runId: "inv-2026-07-20-001",
    scraperId: "ripley-pe-products",
    invocationId: "inv-2026-07-20-001",
    coverageId: null,
    capturedAt: "2026-07-20T14:30:00Z",
    product,
  };
}

async function postSnapshot(body: unknown): Promise<Response> {
  return app.fetch(
    new Request("http://writer.test/v1/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "scrapito-writer-test-"));
  dbPath = join(dir, "catalog.db");
  writer = openCatalogWriter(dbPath, { migrate: true });
  app = createWriterApp({ writer });
});

afterAll(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /v1/snapshots", () => {
  test("happy path returns the extended SnapshotResult and persists the content hash", async () => {
    const product = makeProduct();
    const clientHash = computeContentIdentityHashV1(product);
    product.contentIdentityHash = clientHash;

    const res = await postSnapshot(snapshotBody(product));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;

    expect(body.productId).toBeNumber();
    expect(body.created).toBe(true);
    expect(body.priceInserted).toBe(true);
    expect(body.priceInsertReason).toBe("first_observation");
    expect(body.contentIdentityHash).toBe(clientHash);
    expect(body.serverIdentityHashMatch).toBe("verified");
    expect(body.priceFingerprintHash).toMatch(/^sha256:price-v1:[0-9a-f]{64}$/);

    const row = writer.db
      .query<{ source_hash: string }, [number]>("SELECT source_hash FROM products WHERE id = ?")
      .get(body.productId as number);
    expect(row?.source_hash).toBe(clientHash);
  });

  test("idempotent re-run: second identical payload is a noop with no new price row", async () => {
    const product = makeProduct();
    product.contentIdentityHash = computeContentIdentityHashV1(product);

    const first = await postSnapshot(snapshotBody(product));
    expect(first.status).toBe(200);
    const second = await postSnapshot(snapshotBody(product));
    expect(second.status).toBe(200);
    const body = (await second.json()) as Record<string, unknown>;

    expect(body.priceInserted).toBe(false);
    expect(body.priceInsertReason).toBe("noop");

    const count = writer.db
      .query<{ n: number }, [number]>(
        "SELECT COUNT(*) AS n FROM price_observations WHERE product_id = ?",
      )
      .get(body.productId as number);
    expect(count?.n).toBe(1);
  });

  test("content hash mismatch fails closed with both hashes in details", async () => {
    const product = makeProduct({ externalId: "MLM9999999999" });
    const recomputed = computeContentIdentityHashV1(product);
    // Flip the last hex digit of a well-formed client hash.
    const tampered = `${recomputed.slice(0, -1)}${recomputed.endsWith("0") ? "1" : "0"}`;
    product.contentIdentityHash = tampered;

    const res = await postSnapshot(snapshotBody(product));
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: { code: string; details: { clientHash: string; recomputedHash: string } };
    };
    expect(body.error.code).toBe("CONTENT_HASH_MISMATCH");
    expect(body.error.details.clientHash).toBe(tampered);
    expect(body.error.details.recomputedHash).toBe(recomputed);
  });

  test("malformed identity hash → CONTENT_HASH_MALFORMED", async () => {
    const product = makeProduct({ externalId: "MLM8888888888" });
    const res = await postSnapshot({
      ...snapshotBody(product),
      product: { ...product, contentIdentityHash: "sha256:identity-v1:xyz" },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("CONTENT_HASH_MALFORMED");
  });

  test("unknown algorithm version → CONTENT_HASH_ALGORITHM_UNKNOWN", async () => {
    const product = makeProduct({ externalId: "MLM7777777777" });
    const futureHash = `sha256:identity-v2:${"a".repeat(64)}`;
    const res = await postSnapshot({
      ...snapshotBody(product),
      product: { ...product, contentIdentityHash: futureHash },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("CONTENT_HASH_ALGORITHM_UNKNOWN");
  });

  test("absent client hash is computed server-side and reported as such", async () => {
    const product = makeProduct({ externalId: "MLM5555555555" });
    const res = await postSnapshot(snapshotBody(product));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.contentIdentityHash).toBe(computeContentIdentityHashV1(product));
    expect(body.serverIdentityHashMatch).toBe("computed");
  });

  test("a competing writer lease holder → 409 WRITER_LOCKED, then recovery after release", async () => {
    const competitor = openCatalogWriter(dbPath);
    try {
      competitor.writerLease.acquire();

      const product = makeProduct({ externalId: "MLM4444444444" });
      const res = await postSnapshot(snapshotBody(product));
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("WRITER_LOCKED");

      competitor.writerLease.release();
      const after = await postSnapshot(snapshotBody(product));
      expect(after.status).toBe(200);
    } finally {
      competitor.close();
    }
  });
});

describe("rate limiting", () => {
  test("crossing the bucket threshold → 429 RATE_LIMITED with Retry-After", async () => {
    const limited = createWriterApp({
      writer,
      rateLimits: { "GET /v1/me": { capacity: 2, windowMs: 60_000 } },
    });
    const get = () => limited.fetch(new Request("http://writer.test/v1/me"));

    expect((await get()).status).toBe(200);
    expect((await get()).status).toBe(200);
    const third = await get();
    expect(third.status).toBe(429);
    const body = (await third.json()) as { error: { code: string } };
    expect(body.error.code).toBe("RATE_LIMITED");
    const retryAfter = Number(third.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThan(0);
  });
});

describe("admin token routes require the admin credential (P-004 / FR-016)", () => {
  test("POST /v1/admin/tokens without any credential  401 AUTH_MISSING", async () => {
    const res = await app.fetch(
      new Request("http://writer.test/v1/admin/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "x" }),
      }),
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_MISSING");
  });

  test("DELETE /v1/admin/tokens/:id with only a bearer token  403 AUTH_INSUFFICIENT", async () => {
    const res = await app.fetch(
      new Request("http://writer.test/v1/admin/tokens/17", {
        method: "DELETE",
        headers: { authorization: "Bearer some-sdk-token" },
      }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INSUFFICIENT");
  });
});

describe("bind posture (FR-013)", () => {
  test("refuses wildcard and unset WRITER_HOST; accepts an explicit loopback", () => {
    expect(() => resolveBindHost({})).toThrow(/WRITER_HOST is not set/);
    expect(() => resolveBindHost({ WRITER_HOST: "0.0.0.0" })).toThrow(/wildcard/);
    expect(() => resolveBindHost({ WRITER_HOST: "::" })).toThrow(/wildcard/);
    expect(resolveBindHost({ WRITER_HOST: "127.0.0.1" })).toBe("127.0.0.1");
  });
});

describe("runs lifecycle", () => {
  test("runs/finish writes the scraper_runs row and computes terminal status", async () => {
    const res = await app.fetch(
      new Request("http://writer.test/v1/runs/finish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: "inv-finish-001",
          store: "ripley-pe",
          scraperId: "ripley-pe-products",
          productsSaved: 412,
          productsRejected: 0,
          requestsMade: 98,
          finishedAt: "2026-07-20T14:35:00Z",
        }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runId: string; status: string; runRowId: number };
    expect(body.status).toBe("completed");

    const row = writer.db
      .query<{ status: string; products_saved: number; invocation_id: string }, [number]>(
        "SELECT status, products_saved, invocation_id FROM scraper_runs WHERE id = ?",
      )
      .get(body.runRowId);
    expect(row?.status).toBe("completed");
    expect(row?.products_saved).toBe(412);
    expect(row?.invocation_id).toBe("inv-finish-001");
  });

  test("runs/finish with rejections computes status 'partial'", async () => {
    const res = await app.fetch(
      new Request("http://writer.test/v1/runs/finish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: "inv-finish-002",
          store: "ripley-pe",
          scraperId: "ripley-pe-products",
          productsSaved: 10,
          productsRejected: 3,
          requestsMade: 5,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("partial");
  });

  test("runs/heartbeat reports honest lease state", async () => {
    const res = await app.fetch(
      new Request("http://writer.test/v1/runs/heartbeat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: "inv-2026-07-20-001" }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runId: string; leaseHeld: boolean; refreshed: boolean };
    expect(body.runId).toBe("inv-2026-07-20-001");
    // Per-request lease: nothing held between requests.
    expect(body.leaseHeld).toBe(false);
    expect(body.refreshed).toBe(false);
  });
});
