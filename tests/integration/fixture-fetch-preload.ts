/**
 * Test-only preload for the remote-writer CLI end-to-end test
 * (tests/integration/remote-writer.test.ts). Loaded into the CLI subprocess
 * via `bun --preload`, it intercepts every outbound fetch to a non-loopback
 * host so the scrape runs hermetically:
 *   - any robots.txt            -> permissive allow-all
 *   - any image-looking URL     -> a 1x1 PNG (passes the image MIME gate)
 *   - any other non-loopback URL -> the checked-in Falabella list fixture
 * Loopback (127.0.0.1 / localhost) passes through to the real fetch so the
 * RemoteWriterClient can reach the test's in-process apps/writer server.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const LIST_HTML = readFileSync(
  join(import.meta.dir, "..", "..", "apps", "ingest", "src", "scrapers", "falabella-pe", "__fixtures__", "list.html"),
  "utf8",
);

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const PNG_BYTES = new Uint8Array(Buffer.from(PNG_BASE64, "base64"));

const realFetch = globalThis.fetch;

globalThis.fetch = (async (
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const u = new URL(url);
  if (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]") {
    return realFetch(input as never, init as never);
  }
  if (u.pathname === "/robots.txt") {
    return new Response("User-agent: *\nAllow: /\n", {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  }
  if (/\.(jpe?g|png|webp|gif|avif)(\?.*)?$/i.test(u.pathname + u.search)) {
    return new Response(PNG_BYTES, {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  }
  return new Response(LIST_HTML, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}) as typeof fetch;
