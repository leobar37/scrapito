/**
 * apps/writer Hono app — the HTTP write boundary (FR-007 / api-spec.md v1).
 *
 * This app is ONLY an HTTP fan-in over @scrapito/catalog/write: every
 * mutation goes through the single CatalogWriter, every POST /v1/snapshots
 * request acquires and releases the shared `catalog-ingest` WriterLease
 * within the request lifetime (NFR-001), and there is no scheduler, queue,
 * or retry loop anywhere in this process (NFR-002). Bearer authentication
 * validates presented tokens against `writer_tokens` (P-004 / D-003);
 * requests without credentials keep the anonymous P-003 posture.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import { z } from "zod";
import {
  ProductInputSchema,
  StoreIdSchema,
  ScrapError,
  WriterLockedError,
  computeContentIdentityHashV1,
  computePriceFingerprintHashV1,
  validateVariants,
  type ProductInput,
  type StoreId,
} from "@scrapito/contracts";
import type { CatalogWriter } from "@scrapito/catalog/write";
import { assertClientHashAdmissible } from "./hash-policy.ts";
import {
  TokenAuthenticator,
  anonymousPrincipal,
  hasCapability,
  principalRateLimitKey,
  storeAllowed,
  type Principal,
  type TokenCapability,
} from "./auth.ts";
import { createAdminRoutes } from "./routes/admin.ts";
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimitRule } from "./rate-limit.ts";
import { nullLogger, type Logger } from "./log.ts";

export interface WriterAppOptions {
  writer: CatalogWriter;
  rateLimiter?: RateLimiter;
  /** Test seam: override individual route limits without touching defaults. */
  rateLimits?: Readonly<Record<string, RateLimitRule>>;
  logger?: Logger;
  /** Operator-held ADMIN_TOKEN for the admin mint/revoke RPC (D-003).
   * Undefined falls back to process.env.ADMIN_TOKEN; null force-closes the
   * admin surface (tests). */
  adminToken?: string | null;
}

/** Request envelope for POST /v1/snapshots (api-spec.md). The product itself
 * is validated by ProductInputSchema; variants ride inside `product.variants`
 * exactly as the local CLI passes them to validateVariants. */
const SnapshotRequestSchema = z.object({
  store: StoreIdSchema,
  runId: z.string().min(1),
  scraperId: z.string().min(1),
  invocationId: z.string().min(1),
  coverageId: z.number().int().positive().nullable().optional(),
  capturedAt: z.string().datetime().optional(),
  product: ProductInputSchema,
});

const RunFinishRequestSchema = z.object({
  runId: z.string().min(1),
  store: StoreIdSchema,
  scraperId: z.string().min(1),
  productsSaved: z.number().int().nonnegative(),
  productsRejected: z.number().int().nonnegative(),
  requestsMade: z.number().int().nonnegative(),
  finishedAt: z.string().datetime().optional(),
});

const RunHeartbeatRequestSchema = z.object({
  runId: z.string().min(1),
});

function errorJson(c: Context, status: number, code: string, message: string, details?: unknown): Response {
  return c.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status as StatusCode);
}

/** Map a thrown ScrapError/code to the unified error envelope. */
function scrapErrorResponse(c: Context, err: unknown, logger: Logger): Response {
  if (err instanceof WriterLockedError) {
    return errorJson(c, 409, "WRITER_LOCKED", err.message);
  }
  if (err instanceof ScrapError) {
    if (err.code === "CONTENT_HASH_MISMATCH") return errorJson(c, 400, err.code, err.message, err.details);
    if (err.code === "CONTENT_HASH_MALFORMED") return errorJson(c, 400, err.code, err.message, err.details);
    if (err.code === "CONTENT_HASH_ALGORITHM_UNKNOWN") return errorJson(c, 400, err.code, err.message, err.details);
    logger.error("unhandled scrap error", { code: err.code, message: err.message });
    return errorJson(c, 500, "DB_ERROR", "internal write failure", { cause: err.code });
  }
  logger.error("unhandled error", { message: err instanceof Error ? err.message : String(err) });
  return errorJson(c, 500, "DB_ERROR", "internal write failure");
}

export function createWriterApp(options: WriterAppOptions): Hono {
  const { writer } = options;
  const logger = options.logger ?? nullLogger;
  const rateLimiter =
    options.rateLimiter ?? new RateLimiter({ ...DEFAULT_RATE_LIMITS, ...(options.rateLimits ?? {}) });
  const tokenAuth = new TokenAuthenticator(writer.db);
  const adminToken = options.adminToken === undefined ? process.env.ADMIN_TOKEN : (options.adminToken ?? undefined);

  const app = new Hono();

  /** Rate-limit gate shared by every route. Returns null when admitted. */
  const rateLimited = (c: Context, route: string): Response | null => {
    const outcome = tokenAuth.authenticate(c);
    const verdict = rateLimiter.check(
      principalRateLimitKey(outcome.status === "ok" ? outcome.principal : null),
      route,
    );
    if (verdict.ok) return null;
    c.header("Retry-After", String(verdict.retryAfterSec));
    return errorJson(c, 429, "RATE_LIMITED", "rate limit exceeded", {
      retryAfterSec: verdict.retryAfterSec,
    });
  };

  /** Bearer gate for bound routes (FR-008 / D-003): a presented token must
   * validate (else 401 AUTH_INVALID) and must carry the route's capability
   * (else 403 AUTH_INSUFFICIENT). No Authorization header stays anonymous
   * per the P-003 posture. */
  const requireCapability = (
    c: Context,
    capability: TokenCapability,
  ): { principal: Principal } | { denied: Response } => {
    const outcome = tokenAuth.authenticate(c);
    if (outcome.status === "invalid") {
      return { denied: errorJson(c, 401, "AUTH_INVALID", "bearer token is unknown, expired, or revoked") };
    }
    const principal = outcome.status === "ok" ? outcome.principal : anonymousPrincipal();
    if (!hasCapability(principal, capability)) {
      return { denied: errorJson(c, 403, "AUTH_INSUFFICIENT", `token lacks capability ${capability}`) };
    }
    return { principal };
  };

  /** Acquire the per-request writer lease; null response means acquired and
   * the caller MUST call the returned release in a finally block. */
  const withLease = <T>(fn: () => T): T => {
    writer.writerLease.acquire();
    try {
      return fn();
    } finally {
      writer.writerLease.release();
    }
  };

  /** Resolve the caller-supplied string runId (idempotency hint, stored in
   * scraper_runs.invocation_id) to the numeric run id the catalog layer
   * needs; start a run row when this is the first request of the batch. */
  const ensureRunId = (runIdHint: string, store: StoreId, scraperId: string, invocationId: string): number => {
    const existing = writer.db
      .query<{ id: number }, [string, string]>(
        "SELECT id FROM scraper_runs WHERE invocation_id = ? AND store_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1",
      )
      .get(runIdHint, store);
    if (existing) return existing.id;
    return writer.runs.start(scraperId, store, { invocationId: runIdHint, params: { invocationId } });
  };

  app.post("/v1/snapshots", async (c) => {
    const limited = rateLimited(c, "POST /v1/snapshots");
    if (limited) return limited;
    const gate = requireCapability(c, "snapshots.write");
    if ("denied" in gate) return gate.denied;
    const principal = gate.principal;

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return errorJson(c, 400, "BAD_REQUEST", "request body must be valid JSON");
    }

    // Hash admission gate runs BEFORE Zod so an unknown algorithm version
    // surfaces as CONTENT_HASH_ALGORITHM_UNKNOWN (NFR-007), not a regex
    // failure buried in BAD_REQUEST.
    const rawProduct = (rawBody as { product?: unknown } | null)?.product;
    for (const field of ["contentIdentityHash", "priceFingerprintHash"] as const) {
      const value = (rawProduct as Record<string, unknown> | null)?.[field];
      if (typeof value === "string") {
        try {
          assertClientHashAdmissible(value);
        } catch (err) {
          return scrapErrorResponse(c, err, logger);
        }
      }
    }

    const parsed = SnapshotRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const hashIssue = parsed.error.issues.find((issue) => issue.path.includes("contentIdentityHash"));
      if (hashIssue) {
        return errorJson(c, 400, "CONTENT_HASH_MALFORMED", hashIssue.message);
      }
      return errorJson(c, 400, "BAD_REQUEST", "request failed schema validation", {
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    const body = parsed.data;
    const product: ProductInput = body.product;
    if (body.store !== product.store) {
      return errorJson(c, 400, "BAD_REQUEST", "envelope store does not match product.store", {
        envelopeStore: body.store,
        productStore: product.store,
      });
    }

    // Store-scope gate (D-003): a scoped token may only write its own stores.
    if (!storeAllowed(principal, body.store)) {
      return errorJson(c, 403, "AUTH_INSUFFICIENT", "token store scope does not cover this store", {
        store: body.store,
      });
    }

    // FR-010 / NFR-003: verify-or-compute. Mismatch fails closed — there is
    // deliberately no recompute-and-continue fallback.
    const recomputedHash = computeContentIdentityHashV1(product);
    if (product.contentIdentityHash != null && product.contentIdentityHash !== recomputedHash) {
      return errorJson(c, 400, "CONTENT_HASH_MISMATCH", "client hash did not match server recomputation", {
        clientHash: product.contentIdentityHash,
        recomputedHash,
      });
    }

    // price-v1: accepted when present (warn on drift, still accept per D-002),
    // computed when absent. Strict verify is a v2 decision.
    const computedPriceHash = computePriceFingerprintHashV1(product.price);
    let priceFingerprintHash: string = computedPriceHash;
    if (product.priceFingerprintHash != null) {
      if (product.priceFingerprintHash !== computedPriceHash) {
        logger.warn("client priceFingerprintHash disagrees with server computation; accepting client value (v1)", {
          clientHash: product.priceFingerprintHash,
          recomputedHash: computedPriceHash,
        });
      }
      priceFingerprintHash = product.priceFingerprintHash;
    }

    try {
      const result = withLease(() => {
        const runId = ensureRunId(body.runId, body.store, body.scraperId, body.invocationId);
        const { variants, warnings } = validateVariants(product.variants);
        if (warnings.length > 0) {
          writer.runs.event(runId, "warn", "variant warnings", { warnings });
        }
        return writer.catalog.productSnapshot(runId, body.store, product, variants, {
          coverageId: body.coverageId ?? undefined,
        });
      });
      logger.info("snapshot ingested", {
        runId: body.runId,
        store: body.store,
        externalId: product.externalId,
        priceInsertReason: result.priceInsertReason,
      });
      return c.json({
        ...result,
        contentIdentityHash: recomputedHash,
        priceFingerprintHash,
        serverIdentityHashMatch: product.contentIdentityHash != null ? "verified" : "computed",
      });
    } catch (err) {
      return scrapErrorResponse(c, err, logger);
    }
  });

  app.post("/v1/runs/heartbeat", async (c) => {
    const limited = rateLimited(c, "POST /v1/runs/heartbeat");
    if (limited) return limited;
    const gate = requireCapability(c, "runs.heartbeat");
    if ("denied" in gate) return gate.denied;
    const parsed = RunHeartbeatRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return errorJson(c, 400, "BAD_REQUEST", "request failed schema validation");
    }
    // The lease is per-request in this phase, so a heartbeat only refreshes
    // when this process currently holds the lease mid-request; otherwise it
    // reports the honest state for SDK observability.
    const held = writer.writerLease.currentToken != null;
    const refreshed = held ? writer.writerLease.heartbeat() : false;
    return c.json({ runId: parsed.data.runId, leaseHeld: held, refreshed });
  });

  app.post("/v1/runs/finish", async (c) => {
    const limited = rateLimited(c, "POST /v1/runs/finish");
    if (limited) return limited;
    const gate = requireCapability(c, "runs.finish");
    if ("denied" in gate) return gate.denied;
    const parsed = RunFinishRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return errorJson(c, 400, "BAD_REQUEST", "request failed schema validation", {
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    const body = parsed.data;
    // Server computes the terminal shape: no operator-side status overrides.
    const status = body.productsRejected === 0 ? "completed" : "partial";
    if (!storeAllowed(gate.principal, body.store)) {
      return errorJson(c, 403, "AUTH_INSUFFICIENT", "token store scope does not cover this store", {
        store: body.store,
      });
    }
    try {
      const runId = withLease(() => {
        const id = ensureRunId(body.runId, body.store, body.scraperId, body.runId);
        writer.runs.finish(id, status, {
          productsSaved: body.productsSaved,
          productsRejected: body.productsRejected,
          requestsMade: body.requestsMade,
          imagesDownloaded: 0,
        });
        return id;
      });
      logger.info("run finished", { runId: body.runId, store: body.store, status });
      return c.json({ runId: body.runId, runRowId: runId, status });
    } catch (err) {
      return scrapErrorResponse(c, err, logger);
    }
  });

  app.get("/v1/me", (c) => {
    const limited = rateLimited(c, "GET /v1/me");
    if (limited) return limited;
    const outcome = tokenAuth.authenticate(c);
    if (outcome.status === "invalid") {
      return errorJson(c, 401, "AUTH_INVALID", "bearer token is unknown, expired, or revoked");
    }
    const principal = outcome.status === "ok" ? outcome.principal : anonymousPrincipal();
    return c.json({
      id: principal.id,
      label: principal.label,
      storeIds: principal.storeIds,
      capabilities: principal.capabilities,
      expiresAt: principal.expiresAt,
      createdAt: principal.createdAt,
    });
  });

  // Admin token mint/revoke (P-004 / FR-008): gated by ADMIN_TOKEN inside.
  app.route("/v1/admin/tokens", createAdminRoutes({ db: writer.db, adminToken, rateLimited }));

  app.notFound((c) => errorJson(c, 404, "NOT_FOUND", "route not found"));
  app.onError((err, c) => scrapErrorResponse(c, err, logger));

  return app;
}
