import { describe, expect, test } from "bun:test";
import { ProductInputSchema } from "./schemas.ts";

const product = {
  store: "ripley-pe",
  externalId: "MLM-12345",
  canonicalUrl: "https://simple.ripley.com.pe/tv-samsung-55",
  name: "TV Samsung 55",
  attributes: {},
  categories: [],
  images: [],
  price: { regularCents: 250000, offerCents: 199900, cardCents: 189900, currency: "PEN", inStock: true },
  variants: [],
  variantsObserved: false,
} as const;

describe("ProductInputSchema hash fields", () => {
  test("accepts absent hashes and valid v1 hash prefixes", () => {
    expect(ProductInputSchema.safeParse(product).success).toBe(true);
    expect(
      ProductInputSchema.safeParse({
        ...product,
        contentIdentityHash: "sha256:identity-v1:8db65656a369a157d0c6cbbbf08cda60fb469616359104ec1b459d14f2e29e0f",
        priceFingerprintHash: "sha256:price-v1:fc4a7c21278ff7f5cf9eb5962d9fe18567162168dd02bcf24a36fdaa12725c71",
      }).success,
    ).toBe(true);
  });

  test("rejects malformed or unknown hash prefixes", () => {
    expect(ProductInputSchema.safeParse({ ...product, contentIdentityHash: "sha256:identity-v2:" + "a".repeat(64) }).success).toBe(false);
    expect(ProductInputSchema.safeParse({ ...product, contentIdentityHash: "sha256:identity-v1:" + "A".repeat(64) }).success).toBe(false);
    expect(ProductInputSchema.safeParse({ ...product, priceFingerprintHash: "sha256:identity-v1:" + "a".repeat(64) }).success).toBe(false);
    expect(ProductInputSchema.safeParse({ ...product, priceFingerprintHash: "sha256:price-v1:" + "a".repeat(63) }).success).toBe(false);
  });
});
