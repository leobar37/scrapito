/**
 * Ripley Peru products scraper. Lists via SSR __NEXT_DATA__, optionally follows
 * product-detail pages for JSON-LD-backed fields. Reviewed & statically
 * registered — never remotely supplied.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ScrapError, type ProductInput } from "@scrapito/contracts";
import { defineScraper } from "../define-scraper.ts";
import { resolvePages } from "../pages.ts";
import {
  normalizeRipleyDataRoute,
  normalizeRipleyDetail,
  normalizeRipleyDetailNextData,
  normalizeRipleyList,
  readRipleyBuildId,
} from "./normalize.ts";

const BASE = "https://simple.ripley.com.pe";

const paramsSchema = z.object({
  category: z.string().min(1).optional(),
  search: z.string().min(1).optional(),
  urls: z.array(z.string().url()).optional(),
  pages: z
    .union([
      z.number().int().positive(),
      z.object({ from: z.number().int().positive(), to: z.number().int().positive() }),
      z.array(z.number().int().positive()),
    ])
    .optional(),
  /** Follow each product's detail page for full gallery, variants, and description. */
  detail: z.boolean().optional(),
  /** Scrape the storefront homepage once and pass its SSR payload through the
   *  list normalizer. Useful for daily homepage snapshots. */
  home: z.boolean().optional(),
});
/**
 * Ripley's `robots.txt` disallows `/search/` for `User-agent: *`, so the HTML
 * search page is off-limits — and it answers `000` to our honest crawler UA
 * anyway. The Next.js data route that backs that page carries the identical
 * `pageProps.findabilityProps.data.products` subtree and is NOT disallowed, so
 * the free-text search surface is addressed through it.
 */
const BUILD_ID_PAGE = `${BASE}/tecnologia`;

/** One listing fetch: the data route returns JSON, everything else HTML. */
interface RipleyListTarget {
  url: string;
  kind: "html" | "data";
}

function htmlTargets(params: z.infer<typeof paramsSchema>): RipleyListTarget[] {
  if (params.urls && params.urls.length > 0) {
    return params.urls.map((url) => ({ url, kind: "html" }));
  }
  if (params.home) return [{ url: `${BASE}/`, kind: "html" }];
  if (params.category) {
    const pages = resolvePages(params.pages);
    return pages.map((page) => ({ url: `${BASE}/${params.category}?page=${page}`, kind: "html" }));
  }
  return [];
}

/** Resolve the build id from an allowed page (one extra document fetch). */
async function resolveBuildId(
  ctx: Parameters<typeof ripleyProductsScraper.scrape>[0],
): Promise<string | null> {
  // `bypassCache`: this page is shared with the category crawl, and a fresh cache
  // hit answers with an empty body (only the hash is stored), which looks exactly
  // like a build id that vanished. The build id must come from a live document.
  const res = await ctx.http.fetch(BUILD_ID_PAGE, { class: "document", bypassCache: true });
  return readRipleyBuildId(res.body);
}

async function listTargets(
  ctx: Parameters<typeof ripleyProductsScraper.scrape>[0],
  params: z.infer<typeof paramsSchema>,
): Promise<RipleyListTarget[]> {
  if (!params.search) return htmlTargets(params);
  const buildId = await resolveBuildId(ctx);
  if (!buildId) {
    // Never silently ingest nothing: a missing build id is a shape change.
    throw new ScrapError("NO_NEXT_DATA", `no buildId on ${BUILD_ID_PAGE}`);
  }
  const term = encodeURIComponent(params.search);
  return resolvePages(params.pages).map((page) => ({
    url: `${BASE}/_next/data/${buildId}/search/${term}.json?page=${page}`,
    kind: "data",
  }));
}

export const ripleyProductsScraper = defineScraper({
  id: "ripley-pe-products",
  store: "ripley-pe",
  version: 1,
  match: [BASE + "/"],
  paramsSchema,
  selfCheck(): ProductInput[] {
    const dir = join(import.meta.dir, "__fixtures__");
    const listHtml = readFileSync(join(dir, "list.html"), "utf8");
    const detailHtml = readFileSync(join(dir, "detail.html"), "utf8");
    const { products } = normalizeRipleyList(listHtml);
    const detail = normalizeRipleyDetail(detailHtml, `${BASE}/laptop-hp-15-2000389084910p`);
    return detail ? [...products, detail] : products;
  },
  async scrape(ctx): Promise<{ pagesProcessed: number; productsSeen: number }> {
    const params = ctx.params;
    const targets = await listTargets(ctx, params);
    let pagesProcessed = 0;
    let productsSeen = 0;
    for (const target of targets) {
      const res = await ctx.http.fetch(target.url, { class: "document" });
      pagesProcessed++;
      if (res.notModified) continue;
      const { products, ok } =
        target.kind === "data" ? normalizeRipleyDataRoute(res.body) : normalizeRipleyList(res.body);
      if (!ok) {
        ctx.logger.warn("ripley list assertion failed", { url: target.url });
        continue;
      }
      for (const product of products) {
        productsSeen++;
        const listSnap: ProductInput = {
          ...product,
          sourceUrl: target.url,
          sourceHash: res.bodyHash ?? undefined,
        };
        if (params.detail && !ctx.budget.isExhausted()) {
          const enriched = await followDetail(ctx, listSnap);
          if (enriched) {
            ctx.save.productSnapshot(enriched);
            pagesProcessed++;
            continue;
          }
        }
        ctx.save.productSnapshot(listSnap);
      }
    }
    return { pagesProcessed, productsSeen };
  },
});

/** Fetch a product's detail page and merge its richer fields (full gallery,
 * variants, description, specs) onto the list snapshot. Returns null on any
 * failure so the caller can fall back to the list snapshot. */
async function followDetail(
  ctx: Parameters<typeof ripleyProductsScraper.scrape>[0],
  base: ProductInput,
): Promise<ProductInput | null> {
  try {
    const res = await ctx.http.fetch(base.canonicalUrl, { class: "document" });
    if (res.notModified) return null;
    const detail =
      normalizeRipleyDetailNextData(res.body, base.canonicalUrl) ??
      normalizeRipleyDetail(res.body, base.canonicalUrl);
    if (!detail) return null;
    return {
      ...base,
      description: detail.description ?? base.description ?? null,
      attributes:
        Object.keys(detail.attributes ?? {}).length > 0 ? detail.attributes : base.attributes,
      images: detail.images.length > 0 ? detail.images : base.images,
      variants: detail.variantsObserved ? detail.variants : base.variants,
      variantsObserved: detail.variantsObserved || base.variantsObserved,
      sourceUrl: base.canonicalUrl,
    };
  } catch (err) {
    ctx.logger.warn("ripley detail fetch failed", { url: base.canonicalUrl, error: String(err) });
    return null;
  }
}
