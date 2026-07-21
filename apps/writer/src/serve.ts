/**
 * Server startup with a strictly non-public bind posture (FR-013).
 *
 * The writer is NOT a public service: nginx exposes apps/web and apps/api
 * only. `resolveBindHost` refuses to bind when WRITER_HOST is unset, or when
 * it names a wildcard interface (`0.0.0.0` / `::`). There is no default —
 * the operator must opt into an explicit loopback (or allowlisted subnet)
 * address.
 */
import { openCatalogWriter, type CatalogWriter } from "@scrapito/catalog/write";
import type { Hono } from "hono";
import { createWriterApp } from "./app.ts";
import { createLogger } from "./log.ts";

const REFUSED_HOSTS: Record<string, true> = { "0.0.0.0": true, "::": true };

export interface WriterServeConfig {
  dbPath: string;
  port: number;
}

export interface WriterServeHandle {
  port: number;
  hostname: string;
  writer: CatalogWriter;
  stop(): void;
}

/** Resolve the bind host from env, refusing every non-explicit or wildcard
 * value. Throws before anything binds. */
export function resolveBindHost(env: Record<string, string | undefined>): string {
  const host = env.WRITER_HOST;
  if (host === undefined || host === "") {
    throw new Error(
      "refusing to bind: WRITER_HOST is not set; set it explicitly (e.g. WRITER_HOST=127.0.0.1) — the writer never defaults to a public interface",
    );
  }
  if (REFUSED_HOSTS[host]) {
    throw new Error(
      `refusing to bind: WRITER_HOST=${host} is a wildcard interface; the writer must bind a non-public address (e.g. 127.0.0.1)`,
    );
  }
  return host;
}

export function startWriterServer(
  config: WriterServeConfig,
  env: Record<string, string | undefined> = process.env,
): WriterServeHandle {
  const hostname = resolveBindHost(env);
  const writer = openCatalogWriter(config.dbPath, { requireMigrated: true });
  const app: Hono = createWriterApp({ writer, logger: createLogger() });
  const server = Bun.serve({ port: config.port, hostname, fetch: app.fetch });
  return {
    port: server.port,
    hostname,
    writer,
    stop: () => {
      server.stop(true);
      writer.close();
    },
  };
}
