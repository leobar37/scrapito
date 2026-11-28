/**
 * Maps a scraped `ProductRow` to Kuati's `AgentCatalogImportProductInput`
 * shape (apps/avileo/shared/src/agent-contracts/schemas.ts in the Elena Tech
 * monorepo). Only the fields that shape requires/accepts are emitted: a
 * `.strict()` object on the Kuati side rejects anything extra.
 */
import type { ProductRow } from "./rows.ts";
import { effectivePrice } from "./rows.ts";

/** Mirrors `AgentCatalogImportProductInput` (unit price as a decimal string,
 * image as a `{ kind: "url", url }` source, no identifiers — this is a NEW
 * product draft, never a match against an existing Kuati product). */
export interface KuatiImportProduct {
  name: string;
  unit: "unidad";
  basePrice: string;
  costPrice: string;
  isActive: boolean;
  description?: string;
  images?: { kind: "url"; url: string }[];
  externalRef: { source: "scrapito"; canonicalUrl: string };
}

export interface KuatiExportOptions {
  /** Resale markup over the scraped price, e.g. 1.4 for a 40% margin. */
  markup: number;
}

/** Row → Kuati draft. Returns `null` for a row with no usable price: Kuati's
 * `nonNegativeDecimalStringSchema` requires a value and zero is not a real
 * cost basis to resell from. */
export function toKuatiImportProduct(row: ProductRow, options: KuatiExportOptions): KuatiImportProduct | null {
  const costSoles = effectivePrice(row);
  if (costSoles == null || costSoles <= 0) return null;
  const basePrice = (costSoles * options.markup).toFixed(2);
  const costPrice = costSoles.toFixed(2);
  return {
    name: row.name.slice(0, 255),
    unit: "unidad",
    basePrice,
    costPrice,
    isActive: true,
    description: row.brand ? `Marca: ${row.brand}. Importado desde ${row.store} (scrapito).` : undefined,
    images: row.imageUrl ? [{ kind: "url", url: row.imageUrl }] : undefined,
    externalRef: { source: "scrapito", canonicalUrl: row.productUrl },
  };
}

export function toKuatiImportBatch(rows: ProductRow[], options: KuatiExportOptions): KuatiImportProduct[] {
  const out: KuatiImportProduct[] = [];
  for (const row of rows) {
    const product = toKuatiImportProduct(row, options);
    if (product) out.push(product);
  }
  return out;
}
