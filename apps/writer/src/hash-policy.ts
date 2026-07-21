/**
 * Hash algorithm admission gate (FR-010 / NFR-007 / D-002).
 *
 * The server — never the client — decides which hash algorithm versions are
 * acceptable. A client sending `sha256:identity-v2:...` before the server is
 * configured for v2 gets CONTENT_HASH_ALGORITHM_UNKNOWN; there is no silent
 * acceptance path. `price-v1` is admitted here even though v1 does not yet
 * strict-verify price fingerprints (D-002): the server accepts and echoes
 * the client value, or computes it when absent.
 */
import { ScrapError } from "@scrapito/contracts";

export const IDENTITY_HASH_PREFIX = "sha256:identity-v1:";
export const PRICE_HASH_PREFIX = "sha256:price-v1:";

const ALLOWED_PREFIXES: readonly string[] = [IDENTITY_HASH_PREFIX, PRICE_HASH_PREFIX];

const HEX_64 = /^[0-9a-f]{64}$/;

/** Refuse any hash whose algorithm prefix is not currently active. */
export function assertHashAlgorithmAllowed(hash: string): void {
  for (const prefix of ALLOWED_PREFIXES) {
    if (hash.startsWith(prefix)) return;
  }
  const advertised = hash.split(":").slice(0, 2).join(":");
  throw new ScrapError(
    "CONTENT_HASH_ALGORITHM_UNKNOWN",
    `hash algorithm '${advertised}' is not accepted by this server`,
    { allowedVersions: ["identity-v1", "price-v1"] },
  );
}

/** Refuse a well-known-prefix hash whose digest is not exactly 64 lowercase
 * hex chars (CONTENT_HASH_MALFORMED). Call after assertHashAlgorithmAllowed. */
export function assertHashWellFormed(hash: string): void {
  const digest = hash.slice(hash.lastIndexOf(":") + 1);
  if (!HEX_64.test(digest)) {
    throw new ScrapError(
      "CONTENT_HASH_MALFORMED",
      "hash digest must be exactly 64 lowercase hex characters after the algorithm prefix",
    );
  }
}

/** Full admission check: known algorithm AND well-formed digest. */
export function assertClientHashAdmissible(hash: string): void {
  assertHashAlgorithmAllowed(hash);
  assertHashWellFormed(hash);
}
