import { sha256Hex } from "./sha256.ts";
import type { StoreId } from "./ids.ts";

export const IDENTITY_HASH_VERSION = "identity-v1" as const;

export function identityHash(storeId: StoreId, externalId: string): `sha256:${typeof IDENTITY_HASH_VERSION}:${string}` {
  const canonical = `${storeId}:${externalId.toLowerCase()}`;
  const hex = sha256Hex(canonical);
  return `sha256:${IDENTITY_HASH_VERSION}:${hex}`;
}
