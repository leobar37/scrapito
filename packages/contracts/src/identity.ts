import { createHash } from "node:crypto";
import type { StoreId } from "./ids.ts";

export const IDENTITY_HASH_VERSION = "identity-v1" as const;

export function identityHash(storeId: StoreId, externalId: string): `sha256:${typeof IDENTITY_HASH_VERSION}:${string}` {
  const canonical = `${storeId}:${externalId.toLowerCase()}`;
  const hex = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `sha256:${IDENTITY_HASH_VERSION}:${hex}`;
}
