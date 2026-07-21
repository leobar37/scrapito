import { describe, expect, test } from "bun:test";
import { computeContentIdentityHashV1, CONTENT_IDENTITY_HASH_VERSION } from "./content-hash.ts";
import type { ProductInput } from "./schemas.ts";

const baseProduct: ProductInput = {
  store: "ripley-pe",
  externalId: "MLM-12345",
  canonicalUrl: "https://simple.ripley.com.pe/tv-samsung-55?utm_source=x&color=black&fbclid=y",
  name: "  TV Samsung 55\" 4K  ",
  brand: " SAMSUNG ",
  sellerId: null,
  sellerName: " Ripley ",
  sponsored: false,
  attributes: { resolucion: "4K", pulgadas: "55", nested: { z: "B", a: " A " } },
  categories: [],
  images: [
    { url: "https://rimage.ripley.com.pe/2.jpg?gclid=x&size=large" },
    { url: "https://rimage.ripley.com.pe/1.jpg?utm_campaign=sale" },
  ],
  price: { regularCents: 250000, offerCents: 199900, cardCents: 189900, currency: "PEN", inStock: true },
  variants: [
    {
      externalId: "MLM-12345-2",
      sku: null,
      name: " Gris ",
      colorName: " Gris ",
      colorHex: "#CCCCCC",
      size: null,
      inStock: true,
      attributes: { tono: "Claro" },
      images: [],
    },
    {
      externalId: "MLM-12345-1",
      sku: null,
      name: " Negro ",
      colorName: " Negro ",
      colorHex: "#000000",
      size: null,
      inStock: true,
      attributes: { tono: "Oscuro" },
      images: [],
    },
  ],
  variantsObserved: true,
};

describe("computeContentIdentityHashV1", () => {
  test("pins the fixed v1 content fixture", () => {
    expect(CONTENT_IDENTITY_HASH_VERSION).toBe("identity-v1");
    expect(computeContentIdentityHashV1(baseProduct)).toBe(
      "sha256:identity-v1:8db65656a369a157d0c6cbbbf08cda60fb469616359104ec1b459d14f2e29e0f",
    );
  });

  test("excludes price from content identity", () => {
    const changedPrice: ProductInput = {
      ...baseProduct,
      price: { regularCents: 250000, offerCents: 210000, cardCents: null, currency: "PEN", inStock: false },
    };

    expect(computeContentIdentityHashV1(changedPrice)).toBe(computeContentIdentityHashV1(baseProduct));
  });

  test("is invariant to variant, image, and attribute ordering plus cosmetic text/tracking changes", () => {
    const permuted: ProductInput = {
      ...baseProduct,
      canonicalUrl: "https://simple.ripley.com.pe/tv-samsung-55?color=black&utm_medium=mail",
      name: "tv samsung 55\" 4k",
      brand: "samsung",
      sellerName: "ripley",
      attributes: { nested: { a: "a", z: "b" }, pulgadas: "55", resolucion: "4k" },
      images: [...baseProduct.images].reverse(),
      variants: [...baseProduct.variants].reverse(),
    };

    expect(computeContentIdentityHashV1(permuted)).toBe(computeContentIdentityHashV1(baseProduct));
  });
});
