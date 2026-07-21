import { describe, expect, test } from "bun:test";
import { IDENTITY_HASH_VERSION, identityHash } from "./identity.ts";

describe("identityHash", () => {
  test("pins byte-for-byte v1 outputs for fixed store/external ids", () => {
    expect(IDENTITY_HASH_VERSION).toBe("identity-v1");
    expect(identityHash("ripley-pe", "MLM-12345")).toBe(
      "sha256:identity-v1:aa13536ef01280e04aa8aac37f6e870a42f4ea8b153bd72532cfb7505aff6407",
    );
    expect(identityHash("promart-pe", "SKU-ABC-99")).toBe(
      "sha256:identity-v1:ec27096fcbfd8af26734243b8a781ecec0988a629a7f40a72a08dbab6d5d4afd",
    );
  });

  test("normalizes external id case before hashing", () => {
    expect(identityHash("ripley-pe", "MLM-12345")).toBe(identityHash("ripley-pe", "mlm-12345"));
  });
});
