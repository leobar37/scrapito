/**
 * Minimal polite HTTP client for the standalone CLI: one request at a time per
 * host, a fixed inter-request delay, a timeout, and Cloudflare/challenge
 * detection shared with the ingest app's crawl policy. No cache, no queue, no
 * persistence — every `scrapito` invocation is a single on-demand run.
 */
import { isChallengeBody } from "@scrapito/ingest/src/policy/crawl-policy.ts";

export const USER_AGENT = "scrapito-cli/1.0 (+https://github.com/leobar37/scrapito; on-demand, low-volume)";

const DEFAULT_TIMEOUT_MS = 20_000;
/** Minimum delay between two requests to the SAME host. */
const MIN_HOST_GAP_MS = 1_200;

const lastRequestAtByHost = new Map<string, number>();

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

export class BlockedError extends Error {
  constructor(
    public readonly url: string,
    public readonly status: number,
    reason: string,
  ) {
    super(reason);
    this.name = "BlockedError";
  }
}

async function pace(host: string): Promise<void> {
  const last = lastRequestAtByHost.get(host);
  const now = Date.now();
  if (last != null) {
    const wait = MIN_HOST_GAP_MS - (now - last);
    if (wait > 0) await sleep(wait);
  }
  lastRequestAtByHost.set(host, Date.now());
}

export interface PoliteFetchOptions {
  accept?: string;
  timeoutMs?: number;
}

export interface PoliteResponse {
  status: number;
  body: string;
}

/** Fetch `url` with pacing, a UA, a timeout, and a challenge check. Throws
 * `BlockedError` on a non-2xx status or a detected bot-protection challenge
 * page, so callers can mark the store unavailable for this run instead of
 * returning a misleading empty result. */
export async function politeFetch(url: string, options: PoliteFetchOptions = {}): Promise<PoliteResponse> {
  const host = new URL(url).hostname;
  await pace(host);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept: options.accept ?? "text/html,application/json" },
      signal: controller.signal,
    });
    const body = await res.text();
    if (isChallengeBody(res.status, body)) {
      throw new BlockedError(url, res.status, "bot-protection challenge detected");
    }
    if (res.status < 200 || res.status >= 300) {
      throw new BlockedError(url, res.status, `unexpected status ${res.status}`);
    }
    return { status: res.status, body };
  } catch (err) {
    if (err instanceof BlockedError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new BlockedError(url, 0, "request timed out");
    }
    throw new BlockedError(url, 0, err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timeout);
  }
}
