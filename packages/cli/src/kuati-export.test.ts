import { describe, expect, test } from "bun:test";
import type { ProductRow } from "./rows.ts";
import { toKuatiImportBatch, toKuatiImportProduct } from "./kuati-export.ts";

function fakeRow(overrides: Partial<ProductRow> = {}): ProductRow {
  return {
    store: "promart-pe",
    name: "Caja de Regalo Decorativa",
    brand: "Orange",
    regularPrice: 109.9,
    offerPrice: 32.97,
    inStock: true,
    imageUrl: "https://promart.vteximg.com.br/arquivos/ids/1/public",
    productUrl: "https://www.promart.pe/caja-de-regalo/p",
    ...overrides,
  };
}

describe("toKuatiImportProduct", () => {
  test("applies the markup over the effective (offer) price", () => {
    const product = toKuatiImportProduct(fakeRow(), { markup: 1.4 });
    expect(product).not.toBeNull();
    expect(product?.costPrice).toBe("32.97");
    expect(product?.basePrice).toBe("46.16");
    expect(product?.unit).toBe("unidad");
  });

  test("falls back to regular price with no offer", () => {
    const product = toKuatiImportProduct(fakeRow({ offerPrice: null, regularPrice: 50 }), { markup: 2 });
    expect(product?.costPrice).toBe("50.00");
    expect(product?.basePrice).toBe("100.00");
  });

  test("includes the first image as a url source", () => {
    const product = toKuatiImportProduct(fakeRow(), { markup: 1 });
    expect(product?.images).toEqual([{ kind: "url", url: fakeRow().imageUrl as string }]);
  });

  test("omits images when the row has none", () => {
    const product = toKuatiImportProduct(fakeRow({ imageUrl: null }), { markup: 1 });
    expect(product?.images).toBeUndefined();
  });

  test("carries the source url as externalRef for traceability", () => {
    const product = toKuatiImportProduct(fakeRow(), { markup: 1 });
    expect(product?.externalRef).toEqual({ source: "scrapito", canonicalUrl: fakeRow().productUrl });
  });

  test("rejects a row with no usable price", () => {
    const product = toKuatiImportProduct(fakeRow({ offerPrice: null, regularPrice: null }), { markup: 1.4 });
    expect(product).toBeNull();
  });

  test("rejects a zero price", () => {
    const product = toKuatiImportProduct(fakeRow({ offerPrice: 0, regularPrice: 0 }), { markup: 1.4 });
    expect(product).toBeNull();
  });
});

describe("toKuatiImportBatch", () => {
  test("drops unpriced rows and keeps the rest", () => {
    const rows = [fakeRow(), fakeRow({ offerPrice: null, regularPrice: null, name: "sin precio" })];
    const batch = toKuatiImportBatch(rows, { markup: 1.4 });
    expect(batch).toHaveLength(1);
    expect(batch[0]?.name).toBe("Caja de Regalo Decorativa");
  });
});
