/**
 * Ingestion composition root. The CLI is the only entry point; there is no
 * server, no worker loop, no job queue. `openIngestWriter` opens the
 * writer-capable catalog (so the CLI can acquire the writer lease before any
 * scrape runs); `buildIngestRunner` wires policy/images/browser/runner on top
 * of an already-open writer.
 */
import {
  openCatalogWriter,
  type CatalogStore,
  type CatalogWriter,
  type CoverageStartResult,
  type RunStore,
  type SnapshotResult,
} from "@scrapito/catalog/write";
import {
  PolicyError,
  type CoverageFinishInput,
  type CoverageStartInput,
  type ProductInput,
  type RunProvenance,
  type RunStatus,
  type StoreId,
  type VariantInput,
} from "@scrapito/contracts";
import type { IngestConfig } from "../config.ts";
import { loadConfig } from "../config.ts";
import { CrawlPolicy, defaultHttpFetch, defaultImageFetch } from "../policy/crawl-policy.ts";
import { MemoryHttpCache } from "../policy/http-cache.ts";
import { ImageWorker } from "../images/image-worker.ts";
import { BrowserManager } from "../browser/browser-manager.ts";
import { noopTabStore } from "../browser/types.ts";
import { ScrapeRunner } from "./scrape-runner.ts";
import { createLogger, type Logger } from "../util/logger.ts";

export interface OpenIngestWriterResult {
  config: IngestConfig;
  writer: CatalogWriter;
  logger: Logger;
  close(): void;
}

export function openIngestWriter(
  config: IngestConfig = loadConfig(),
  options: { migrate?: boolean; requireMigrated?: boolean } = {},
): OpenIngestWriterResult {
  const logger = createLogger();
  const writer = openCatalogWriter(config.dbPath, {
    migrate: options.migrate,
    requireMigrated: options.requireMigrated ?? true,
  });
  return { config, writer, logger, close: () => writer.close() };
}

export interface IngestRunner {
  policy: CrawlPolicy;
  images: ImageWorker;
  browserManager: BrowserManager;
  runner: ScrapeRunner;
}

/** Wire policy/images/browser/runner on top of an already-open writer.
 * Requires a configured honest SCRAP_USER_AGENT. */
export function buildIngestRunner(config: IngestConfig, writer: CatalogWriter, logger: Logger): IngestRunner {
  if (!config.userAgent) {
    throw new PolicyError("SCRAP_USER_AGENT must be set to run scrapers");
  }
  const browserArgs = process.env.AGENT_BROWSER_ARGS ? undefined : ["--no-sandbox"];
  const policy = new CrawlPolicy({
    userAgent: config.userAgent,
    httpFetch: defaultHttpFetch(),
    imageFetch: defaultImageFetch(),
    cache: writer.httpCache,
    logger,
  });
  const images = new ImageWorker(policy, writer.catalog, config.storageDir, logger);
  const browserManager = new BrowserManager({
    bin: config.agentBrowserBin,
    timeoutMs: config.agentBrowserTimeoutMs,
    logger,
    tabStore: writer.tabStore,
  });
  const runner = new ScrapeRunner({
    policy,
    catalog: writer.catalog,
    runs: writer.runs,
    images,
    browserManager,
    browserArgs,
    logger,
  });
  return { policy, images, browserManager, runner };
}

export interface IngestServices extends IngestRunner {
  config: IngestConfig;
  writer: CatalogWriter;
  logger: Logger;
  close(): void;
}

/** Convenience one-shot composition (no lease control) — used by tests. CLI
 * `run`/`discover` use openIngestWriter + a WriterLease + buildIngestRunner
 * directly so the lease is held before any scrape/browser work starts. */
export function createIngestServices(
  config: IngestConfig = loadConfig(),
  options: { migrate?: boolean; requireMigrated?: boolean } = {},
): IngestServices {
  const opened = openIngestWriter(config, options);
  const built = buildIngestRunner(opened.config, opened.writer, opened.logger);
  return { ...opened, ...built };
}

// ---------------------------------------------------------------------------
// Remote writer mode (FR-014 / P-005)
//
// `--remote-writer <url>` replaces the local SQLite write path with the
// apps/writer HTTP fan-in. No local database is opened in this mode: the
// HTTP cache falls back to memory, the tab registry to the noop store, and
// image download is skipped (the ImageWorker needs the local catalog DB).
// ---------------------------------------------------------------------------

/** Error surfaced by the remote writer. `code` is the server's unified
 * error envelope code (AUTH_INVALID, CONTENT_HASH_MISMATCH, WRITER_LOCKED,
 * RATE_LIMITED, ...) so the CLI can exit with the same code an operator
 * would see from the HTTP API directly. */
export class RemoteWriterError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "RemoteWriterError";
  }
}

export interface RemoteWriterClientOptions {
  /** Base URL of apps/writer, e.g. http://127.0.0.1:3210 (no trailing slash needed). */
  baseUrl: string;
  /** Bearer token minted via POST /v1/admin/tokens. */
  token: string;
  store: StoreId;
  scraperId: string;
  /** Caller-supplied idempotency hint recorded in scraper_runs.invocation_id. */
  runId: string;
  invocationId: string;
  /** Test seam; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export interface RemoteSnapshotFailure {
  externalId: string;
  code: string;
  message: string;
}

export interface RemoteFlushSummary {
  /** Products accepted by the server (HTTP 200). */
  saved: number;
  /** Products the server reported as newly created. */
  created: number;
  /** Wall-clock time spent POSTing snapshots, in ms. */
  writerDurationMs: number;
  failed: RemoteSnapshotFailure[];
}

export interface RemoteRunFinish {
  runId: string;
  runRowId: number;
  status: string;
}

/**
 * RemoteWriterClient — HTTP mirror of the local openIngestWriter lease
 * lifecycle (api-spec.md v1):
 *
 *   acquire()   → GET  /v1/me              validates the bearer token and
 *                                          connectivity up front, the same
 *                                          way WriterLease.acquire() fails
 *                                          fast before any scrape work.
 *   heartbeat() → POST /v1/runs/heartbeat  observability heartbeat for the
 *                                          caller-supplied runId.
 *   release()   → POST /v1/runs/finish     records the finished batch; the
 *                                          server computes the terminal
 *                                          run status.
 *
 * Between acquire and release, productSnapshot() buffers validated products
 * and flush() pushes them sequentially — one POST /v1/snapshots per product,
 * exactly as api-spec.md prescribes ("Multiple products = multiple requests").
 * There is deliberately no client-side retry loop (NFR-002): a failed POST
 * is recorded in the flush summary and the operator re-runs the invocation.
 *
 * The buffering exists because ScrapeContext.save.productSnapshot is
 * synchronous while HTTP is not; the optimistic SnapshotResult returned here
 * is reconciled with the server's real results during flush() before the CLI
 * prints its result JSON.
 */
export class RemoteWriterClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly store: StoreId;
  private readonly scraperId: string;
  private readonly runId: string;
  private readonly invocationId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pending: { product: ProductInput; capturedAt: string }[] = [];

  constructor(options: RemoteWriterClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.store = options.store;
    this.scraperId = options.scraperId;
    this.runId = options.runId;
    this.invocationId = options.invocationId;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new RemoteWriterError(
        "WRITER_UNREACHABLE",
        `cannot reach remote writer at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
        0,
      );
    }
    const text = await res.text();
    let json: unknown = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new RemoteWriterError("WRITER_BAD_RESPONSE", `non-JSON response from ${path}`, res.status);
      }
    }
    if (!res.ok) {
      const envelope = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
      throw new RemoteWriterError(
        envelope?.code ?? `HTTP_${res.status}`,
        envelope?.message ?? `remote writer returned ${res.status}`,
        res.status,
        envelope?.details,
      );
    }
    return json as T;
  }

  /** Lease-lifecycle step 1: validate token + reachability before scraping. */
  async acquire(): Promise<void> {
    await this.request("GET", "/v1/me");
  }

  /** Lease-lifecycle step 2: heartbeat for the caller-supplied runId. */
  async heartbeat(): Promise<void> {
    await this.request("POST", "/v1/runs/heartbeat", { runId: this.runId });
  }

  /** Lease-lifecycle step 3: record the finished batch server-side. */
  async release(stats: { productsSaved: number; productsRejected: number; requestsMade: number }): Promise<RemoteRunFinish> {
    return this.request<RemoteRunFinish>("POST", "/v1/runs/finish", {
      runId: this.runId,
      store: this.store,
      scraperId: this.scraperId,
      productsSaved: stats.productsSaved,
      productsRejected: stats.productsRejected,
      requestsMade: stats.requestsMade,
      finishedAt: new Date().toISOString(),
    });
  }

  /** CatalogStore.productSnapshot-shaped synchronous buffer. The runner calls
   * this exactly like the local store; the real write happens in flush(). */
  productSnapshot(
    _runId: number,
    store: StoreId,
    input: ProductInput,
    variants: readonly VariantInput[],
    _options: { coverageId?: number } = {},
  ): SnapshotResult {
    if (store !== this.store) {
      throw new PolicyError("cross-store write rejected", { expected: this.store, got: store });
    }
    this.pending.push({ product: input, capturedAt: new Date().toISOString() });
    return {
      productId: 0,
      created: true,
      priceInserted: true,
      priceObservationId: 0,
      sightingId: null,
      sightingInserted: true,
      variantsUpserted: variants.length,
      variantsDeactivated: 0,
      imageTargetsLinked: 0,
    };
  }

  /** Push every buffered product, one POST /v1/snapshots each, sequentially
   * (single-writer politeness; no parallelism, no retry per NFR-002). */
  async flush(): Promise<RemoteFlushSummary> {
    const started = performance.now();
    const summary: RemoteFlushSummary = { saved: 0, created: 0, writerDurationMs: 0, failed: [] };
    for (const { product, capturedAt } of this.pending) {
      try {
        const body = await this.request<{ created?: boolean }>("POST", "/v1/snapshots", {
          store: this.store,
          runId: this.runId,
          scraperId: this.scraperId,
          invocationId: this.invocationId,
          coverageId: null,
          capturedAt,
          product,
        });
        summary.saved++;
        if (body.created === true) summary.created++;
      } catch (err) {
        summary.failed.push({
          externalId: product.externalId,
          code: err instanceof RemoteWriterError ? err.code : "WRITER_UNREACHABLE",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    summary.writerDurationMs = Math.ceil(performance.now() - started);
    return summary;
  }

  get pendingCount(): number {
    return this.pending.length;
  }
}

/** In-memory RunStore stand-in for remote mode. The authoritative run record
 * lives on the writer host (created via ensureRunId + runs/finish); this shim
 * only satisfies the ScrapeRunner's synchronous bookkeeping calls and keeps
 * the run events observable to the operator via the CLI logger. */
export class RemoteRunStore {
  private runSeq = 0;
  private coverageSeq = 0;
  readonly events: { runId: number; level: string; message: string; data?: unknown }[] = [];

  start(_scraperId: string, _store: StoreId, _provenance?: Partial<RunProvenance>): number {
    return ++this.runSeq;
  }

  startCoverage(_runId: number, _input: CoverageStartInput): CoverageStartResult {
    return { coverageId: ++this.coverageSeq, targetId: 0 };
  }

  finishCoverage(
    _coverageId: number,
    _input: CoverageFinishInput,
  ): { membershipsMissed: number; membershipsInactivated: number } {
    return { membershipsMissed: 0, membershipsInactivated: 0 };
  }

  finish(
    _runId: number,
    _status: RunStatus,
    _fields: {
      productsSaved: number;
      productsRejected: number;
      requestsMade: number;
      imagesDownloaded: number;
      lastError?: string | null;
    },
  ): void {}

  event(runId: number, level: string, message: string, data?: unknown): void {
    this.events.push({ runId, level, message, data });
  }

  failStaleRunning(_reason?: string): number {
    return 0;
  }
}

export interface RemoteIngestWriterResult {
  config: IngestConfig;
  client: RemoteWriterClient;
  runs: RemoteRunStore;
  logger: Logger;
}

/** Open the remote writer side of a run: no SQLite, no WriterLease row — the
 * lease lives on the writer host and is acquired per POST /v1/snapshots. */
export function openRemoteIngestWriter(
  config: IngestConfig,
  options: Omit<RemoteWriterClientOptions, "fetchImpl">,
): RemoteIngestWriterResult {
  const logger = createLogger();
  const client = new RemoteWriterClient(options);
  const runs = new RemoteRunStore();
  return { config, client, runs, logger };
}

export interface RemoteIngestRunner {
  policy: CrawlPolicy;
  browserManager: BrowserManager;
  runner: ScrapeRunner;
}

/** Wire policy/browser/runner on top of a RemoteWriterClient. Mirrors
 * buildIngestRunner but with an in-memory HTTP cache, the noop tab registry,
 * and no ImageWorker (image persistence needs the local catalog DB, which
 * remote mode never opens). */
export function buildRemoteIngestRunner(
  config: IngestConfig,
  client: RemoteWriterClient,
  runs: RemoteRunStore,
  logger: Logger,
): RemoteIngestRunner {
  if (!config.userAgent) {
    throw new PolicyError("SCRAP_USER_AGENT must be set to run scrapers");
  }
  const browserArgs = process.env.AGENT_BROWSER_ARGS ? undefined : ["--no-sandbox"];
  const policy = new CrawlPolicy({
    userAgent: config.userAgent,
    httpFetch: defaultHttpFetch(),
    imageFetch: defaultImageFetch(),
    cache: new MemoryHttpCache(),
    logger,
  });
  const browserManager = new BrowserManager({
    bin: config.agentBrowserBin,
    timeoutMs: config.agentBrowserTimeoutMs,
    logger,
    tabStore: noopTabStore,
  });
  const runner = new ScrapeRunner({
    policy,
    catalog: client as unknown as CatalogStore,
    runs: runs as unknown as RunStore,
    browserManager,
    browserArgs,
    logger,
  });
  return { policy, browserManager, runner };
}
