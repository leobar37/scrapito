#!/usr/bin/env bun
/**
 * `scrapito` — on-demand Peru storefront search for product/price/image
 * research. No Postgres, no Redis, no API server: every command is one
 * process doing a handful of polite HTTP requests and printing the result.
 */
import { writeFileSync } from "node:fs";
import { Command } from "commander";
import { searchStores, parseStoreList, allStoreIds } from "./search.ts";
import { applyFilters, effectivePrice, type ProductRow } from "./rows.ts";
import { formatPEN } from "./money.ts";
import { renderTable } from "./table.ts";
import { downloadImages } from "./images.ts";
import { toKuatiImportBatch } from "./kuati-export.ts";
import { STORES, STORE_IDS } from "./stores.ts";

const program = new Command();
program.name("scrapito").description("On-demand Peru storefront search for product research.");

function printUnavailable(outcomes: { store: string; ok: boolean; unavailableReason?: string }[]): void {
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      console.error(`[scrapito] ${outcome.store}: unavailable — ${outcome.unavailableReason ?? "no results"}`);
    }
  }
}

async function runSearch(
  query: string,
  opts: { stores?: string; limit: string; minPrice?: string; maxPrice?: string; inStock?: boolean },
): Promise<ProductRow[]> {
  const stores = parseStoreList(opts.stores);
  const limit = Number(opts.limit);
  const outcomes = await searchStores(stores, query, limit);
  printUnavailable(outcomes);
  const rows = outcomes.flatMap((o) => o.rows);
  return applyFilters(rows, {
    minPrice: opts.minPrice ? Number(opts.minPrice) : undefined,
    maxPrice: opts.maxPrice ? Number(opts.maxPrice) : undefined,
    inStockOnly: opts.inStock,
  });
}

program
  .command("search <query>")
  .description("Search products across stores")
  .option("--stores <list>", `comma-separated store ids (${allStoreIds().join(",")})`)
  .option("--limit <n>", "max results per store", "10")
  .option("--json", "print raw JSON instead of a table")
  .option("--min-price <soles>", "filter out results cheaper than this")
  .option("--max-price <soles>", "filter out results pricier than this")
  .option("--in-stock", "only in-stock results")
  .action(async (query: string, opts) => {
    const rows = await runSearch(query, opts);
    if (opts.json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    console.log(
      renderTable(
        ["store", "name", "regular", "offer", "stock", "url"],
        rows.map((r) => [
          STORES[r.store].label,
          r.name.slice(0, 50),
          formatPEN(r.regularPrice != null ? r.regularPrice * 100 : null),
          formatPEN(r.offerPrice != null ? r.offerPrice * 100 : null),
          r.inStock ? "yes" : "no",
          r.productUrl,
        ]),
      ),
    );
  });

program
  .command("compare <query>")
  .description("Group results by store and highlight the cheapest")
  .option("--stores <list>", `comma-separated store ids (${allStoreIds().join(",")})`)
  .option("--limit <n>", "max results per store", "10")
  .action(async (query: string, opts) => {
    const rows = await runSearch(query, { ...opts, inStock: false });
    if (rows.length === 0) {
      console.log("No results.");
      return;
    }
    const byStore = new Map<string, ProductRow[]>();
    for (const row of rows) {
      const list = byStore.get(row.store) ?? [];
      list.push(row);
      byStore.set(row.store, list);
    }
    for (const [store, storeRows] of byStore) {
      console.log(`\n${STORES[store as keyof typeof STORES].label} (${storeRows.length} resultados)`);
      for (const row of storeRows.slice(0, 5)) {
        console.log(`  ${formatPEN((effectivePrice(row) ?? 0) * 100).padEnd(12)} ${row.name.slice(0, 60)}`);
      }
    }
    const cheapest = rows.reduce((best, row) => {
      const price = effectivePrice(row);
      if (price == null) return best;
      const bestPrice = best ? effectivePrice(best) : null;
      return !best || bestPrice == null || price < bestPrice ? row : best;
    }, null as ProductRow | null);
    if (cheapest) {
      console.log(
        `\nMás barato: ${STORES[cheapest.store].label} — ${formatPEN((effectivePrice(cheapest) ?? 0) * 100)} — ${cheapest.name.slice(0, 60)}`,
      );
    }
  });

program
  .command("images <query>")
  .description("Download the first image per product")
  .requiredOption("--out <dir>", "output directory")
  .option("--stores <list>", `comma-separated store ids (${allStoreIds().join(",")})`)
  .option("--limit <n>", "max images to download", "10")
  .action(async (query: string, opts: { out: string; stores?: string; limit: string }) => {
    const rows = await runSearch(query, { stores: opts.stores, limit: opts.limit });
    const result = await downloadImages(rows, opts.out, Number(opts.limit));
    console.log(`Descargadas ${result.downloaded}/${result.requested} imágenes en ${opts.out}`);
    for (const failure of result.failed) {
      console.error(`  falló: ${failure.row.name.slice(0, 40)} — ${failure.error}`);
    }
  });

program
  .command("export <target> <query>")
  .description("Export search results to another system's import shape (target: kuati)")
  .requiredOption("--out <file>", "output JSON file")
  .option("--markup <factor>", "resale markup over scraped price", "1.4")
  .option("--stores <list>", `comma-separated store ids (${allStoreIds().join(",")})`)
  .option("--limit <n>", "max results per store", "10")
  .action(async (target: string, query: string, opts: { out: string; markup: string; stores?: string; limit: string }) => {
    if (target !== "kuati") {
      console.error(`unknown export target: ${target} (only "kuati" is supported)`);
      process.exitCode = 1;
      return;
    }
    const rows = await runSearch(query, { stores: opts.stores, limit: opts.limit });
    const products = toKuatiImportBatch(rows, { markup: Number(opts.markup) });
    writeFileSync(opts.out, JSON.stringify({ source: "scrapito", products }, null, 2));
    console.log(`Escrito ${products.length} producto(s) (de ${rows.length} resultado(s)) en ${opts.out}`);
  });

program
  .command("stores")
  .description("List available stores and their status")
  .action(() => {
    console.log(
      renderTable(
        ["id", "nombre", "host", "nota"],
        STORE_IDS.map((id) => [
          id,
          STORES[id].label,
          STORES[id].host,
          STORES[id].mayNeedUnblocker ? "puede requerir browser/unblocker bajo bloqueo" : "directo",
        ]),
      ),
    );
  });

await program.parseAsync(process.argv);
