import { sha256Hex } from "./sha256.ts";
import type { PriceInput } from "./schemas.ts";

export const PRICE_FINGERPRINT_VERSION = "price-v1" as const;

export function computePriceFingerprintHashV1(price: Pick<PriceInput, "regularCents" | "offerCents" | "cardCents">): `sha256:${typeof PRICE_FINGERPRINT_VERSION}:${string}` {
  const canonical = JSON.stringify({
    regular: price.regularCents ?? null,
    offer: price.offerCents ?? null,
    card: price.cardCents ?? null,
  });
  const hex = sha256Hex(canonical);
  return `sha256:${PRICE_FINGERPRINT_VERSION}:${hex}`;
}
