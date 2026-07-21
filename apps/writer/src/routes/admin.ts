/**
 * Admin token mint/revoke RPC (FR-008 / FR-016 / D-003).
 *
 * Mounted at /v1/admin/tokens by app.ts. Admin power is gated by the
 * operator-held ADMIN_TOKEN env value presented as `X-Admin-Token` (or
 * `Authorization: Admin <token>`) and compared in constant time — a bearer
 * SDK token can NEVER mint or revoke tokens, by design (FR-016). Minted
 * tokens are 32-byte random base64url strings; only their SHA-256 digest is
 * persisted (NFR-004) and the plaintext is returned exactly once in the
 * mint response. Revocation is a hard DELETE and returns 204 with no body,
 * leaking nothing about the deleted row.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { Context } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { StoreIdSchema } from "@scrapito/contracts";
import { constantTimeEqual, parseBearerToken, sha256Hex } from "../auth.ts";

export interface AdminRouteOptions {
  db: Database;
  /** Operator-held ADMIN_TOKEN; undefined closes the admin surface. */
  adminToken: string | undefined;
  /** Shared rate-limit gate from app.ts; keyed per (principal, route). */
  rateLimited: (c: Context, route: string) => Response | null;
}

const MintRequestSchema = z.object({
  label: z.string().min(1),
  storeIds: z.array(StoreIdSchema).default([]),
  capabilities: z
    .array(z.enum(["snapshots.write", "runs.heartbeat", "runs.finish", "tokens.read"]))
    .default([]),
  expiresAt: z.string().datetime().nullable().optional(),
});

function errorJson(c: Context, status: number, code: string, message: string): Response {
  return c.json({ error: { code, message } }, status as StatusCode);
}

/** Extract the admin credential from `X-Admin-Token` or the
 * `Authorization: Admin <token>` scheme (D-003 allows both). */
function presentedAdminToken(c: Context): string | null {
  const header = c.req.header("X-Admin-Token");
  if (header != null && header !== "") return header;
  const auth = c.req.header("Authorization");
  if (auth == null) return null;
  const parts = auth.trim().split(/\s+/);
  if (parts.length === 2 && parts[0]!.toLowerCase() === "admin" && parts[1] !== "") return parts[1]!;
  return null;
}

/** The admin gate. Returns null when the request may proceed. */
function adminAuthError(c: Context, adminToken: string | undefined): Response | null {
  const presented = presentedAdminToken(c);
  if (presented === null) {
    // A bearer SDK token presented to an admin route is authenticated but
    // never authorized to admin (FR-016); anything else is unauthenticated.
    if (parseBearerToken(c.req.header("Authorization")).kind === "token") {
      return errorJson(c, 403, "AUTH_INSUFFICIENT", "bearer tokens cannot mint or revoke tokens");
    }
    return errorJson(c, 401, "AUTH_MISSING", "X-Admin-Token header required");
  }
  if (adminToken === undefined || !constantTimeEqual(presented, adminToken)) {
    return errorJson(c, 401, "AUTH_INVALID", "admin token rejected");
  }
  return null;
}

export function createAdminRoutes(options: AdminRouteOptions): Hono {
  const app = new Hono();

  app.post("/", async (c) => {
    const limited = options.rateLimited(c, "POST /v1/admin/tokens");
    if (limited) return limited;
    const denied = adminAuthError(c, options.adminToken);
    if (denied) return denied;

    const parsed = MintRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return errorJson(c, 400, "BAD_REQUEST", "request failed schema validation");
    }
    const body = parsed.data;

    // 32 bytes → 43-char base64url without padding (D-003 token format).
    const token = randomBytes(32).toString("base64url");
    const digest = sha256Hex(token);
    const createdAt = new Date().toISOString();
    const result = options.db
      .query(
        `INSERT INTO writer_tokens (label, sha256, sha256_prefix, store_ids_json, capabilities_json, expires_at, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        body.label,
        digest,
        digest.slice(0, 8),
        JSON.stringify(body.storeIds),
        JSON.stringify(body.capabilities),
        body.expiresAt ?? null,
        createdAt,
      );

    // The plaintext token appears in this response exactly once and is never
    // recoverable afterwards (NFR-004).
    return c.json({
      id: Number(result.lastInsertRowid),
      label: body.label,
      storeIds: body.storeIds,
      capabilities: body.capabilities,
      expiresAt: body.expiresAt ?? null,
      createdAt,
      token,
    });
  });

  app.delete("/:id", (c) => {
    const limited = options.rateLimited(c, "DELETE /v1/admin/tokens/:id");
    if (limited) return limited;
    const denied = adminAuthError(c, options.adminToken);
    if (denied) return denied;

    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return errorJson(c, 400, "BAD_REQUEST", "id must be a positive integer");
    }
    // Idempotent hard delete (D-003): unknown ids also return 204, and the
    // response carries no property of the deleted row.
    options.db.query("DELETE FROM writer_tokens WHERE id = ?").run(id);
    return new Response(null, { status: 204 });
  });

  return app;
}
