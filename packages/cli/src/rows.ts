import type { ProductInput } from "@scrapito/contracts";
import type { StoreId } from "./stores.ts";
import { centsToSoles } from "./money.ts";

/** Flattened, display-ready view of one scraped `ProductInput`. */
export interface ProductRow {
  store: StoreId;
  name: string;
  brand: string | null;
  regularPrice: number | null;
  offerPrice: number | null;
  inStock: boolean;
  imageUrl: string | null;
  productUrl: string;
}

export function toRow(store: StoreId, product: ProductInput): ProductRow {
  return {
    store,
    name: product.name,
    brand: product.brand ?? null,
    regularPrice: centsToSoles(product.price.regularCents),
    offerPrice: centsToSoles(product.price.offerCents),
    inStock: product.price.inStock,
    imageUrl: product.images[0]?.url ?? null,
    productUrl: product.canonicalUrl,
  };
}

export interface RowFilters {
  minPrice?: number;
  maxPrice?: number;
  inStockOnly?: boolean;
}

/** The price actually charged for a row: offer when present, else regular. */
export function effectivePrice(row: ProductRow): number | null {
  return row.offerPrice ?? row.regularPrice;
}

export function applyFilters(rows: ProductRow[], filters: RowFilters): ProductRow[] {
  return rows.filter((row) => {
    if (filters.inStockOnly && !row.inStock) return false;
    const price = effectivePrice(row);
    if (filters.minPrice != null && (price == null || price < filters.minPrice)) return false;
    if (filters.maxPrice != null && (price == null || price > filters.maxPrice)) return false;
    return true;
  });
}
