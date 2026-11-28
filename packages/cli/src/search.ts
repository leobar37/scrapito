import { searchStore, STORE_IDS, type StoreId } from "./stores.ts";
import { toRow, type ProductRow } from "./rows.ts";

export interface SearchOutcome {
  store: StoreId;
  ok: boolean;
  unavailableReason?: string;
  rows: ProductRow[];
}

/** Sequential, one-store-at-a-time search: keeps the per-host pacing in
 * `http.ts` meaningful and avoids hitting four storefronts concurrently from
 * one process for what is meant to be a low-volume, on-demand lookup. */
export async function searchStores(stores: StoreId[], query: string, limit: number): Promise<SearchOutcome[]> {
  const outcomes: SearchOutcome[] = [];
  for (const store of stores) {
    const result = await searchStore(store, query, limit);
    outcomes.push({
      store,
      ok: result.ok,
      unavailableReason: result.unavailableReason,
      rows: result.products.map((product) => toRow(store, product)),
    });
  }
  return outcomes;
}

export function allStoreIds(): StoreId[] {
  return [...STORE_IDS];
}

export function parseStoreList(raw: string | undefined): StoreId[] {
  if (!raw) return allStoreIds();
  const requested = raw.split(",").map((s) => s.trim());
  const valid = new Set(STORE_IDS as readonly string[]);
  const unknown = requested.filter((s) => !valid.has(s));
  if (unknown.length > 0) {
    throw new Error(`unknown store(s): ${unknown.join(", ")} (expected one of ${STORE_IDS.join(", ")})`);
  }
  return requested as StoreId[];
}
