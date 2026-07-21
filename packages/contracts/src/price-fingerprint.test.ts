import { describe, expect, test } from "bun:test";
import { computePriceFingerprintHashV1, PRICE_FINGERPRINT_VERSION } from "./price-fingerprint.ts";

describe("computePriceFingerprintHashV1", () => {
  test("pins the fixed v1 price fixture", () => {
    expect(PRICE_FINGERPRINT_VERSION).toBe("price-v1");
    expect(computePriceFingerprintHashV1({ regularCents: 250000, offerCents: 199900, cardCents: 189900 })).toBe(
      "sha256:price-v1:fc4a7c21278ff7f5cf9eb5962d9fe18567162168dd02bcf24a36fdaa12725c71",
    );
  });

  test("hashes only regular, offer, and card cents", () => {
    const basePrice = {
      regularCents: 10000,
      offerCents: 9000,
      cardCents: null,
      sellerId: "seller-a",
      inStock: true,
    };
    const changedNonPriceFields = {
      regularCents: 10000,
      offerCents: 9000,
      cardCents: null,
      sellerId: "seller-b",
      inStock: false,
    };
    const base = computePriceFingerprintHashV1(basePrice);

    expect(computePriceFingerprintHashV1(changedNonPriceFields)).toBe(base);
    expect(computePriceFingerprintHashV1({ regularCents: 10000, offerCents: 9001, cardCents: null })).not.toBe(base);
  });
});
