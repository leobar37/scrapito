#!/usr/bin/env bun
/**
 * sdk-template — executable reference SDK for the apps/writer HTTP write
 * boundary (FR-015 / api-spec.md v1). Copy this file as the starting point
 * for any external agent that pushes catalog snapshots over HTTP.
 *
 * Demonstrates every writer endpoint against a local server:
 *   1. POST   /v1/admin/tokens        mint a scoped bearer token (admin RPC)
 *   2. GET    /v1/me                  sanity-check token metadata
 *   3. POST   /v1/snapshots           push one product snapshot
 *   4. POST   /v1/runs/heartbeat      heartbeat for the batch runId
 *   5. POST   /v1/runs/finish         record the finished batch
 *   6. DELETE /v1/admin/tokens/:id    revoke the minted token
 *
 * Usage:
 *   # terminal 1 — start the writer (never a public bind, FR-013):
 *   WRITER_HOST=127.0.0.1 WRITER_PORT=3210 WRITER_DB_PATH=data/catalog.db \
 *     bun run apps/writer/src/index.ts
 *
 *   # terminal 2 — run this template:
 *   ADMIN_TOKEN=operator-secret bun run apps/writer/examples/sdk-template.ts
 *
 * Environment:
 *   WRITER_BASE_URL  default http://127.0.0.1:3210
 *   ADMIN_TOKEN      operator-held admin credential; mints a fresh token
 *   WRITER_TOKEN     reuse an existing token instead of minting (no revoke)
 *
 * The content identity hash is computed client-side with the SAME
 * @scrapito/contracts code the server uses to verify — a drift between the
 * two fails closed with CONTENT_HASH_MISMATCH (NFR-003).
 */
import {
  ProductInputSchema,
  computeContentIdentityHashV1,
  computePriceFingerprintHashV1,
  type ProductInput,
} from "@scrapito/contracts";

const baseUrl = (process.env.WRITER_BASE_URL ?? "http://127.0.0.1:3210").replace(/\/+$/, "");
const RUN_ID = `sdk-template-${Date.now()}`;

interface WriterErrorEnvelope {
  error?: { code?: string; message?: string; details?: unknown };
}

async function call<T>(method: string, path: string, options: { token?: string; adminToken?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.adminToken) headers["x-admin-token"] = options.adminToken;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  const json: unknown = text.length > 0 ? JSON.parse(text) : null;
  if (!res.ok) {
    const envelope = (json as WriterErrorEnvelope | null)?.error;
    throw new Error(`${method} ${path} -> ${res.status} ${envelope?.code ?? "UNKNOWN"}: ${envelope?.message ?? text}`);
  }
  return json as T;
}

async function main(): Promise<void> {
  // 1. Credentials: mint a scoped token via the admin RPC, or reuse one.
  let token = process.env.WRITER_TOKEN ?? "";
  let mintedId: number | null = null;
  const adminToken = process.env.ADMIN_TOKEN;
  if (!token) {
    if (!adminToken) {
      throw new Error("set ADMIN_TOKEN (mint a fresh token) or WRITER_TOKEN (reuse an existing one)");
    }
    const minted = await call<{ id: number; token: string }>("POST", "/v1/admin/tokens", {
      adminToken,
      body: {
        label: "sdk-template",
        storeIds: ["ripley-pe"],
        capabilities: ["snapshots.write", "runs.heartbeat", "runs.finish"],
        expiresAt: null,
      },
    });
    token = minted.token;
    mintedId = minted.id;
    console.log(`[1] minted token id=${minted.id} (plaintext shown once — store it)`);
  }

  // 2. Sanity-check the token metadata.
  const me = await call<{ id: number | null; storeIds: string[]; capabilities: string[] }>("GET", "/v1/me", { token });
  console.log(`[2] GET /v1/me -> storeIds=${JSON.stringify(me.storeIds)} capabilities=${JSON.stringify(me.capabilities)}`);

  // 3. Build one product and compute BOTH hashes client-side.
  const product: ProductInput = ProductInputSchema.parse({
    store: "ripley-pe",
    externalId: "SDK-TEMPLATE-001",
    canonicalUrl: "https://simple.ripley.com.pe/p/sdk-template-001?utm_source=newsletter",
    name: "SDK Template Product",
    brand: "ACME",
    sellerId: null,
    sellerName: null,
    sponsored: false,
    attributes: { color: "negro" },
    categories: [{ externalId: "tecnologia/televisores", name: "Televisores" }],
    images: [{ url: "https://rimage.ripley.com.pe/images/sdk-template-001.jpg" }],
    price: { regularCents: 250000, offerCents: 199900, cardCents: null, currency: "PEN", inStock: true },
    variants: [],
    variantsObserved: true,
  });
  product.contentIdentityHash = computeContentIdentityHashV1(product);
  product.priceFingerprintHash = computePriceFingerprintHashV1(product.price);

  const snapshot = await call<{ productId: number; priceInsertReason: string; serverIdentityHashMatch: string }>(
    "POST",
    "/v1/snapshots",
    {
      token,
      body: {
        store: product.store,
        runId: RUN_ID,
        scraperId: "sdk-template",
        invocationId: RUN_ID,
        coverageId: null,
        capturedAt: new Date().toISOString(),
        product,
      },
    },
  );
  console.log(
    `[3] POST /v1/snapshots -> productId=${snapshot.productId} priceInsertReason=${snapshot.priceInsertReason} serverIdentityHashMatch=${snapshot.serverIdentityHashMatch}`,
  );

  // 4. Heartbeat for the batch runId (per-request lease: observability only).
  const heartbeat = await call<{ runId: string; leaseHeld: boolean }>("POST", "/v1/runs/heartbeat", {
    token,
    body: { runId: RUN_ID },
  });
  console.log(`[4] POST /v1/runs/heartbeat -> leaseHeld=${heartbeat.leaseHeld}`);

  // 5. Finish the batch; the server computes the terminal run status.
  const finish = await call<{ runId: string; runRowId: number; status: string }>("POST", "/v1/runs/finish", {
    token,
    body: {
      runId: RUN_ID,
      store: product.store,
      scraperId: "sdk-template",
      productsSaved: 1,
      productsRejected: 0,
      requestsMade: 1,
      finishedAt: new Date().toISOString(),
    },
  });
  console.log(`[5] POST /v1/runs/finish -> runRowId=${finish.runRowId} status=${finish.status}`);

  // 6. Revoke the minted token (skip when reusing an operator-provided one).
  if (mintedId != null && adminToken) {
    await call<null>("DELETE", `/v1/admin/tokens/${mintedId}`, { adminToken });
    console.log(`[6] DELETE /v1/admin/tokens/${mintedId} -> revoked`);
  }

  console.log("sdk-template: OK");
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
