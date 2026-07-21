/**
 * In-memory token bucket rate limiter (FR-009 / NFR-006 / D-003). One bucket
 * per (principalKey, route) tuple; capacities and windows default to the
 * api-spec.md table. No persistence — a process restart resets every bucket,
 * which is accepted by the personal-trust posture.
 */

export interface RateLimitRule {
  /** Maximum requests admitted per window. */
  capacity: number;
  /** Window length in milliseconds; the bucket refills continuously. */
  windowMs: number;
}

/** Defaults from api-spec.md / D-003. Keys are the exact mounted route ids. */
export const DEFAULT_RATE_LIMITS: Readonly<Record<string, RateLimitRule>> = {
  "POST /v1/snapshots": { capacity: 60, windowMs: 60_000 },
  "POST /v1/runs/heartbeat": { capacity: 6, windowMs: 60_000 },
  "POST /v1/runs/finish": { capacity: 6, windowMs: 60_000 },
  "GET /v1/me": { capacity: 60, windowMs: 60_000 },
  "POST /v1/admin/tokens": { capacity: 10, windowMs: 86_400_000 },
  "DELETE /v1/admin/tokens/:id": { capacity: 10, windowMs: 86_400_000 },
};

export type RateLimitVerdict = { ok: true } | { ok: false; retryAfterSec: number };

interface Bucket {
  tokens: number;
  updatedAtMs: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly limits: Readonly<Record<string, RateLimitRule>> = DEFAULT_RATE_LIMITS,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  /** Consume one token for (principal, route). Unknown routes are unlimited. */
  check(principalKey: string, route: string): RateLimitVerdict {
    const rule = this.limits[route];
    if (!rule) return { ok: true };
    const key = `${principalKey}${route}`;
    const now = this.nowMs();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: rule.capacity, updatedAtMs: now };
      this.buckets.set(key, bucket);
    }
    // Continuous refill: elapsed time buys tokens at capacity/windowMs rate.
    const refill = ((now - bucket.updatedAtMs) / rule.windowMs) * rule.capacity;
    if (refill > 0) {
      bucket.tokens = Math.min(rule.capacity, bucket.tokens + refill);
      bucket.updatedAtMs = now;
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    const waitMs = ((1 - bucket.tokens) / rule.capacity) * rule.windowMs;
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
  }
}
