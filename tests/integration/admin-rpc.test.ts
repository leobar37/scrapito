/**
 * Admin token RPC + bearer scope enforcement integration tests (P-004 /
 * FR-008 / FR-016 / NFR-004 / D-003).
 *
 * Drives the real Hono app over app.fetch against a real (temp-file, WAL)
 * catalog database whose migrations include 0012_writer_tokens. Covers the
 * contracts that can actually break:
 *   - mint returns the 32-byte base64url token exactly once and persists
 *     only its SHA-256 (NFR-004);
 *   - admin gate: bearer-only → 403 AUTH_INSUFFICIENT (FR-016), wrong admin
 *     token → 401 AUTH_INVALID (constant-time env compare);
 *   - minted token writes snapshots; revocation flips it to 401 AUTH_INVALID;
 *   - store scope: token scoped to ripley-pe cannot write promart-pe
 *     (403 AUTH_INSUFFICIENT);
 *   - capability: token without snapshots.write → 403 AUTH_INSUFFICIENT;
 *   - expiry: past expires_at → 401 AUTH_INVALID;
 *   - DELETE → 204 No Content with an empty body;
 *   - mint bucket: 11th POST /v1/admin/tokens in the window → 429
 *     RATE_LIMITED with Retry-After;
 *   - the auth lookup stays bound to idx_writer_tokens_prefix.
 */
import { createHash } from "node:crypto";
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
  type StoreId,
} from "@scrapito/contracts";
import { createWriterApp } from "../../apps/writer/src/app.ts";

const ADMIN_TOKEN = "test-admin-token-0123456789abcdef";

let dir: string;
let dbPath: string;
let writer: CatalogWriter;
let app: Hono;

function makeProduct(store: StoreId = "ripley-pe", overrides: Partial<ProductInput> = {}): ProductInput {
  const promart = store === "promart-pe";
  return ProductInputSchema.parse({
    store,
    externalId: `SKU-${store}-42`,
    canonicalUrl: promart
      ? "https://www.promart.pe/taladro-42"
      : "https://simple.ripley.com.pe/p/mlm1234567890",
    name: "Taladro Percutor 42V",
    brand: "ACME",
    sellerId: null,
    sellerName: null,
    sponsored: false,
    attributes: { color: "negro" },
    categories: [{ externalId: "herramientas/taladros", name: "Taladros" }],
    images: [
      {
        url: promart
          ? "https://promart.vteximg.com.br/arquivos/taladro-42.jpg"
          : "https://rimage.ripley.com.pe/images/taladro-42.jpg",
      },
    ],
    price: { regularCents: 250000, offerCents: 199900, currency: "PEN", inStock: true },
    variants: [],
    variantsObserved: true,
    ...overrides,
  });
}

function snapshotBody(product: ProductInput, runId: string): Record<string, unknown> {
  return {
    store: product.store,
    runId,
    scraperId: `${product.store}-products`,
    invocationId: runId,
    coverageId: null,
    capturedAt: "2026-07-20T14:30:00Z",
    product,
  };
}

interface MintedToken {
  id: number;
  label: string;
  storeIds: string[];
  capabilities: string[];
  expiresAt: string | null;
  createdAt: string;
  token: string;
}

async function mint(
  target: Hono,
  body: Record<string, unknown>,
  headers: Record<string, string> = { "x-admin-token": ADMIN_TOKEN },
): Promise<Response> {
  return target.fetch(
    new Request("http://writer.test/v1/admin/tokens", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

async function postSnapshot(target: Hono, body: unknown, token?: string): Promise<Response> {
  return target.fetch(
    new Request("http://writer.test/v1/snapshots", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    }),
  );
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "scrapito-admin-rpc-test-"));
  dbPath = join(dir, "catalog.db");
  writer = openCatalogWriter(dbPath, { migrate: true });
  app = createWriterApp({ writer, adminToken: ADMIN_TOKEN });
});

afterAll(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /v1/admin/tokens (mint)", () => {
  test("mint returns the 32-byte base64url token exactly once and persists only its SHA-256", async () => {
    const res = await mint(app, {
      label: "laptop-mac-mini",
      storeIds: ["ripley-pe"],
      capabilities: ["snapshots.write"],
      expiresAt: null,
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as MintedToken;

    // D-003 token format: 32 random bytes, base64url without padding.
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(body.token, "base64url").length).toBe(32);
    // NFR-004: the plaintext appears in this response exactly once.
    expect(text.split(body.token).length - 1).toBe(1);

    const row = writer.db
      .query<Record<string, unknown>, [number]>("SELECT * FROM writer_tokens WHERE id = ?")
      .get(body.id);
    expect(row).not.toBeNull();
    const digest = createHash("sha256").update(body.token, "utf8").digest("hex");
    expect(row!.sha256).toBe(digest);
    expect(row!.sha256_prefix).toBe(digest.slice(0, 8));
    expect(JSON.parse(row!.store_ids_json as string)).toEqual(["ripley-pe"]);
    expect(JSON.parse(row!.capabilities_json as string)).toEqual(["snapshots.write"]);
    expect(row!.last_used_at).toBeNull();
    // NFR-004: no persisted column carries the plaintext.
    for (const value of Object.values(row!)) {
      expect(String(value).includes(body.token)).toBe(false);
    }
  });

  test("bearer-only caller (no X-Admin-Token) → 403 AUTH_INSUFFICIENT", async () => {
    const res = await mint(
      app,
      { label: "no-admin" },
      { authorization: "Bearer some-sdk-token" },
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INSUFFICIENT");
  });

  test("wrong admin token → 401 AUTH_INVALID", async () => {
    const res = await mint(app, { label: "bad-admin" }, { "x-admin-token": "not-the-admin-token" });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INVALID");
  });
});

describe("bearer token enforcement on /v1/snapshots", () => {
  test("minted in-scope token writes a snapshot; after revocation the same token is 401 AUTH_INVALID", async () => {
    const mintRes = await mint(app, {
      label: "ripley-runner",
      storeIds: ["ripley-pe"],
      capabilities: ["snapshots.write"],
    });
    const minted = (await mintRes.json()) as MintedToken;

    const product = makeProduct("ripley-pe");
    product.contentIdentityHash = computeContentIdentityHashV1(product);
    const okRes = await postSnapshot(app, snapshotBody(product, "inv-admin-rpc-001"), minted.token);
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as Record<string, unknown>;
    expect(okBody.created).toBe(true);

    // Successful authentication stamps last_used_at.
    const used = writer.db
      .query<{ last_used_at: string | null }, [number]>("SELECT last_used_at FROM writer_tokens WHERE id = ?")
      .get(minted.id);
    expect(used?.last_used_at).not.toBeNull();

    const delRes = await app.fetch(
      new Request(`http://writer.test/v1/admin/tokens/${minted.id}`, {
        method: "DELETE",
        headers: { "x-admin-token": ADMIN_TOKEN },
      }),
    );
    expect(delRes.status).toBe(204);

    const revokedRes = await postSnapshot(app, snapshotBody(product, "inv-admin-rpc-001"), minted.token);
    expect(revokedRes.status).toBe(401);
    const revokedBody = (await revokedRes.json()) as { error: { code: string } };
    expect(revokedBody.error.code).toBe("AUTH_INVALID");
  });

  test("token scoped to ripley-pe cannot write a promart-pe payload → 403 AUTH_INSUFFICIENT", async () => {
    const mintRes = await mint(app, {
      label: "ripley-only",
      storeIds: ["ripley-pe"],
      capabilities: ["snapshots.write"],
    });
    const minted = (await mintRes.json()) as MintedToken;

    const product = makeProduct("promart-pe");
    product.contentIdentityHash = computeContentIdentityHashV1(product);
    const res = await postSnapshot(app, snapshotBody(product, "inv-admin-rpc-002"), minted.token);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INSUFFICIENT");

    // The cross-store product was rejected before any catalog write.
    const count = writer.db
      .query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM products WHERE store_id = ? AND external_id = ?")
      .get("promart-pe", product.externalId);
    expect(count?.n).toBe(0);
  });

  test("token without the snapshots.write capability → 403 AUTH_INSUFFICIENT", async () => {
    const mintRes = await mint(app, {
      label: "heartbeat-only",
      capabilities: ["runs.heartbeat"],
    });
    const minted = (await mintRes.json()) as MintedToken;

    const product = makeProduct("ripley-pe", { externalId: "SKU-ripley-pe-403" });
    product.contentIdentityHash = computeContentIdentityHashV1(product);
    const res = await postSnapshot(app, snapshotBody(product, "inv-admin-rpc-003"), minted.token);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INSUFFICIENT");
  });

  test("expired token → 401 AUTH_INVALID", async () => {
    const mintRes = await mint(app, {
      label: "expired-runner",
      capabilities: ["snapshots.write"],
      expiresAt: "2020-01-01T00:00:00Z",
    });
    const minted = (await mintRes.json()) as MintedToken;

    const product = makeProduct("ripley-pe", { externalId: "SKU-ripley-pe-exp" });
    product.contentIdentityHash = computeContentIdentityHashV1(product);
    const res = await postSnapshot(app, snapshotBody(product, "inv-admin-rpc-004"), minted.token);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("AUTH_INVALID");
  });
});

describe("DELETE /v1/admin/tokens/:id", () => {
  test("returns 204 No Content with an empty body", async () => {
    const mintRes = await mint(app, { label: "delete-me" });
    const minted = (await mintRes.json()) as MintedToken;

    const res = await app.fetch(
      new Request(`http://writer.test/v1/admin/tokens/${minted.id}`, {
        method: "DELETE",
        headers: { "x-admin-token": ADMIN_TOKEN },
      }),
    );
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const row = writer.db
      .query<{ id: number }, [number]>("SELECT id FROM writer_tokens WHERE id = ?")
      .get(minted.id);
    expect(row).toBeNull();
  });
});

describe("admin mint rate limit", () => {
  test("the 11th mint within the daily window → 429 RATE_LIMITED with Retry-After", async () => {
    // Fresh app instance → fresh token buckets with the default 10/day limit.
    const limited = createWriterApp({ writer, adminToken: ADMIN_TOKEN });
    for (let i = 0; i < 10; i++) {
      const res = await mint(limited, { label: `burst-${i}` });
      expect(res.status).toBe(200);
    }
    const eleventh = await mint(limited, { label: "burst-10" });
    expect(eleventh.status).toBe(429);
    const body = (await eleventh.json()) as { error: { code: string } };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(Number(eleventh.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("writer_tokens lookup path", () => {
  test("the prefix lookup is served by idx_writer_tokens_prefix (no full scan)", () => {
    const plan = writer.db
      .query<{ detail: string }, [string]>(
        "EXPLAIN QUERY PLAN SELECT id FROM writer_tokens WHERE sha256_prefix = ?",
      )
      .all("deadbeef");
    expect(plan.some((step) => step.detail.includes("idx_writer_tokens_prefix"))).toBe(true);
  });
});
