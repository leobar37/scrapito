import { describe, expect, test } from "bun:test";
import type { ProductInput } from "@scrapito/contracts";
import { applyFilters, effectivePrice, toRow, type ProductRow } from "./rows.ts";

function fakeProduct(overrides: Partial<ProductInput> = {}): ProductInput {
  return {
    store: "promart-pe",
    externalId: "123",
    canonicalUrl: "https://www.promart.pe/some-product/p",
    name: "Producto de prueba",
    brand: "MarcaX",
    sponsored: false,
    attributes: {},
    categories: [],
    images: [{ url: "https://promart.vteximg.com.br/arquivos/ids/1/public", position: 0 }],
    price: { regularCents: 10000, offerCents: 7500, cardCents: null, currency: "PEN", inStock: true },
    variants: [],
    variantsObserved: false,
    ...overrides,
  } as ProductInput;
}

describe("toRow", () => {
  test("flattens a ProductInput into a display row", () => {
    const row = toRow("promart-pe", fakeProduct());
    expect(row).toEqual({
      store: "promart-pe",
      name: "Producto de prueba",
      brand: "MarcaX",
      regularPrice: 100,
      offerPrice: 75,
      inStock: true,
      imageUrl: "https://promart.vteximg.com.br/arquivos/ids/1/public",
      productUrl: "https://www.promart.pe/some-product/p",
    });
  });

  test("handles a product with no image and no brand", () => {
    const row = toRow("oechsle-pe", fakeProduct({ brand: null, images: [] }));
    expect(row.brand).toBeNull();
    expect(row.imageUrl).toBeNull();
  });
});

describe("effectivePrice", () => {
  test("prefers the offer price when present", () => {
    const row: ProductRow = {
      store: "promart-pe",
      name: "x",
      brand: null,
      regularPrice: 100,
      offerPrice: 75,
      inStock: true,
      imageUrl: null,
      productUrl: "https://www.promart.pe/x/p",
    };
    expect(effectivePrice(row)).toBe(75);
  });

  test("falls back to regular price with no offer", () => {
    const row: ProductRow = {
      store: "promart-pe",
      name: "x",
      brand: null,
      regularPrice: 100,
      offerPrice: null,
      inStock: true,
      imageUrl: null,
      productUrl: "https://www.promart.pe/x/p",
    };
    expect(effectivePrice(row)).toBe(100);
  });
});

describe("applyFilters", () => {
  const rows: ProductRow[] = [
    {
      store: "promart-pe",
      name: "barato en stock",
      brand: null,
      regularPrice: 10,
      offerPrice: null,
      inStock: true,
      imageUrl: null,
      productUrl: "https://www.promart.pe/a/p",
    },
    {
      store: "promart-pe",
      name: "caro sin stock",
      brand: null,
      regularPrice: 500,
      offerPrice: null,
      inStock: false,
      imageUrl: null,
      productUrl: "https://www.promart.pe/b/p",
    },
  ];

  test("filters out-of-stock rows", () => {
    expect(applyFilters(rows, { inStockOnly: true })).toHaveLength(1);
  });

  test("filters by min/max price", () => {
    expect(applyFilters(rows, { minPrice: 100 })).toHaveLength(1);
    expect(applyFilters(rows, { maxPrice: 50 })).toHaveLength(1);
  });
});
