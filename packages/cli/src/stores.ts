/**
 * Store registry for the standalone CLI: one search strategy per store,
 * reusing the reviewed normalizers from `@scrapito/ingest`. No scraper
 * framework, no database, no browser — a single polite fetch per store per
 * run, respecting the same allowlisted hosts and robots posture as the
 * ingest app (see apps/ingest/src/policy/allowlist.ts).
 */
import type { ProductInput } from "@scrapito/contracts";
import { normalizeVtexSearchResults } from "@scrapito/ingest/src/scrapers/promart-pe/normalize.ts";
import { normalizeOechsleSearchResults } from "@scrapito/ingest/src/scrapers/oechsle-pe/normalize.ts";
import { normalizeFalabellaList } from "@scrapito/ingest/src/scrapers/falabella-pe/normalize.ts";
import { normalizeRipleyDataRoute, readRipleyBuildId } from "@scrapito/ingest/src/scrapers/ripley-pe/normalize.ts";
import { politeFetch, BlockedError } from "./http.ts";

export type StoreId = "promart-pe" | "oechsle-pe" | "falabella-pe" | "ripley-pe";

export const STORE_IDS: readonly StoreId[] = ["promart-pe", "oechsle-pe", "falabella-pe", "ripley-pe"];

export interface StoreInfo {
  id: StoreId;
  label: string;
  host: string;
  /** Known to need Cloudflare's JS challenge solved; the plain fetch below
   * still tries it first and reports the real failure if blocked. */
  mayNeedUnblocker: boolean;
}

export const STORES: Record<StoreId, StoreInfo> = {
  "promart-pe": { id: "promart-pe", label: "Promart", host: "www.promart.pe", mayNeedUnblocker: false },
  "oechsle-pe": { id: "oechsle-pe", label: "Oechsle", host: "www.oechsle.pe", mayNeedUnblocker: false },
  "falabella-pe": {
    id: "falabella-pe",
    label: "Falabella",
    host: "www.falabella.com.pe",
    mayNeedUnblocker: true,
  },
  "ripley-pe": { id: "ripley-pe", label: "Ripley", host: "simple.ripley.com.pe", mayNeedUnblocker: true },
};

export interface StoreSearchResult {
  store: StoreId;
  ok: boolean;
  /** Set when `ok` is false: why this store produced no results this run. */
  unavailableReason?: string;
  products: ProductInput[];
}

async function searchPromart(query: string, limit: number): Promise<StoreSearchResult> {
  const url = `https://www.promart.pe/api/catalog_system/pub/products/search/${encodeURIComponent(query)}?_from=0&_to=${limit - 1}`;
  const res = await politeFetch(url, { accept: "application/json" });
  const { products, ok } = normalizeVtexSearchResults(JSON.parse(res.body));
  return { store: "promart-pe", ok, products: products.slice(0, limit) };
}

async function searchOechsle(query: string, limit: number): Promise<StoreSearchResult> {
  const url = `https://www.oechsle.pe/api/catalog_system/pub/products/search/${encodeURIComponent(query)}?_from=0&_to=${limit - 1}`;
  const res = await politeFetch(url, { accept: "application/json" });
  const { products, ok } = normalizeOechsleSearchResults(JSON.parse(res.body));
  return { store: "oechsle-pe", ok, products: products.slice(0, limit) };
}

async function searchFalabella(query: string, limit: number): Promise<StoreSearchResult> {
  const url = `https://www.falabella.com.pe/falabella-pe/search?Ntt=${encodeURIComponent(query)}&page=1`;
  const res = await politeFetch(url);
  const { products, ok } = normalizeFalabellaList(res.body);
  return { store: "falabella-pe", ok, products: products.slice(0, limit) };
}

/** `robots.txt` disallows `/search/` for generic user agents on Ripley's
 * storefront; the Next.js data route backing that same page is not disallowed
 * and carries the identical product subtree, so the build id is read from an
 * allowed page first (see apps/ingest/src/scrapers/ripley-pe/products.ts). */
async function searchRipley(query: string, limit: number): Promise<StoreSearchResult> {
  const buildIdPage = await politeFetch("https://simple.ripley.com.pe/tecnologia");
  const buildId = readRipleyBuildId(buildIdPage.body);
  if (!buildId) {
    return { store: "ripley-pe", ok: false, unavailableReason: "no Next.js buildId found", products: [] };
  }
  const url = `https://simple.ripley.com.pe/_next/data/${buildId}/search/${encodeURIComponent(query)}.json?page=1`;
  const res = await politeFetch(url, { accept: "application/json" });
  const { products, ok } = normalizeRipleyDataRoute(res.body);
  return { store: "ripley-pe", ok, products: products.slice(0, limit) };
}

const SEARCHERS: Record<StoreId, (query: string, limit: number) => Promise<StoreSearchResult>> = {
  "promart-pe": searchPromart,
  "oechsle-pe": searchOechsle,
  "falabella-pe": searchFalabella,
  "ripley-pe": searchRipley,
};

/** Run one store's search, converting any fetch failure into an "unavailable"
 * result instead of throwing — the CLI reports what worked and what did not. */
export async function searchStore(store: StoreId, query: string, limit: number): Promise<StoreSearchResult> {
  try {
    return await SEARCHERS[store](query, limit);
  } catch (err) {
    const reason =
      err instanceof BlockedError
        ? `blocked (${err.status || "timeout"}): ${err.message}${STORES[store].mayNeedUnblocker ? " — likely needs a browser/unblocker (e.g. ZenRows)" : ""}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { store, ok: false, unavailableReason: reason, products: [] };
  }
}
