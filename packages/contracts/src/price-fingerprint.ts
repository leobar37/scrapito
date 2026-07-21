import { createHash } from "node:crypto";
import type { PriceInput } from "./schemas.ts";

export const PRICE_FINGERPRINT_VERSION = "price-v1" as const;

export function computePriceFingerprintHashV1(price: Pick<PriceInput, "regularCents" | "offerCents" | "cardCents">): `sha256:${typeof PRICE_FINGERPRINT_VERSION}:${string}` {
  const canonical = JSON.stringify({
    regular: price.regularCents ?? null,
    offer: price.offerCents ?? null,
    card: price.cardCents ?? null,
  });
  const hex = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `sha256:${PRICE_FINGERPRINT_VERSION}:${hex}`;
}
