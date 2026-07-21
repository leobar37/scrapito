/**
 * Bearer-token authentication (D-003 / FR-008 / NFR-004).
 *
 * Tokens are 32-byte random base64url strings (43 chars, no padding). Only
 * the SHA-256 hex digest is persisted in `writer_tokens` — the plaintext is
 * returned exactly once at mint time (see routes/admin.ts). Authentication
 * narrows candidates via the indexed `sha256_prefix` (first 8 hex chars) and
 * then constant-time compares the full digest, so a wrong token never leaks
 * timing on the full hash and never scans the table.
 *
 * Requests without an `Authorization` header stay anonymous: the P-003
 * posture keeps bound routes open to the local operator, and the anonymous
 * principal carries every capability. A *presented* bearer token must
 * validate — unknown, malformed, expired, or revoked credentials are
 * rejected with 401 AUTH_INVALID rather than silently downgraded.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { Database } from "bun:sqlite";

export interface Principal {
  /** writer_tokens.id — null for the anonymous principal. */
  id: number | null;
  label: string;
  /** Empty array = no per-store restriction. */
  storeIds: string[];
  capabilities: string[];
  expiresAt: string | null;
  createdAt: string | null;
}

/** Capabilities a token may carry (D-003). `tokens.read` is reserved for a
 * future admin read surface; no route consumes it yet. */
export const TOKEN_CAPABILITIES = [
  "snapshots.write",
  "runs.heartbeat",
  "runs.finish",
  "tokens.read",
] as const;
export type TokenCapability = (typeof TOKEN_CAPABILITIES)[number];

/** Capability required per mounted route (D-003 capability matrix). */
export const ROUTE_CAPABILITIES: Readonly<Record<string, TokenCapability>> = {
  "POST /v1/snapshots": "snapshots.write",
  "POST /v1/runs/heartbeat": "runs.heartbeat",
  "POST /v1/runs/finish": "runs.finish",
};

export type BearerParse =
  | { kind: "none" }
  | { kind: "token"; token: string }
  | { kind: "malformed" };

/** Parse an `Authorization` header. Only the `Bearer` scheme is accepted;
 * anything else present in the header is malformed (fail closed). */
export function parseBearerToken(header: string | null | undefined): BearerParse {
  if (header == null || header.trim() === "") return { kind: "none" };
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]!.toLowerCase() !== "bearer" || parts[1] === "") {
    return { kind: "malformed" };
  }
  return { kind: "token", token: parts[1]! };
}

/** SHA-256 hex digest of a token string (UTF-8 bytes of the base64url form). */
export function sha256Hex(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Constant-time string compare. Both sides are hashed first so the compare
 * cost is independent of input length and content position; timingSafeEqual
 * then runs over fixed 32-byte digests. Used for the full token-hash compare
 * and the ADMIN_TOKEN env compare (FR-008 / D-003). */
export function constantTimeEqual(a: string, b: string): boolean {
  const da = new Uint8Array(createHash("sha256").update(a, "utf8").digest());
  const db = new Uint8Array(createHash("sha256").update(b, "utf8").digest());
  return timingSafeEqual(da, db);
}

export type AuthOutcome =
  /** No Authorization header — the caller substitutes anonymousPrincipal(). */
  | { status: "anonymous" }
  | { status: "ok"; principal: Principal }
  /** Presented credentials rejected: malformed header, unknown/revoked
   * token, or expired token. All surface as 401 AUTH_INVALID. */
  | { status: "invalid" };

interface WriterTokenRow {
  id: number;
  label: string;
  sha256: string;
  sha256_prefix: string;
  store_ids_json: string;
  capabilities_json: string;
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
}

/** Authenticates bearer tokens against `writer_tokens`. Prepared statements
 * are bound once; the prefix lookup uses idx_writer_tokens_prefix. */
export class TokenAuthenticator {
  private readonly selectByPrefix;
  private readonly touchLastUsed;

  constructor(
    db: Database,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.selectByPrefix = db.query<WriterTokenRow, [string]>(
      "SELECT id, label, sha256, sha256_prefix, store_ids_json, capabilities_json, expires_at, created_at, last_used_at FROM writer_tokens WHERE sha256_prefix = ?",
    );
    this.touchLastUsed = db.query<unknown, [string, number]>(
      "UPDATE writer_tokens SET last_used_at = ? WHERE id = ?",
    );
  }

  /** Authenticate a request's Authorization header. */
  authenticate(c: Context): AuthOutcome {
    const parsed = parseBearerToken(c.req.header("Authorization"));
    if (parsed.kind === "none") return { status: "anonymous" };
    if (parsed.kind === "malformed") return { status: "invalid" };
    return this.authenticateToken(parsed.token);
  }

  /** Authenticate a raw bearer token string against the stored digests. */
  authenticateToken(token: string): AuthOutcome {
    const digest = sha256Hex(token);
    const candidates = this.selectByPrefix.all(digest.slice(0, 8));
    const row = candidates.find((candidate) => constantTimeEqual(candidate.sha256, digest));
    if (!row) return { status: "invalid" };
    if (row.expires_at !== null) {
      const expiresMs = Date.parse(row.expires_at);
      if (Number.isNaN(expiresMs) || expiresMs <= this.nowMs()) return { status: "invalid" };
    }
    this.touchLastUsed.run(new Date(this.nowMs()).toISOString(), row.id);
    return {
      status: "ok",
      principal: {
        id: row.id,
        label: row.label,
        storeIds: JSON.parse(row.store_ids_json) as string[],
        capabilities: JSON.parse(row.capabilities_json) as string[],
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      },
    };
  }
}

/** Capability gate (D-003): the route's capability must be materialized in
 * the token's capabilities_json. */
export function hasCapability(principal: Principal, capability: TokenCapability): boolean {
  return principal.capabilities.includes(capability);
}

/** Store-scope gate (D-003): an empty storeIds list means unrestricted;
 * otherwise the payload store must be listed. */
export function storeAllowed(principal: Principal, store: string): boolean {
  return principal.storeIds.length === 0 || principal.storeIds.includes(store);
}

/** Principal used when no bearer credentials are presented. */
export function anonymousPrincipal(): Principal {
  return {
    id: null,
    label: "anonymous",
    storeIds: [],
    capabilities: ["snapshots.write", "runs.heartbeat", "runs.finish"],
    expiresAt: null,
    createdAt: null,
  };
}

/** Rate-limit identity for a principal: `token:<id>` for authenticated
 * tokens; a fixed bucket for the anonymous principal. */
export function principalRateLimitKey(principal: Principal | null): string {
  return principal?.id != null ? `token:${principal.id}` : "anon";
}
