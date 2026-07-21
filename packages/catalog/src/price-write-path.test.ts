/**
 * P-002 price-write-path envelope — covers the FR-006 / FR-011 contract on top
 * of @scrapito/contracts.{identityHash, computeContentIdentityHashV1} and the
 * new `0011_price_observation_source_hash.sql` migration: the writer-side
 * `priceInsertReason` discriminator for the four canonical re-run cases.
 *
 * Each test mounts a fresh temp-file SQLite (mkdtempSync) so `runMigrations`
 * exercises the real additive path — never `:memory:` shortcuts, never
 * `data/scrap.sqlite`. Each writer is closed and its temp dir removed inside
 * its own try/finally (no shared globals → no double-close).
 *
 * Source-of-truth for the decision matrix:
 *   `.plans/scrapito-universal-identity-api/flow-diagrams.md` §3
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeContentIdentityHashV1,
  identityHash,
  type ProductInput,
  PriceInsertReasonSchema,
} from "@scrapito/contracts";
import { openWriterDatabase, runMigrations } from "./write/db.ts";
import { openCatalogWriter, type CatalogWriter } from "./write/index.ts";

/** Open a fresh migrated writer in its own temp directory; the caller is
 * responsible for calling `close()` and `rmSync`. */
function openFresh(label: string): { writer: CatalogWriter; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), `scrapito-pwp-${label}-`));
  const dbPath = join(dir, "catalog.sqlite");
  const writer = openCatalogWriter(dbPath, { migrate: true });
  return { writer, dir };
}

function runMigrationsOnFreshDir(label: string): { dir: string } {
  const dir = mkdtempSync(join(tmpdir(), `scrapito-pwp-mig-${label}-`));
  const dbPath = join(dir, "test.sqlite");
  const db = openWriterDatabase(dbPath);
  try {
    const result = runMigrations(db);
    expect(result.applied).toContain("0011_price_observation_source_hash.sql");
    const columns = db
      .query<{ name: string }, []>("PRAGMA table_info(price_observations)")
      .all()
      .map((c) => c.name);
    expect(columns).toContain("source_hash");
    const second = runMigrations(db);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toContain("0011_price_observation_source_hash.sql");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return { dir };
}

/** A minimal product snapshot that survives ContentIdentityHashV1's canonical
 * step (lowercased, trimmed, tracking-stripped). Kept deterministic so the
 * same input produces the same hash byte-for-byte. */
function baseInput(overrides: Partial<ProductInput> = {}): ProductInput {
  return {
    store: "ripley-pe",
    externalId: "p002-pwp",
    canonicalUrl: "https://simple.ripley.com.pe/p002-pwp",
    name: "P002 Product",
    brand: "ACME",
    sellerId: "seller-1",
    sellerName: "Seller One",
    sponsored: false,
    attributes: { sku: "p002-pwp", color: "black" },
    categories: [],
    images: [
      { url: "https://media.falabella.com/p002-pwp.jpg" },
    ],
    price: {
      regularCents: 10_000,
      offerCents: 9_000,
      cardCents: null,
      currency: "PEN",
      sellerId: "seller-1",
      inStock: true,
    },
    variants: [],
    variantsObserved: true,
    ...overrides,
  } as ProductInput;
}

/** Drop the optional hash fields from a ProductInput so a test can probe the
 * legacy-caller fallback path. */
function omitOptionalHashes(input: ProductInput): ProductInput {
  const {
    contentIdentityHash: _c,
    priceFingerprintHash: _p,
    ...rest
  } = input;
  return rest;
}

function rowCount(writer: CatalogWriter, productId: number): number {
  const row = writer.db
    .query<{ n: number }, [number]>(
      "SELECT COUNT(*) AS n FROM price_observations WHERE product_id=?",
    )
    .get(productId);
  return row?.n ?? 0;
}

describe("P-002 migration 0011 runs cleanly and adds price_observations.source_hash", () => {
  test("adopt a fresh temp-file SQLite; the new column is present and the runner is idempotent", () => {
    const ref = runMigrationsOnFreshDir("0011");
    expect(ref.dir).toBeTruthy();
  });
});

describe("P-002 price-write-path (FR-006 / FR-011)", () => {
  test("first observation inserts one row tagged 'first_observation' and binds the canonical source_hash", () => {
    const { writer, dir } = openFresh("first");
    try {
      const runId = writer.runs.start("fixture", "ripley-pe");
      const input = baseInput({ externalId: "first" });
      const expectedHash = computeContentIdentityHashV1(input);

      const result = writer.catalog.productSnapshot(runId, "ripley-pe", input, []);

      expect(result.priceInsertReason).toBe("first_observation");
      expect(result.priceInserted).toBe(true);
      expect(rowCount(writer, result.productId)).toBe(1);

      const priceRow = writer.db
        .query<{ source_hash: string | null }, [number]>(
          "SELECT source_hash FROM price_observations WHERE id=?",
        )
        .get(result.priceObservationId);
      expect(priceRow?.source_hash).toBe(expectedHash);
      // The same canonical hash flows into products.source_hash on the
      // upsert so a retrospective JOIN over both tables stays
      // self-consistent.
      const productRow = writer.db
        .query<{ source_hash: string | null }, [number]>(
          "SELECT source_hash FROM products WHERE id=?",
        )
        .get(result.productId);
      expect(productRow?.source_hash).toBe(expectedHash);
    } finally {
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("identical content + identical price ⇒ single row, second call tagged 'noop'", () => {
    const { writer, dir } = openFresh("noop");
    try {
      const runId = writer.runs.start("fixture", "ripley-pe");
      const input = baseInput({ externalId: "noop-product" });

      const first = writer.catalog.productSnapshot(runId, "ripley-pe", input, []);
      const second = writer.catalog.productSnapshot(runId, "ripley-pe", input, []);

      expect(first.priceInsertReason).toBe("first_observation");
      expect(second.priceInsertReason).toBe("noop");
      expect(second.priceInserted).toBe(false);
      expect(second.priceObservationId).toBe(first.priceObservationId);
      expect(rowCount(writer, first.productId)).toBe(1);
    } finally {
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("content change (rename) with the same price ⇒ 2 rows, second tagged 'content_changed'", () => {
    const { writer, dir } = openFresh("content");
    try {
      const runId = writer.runs.start("fixture", "ripley-pe");
      const original = baseInput({ externalId: "rename-product", name: "P002 Original" });
      const renamed = baseInput({ externalId: "rename-product", name: "P002 Renamed" });

      // Sanity check: the rename must actually change the canonical
      // content identity hash; otherwise this test is degenerate.
      const originalHash = computeContentIdentityHashV1(original);
      const renamedHash = computeContentIdentityHashV1(renamed);
      expect(originalHash).not.toBe(renamedHash);

      const first = writer.catalog.productSnapshot(runId, "ripley-pe", original, []);
      const second = writer.catalog.productSnapshot(runId, "ripley-pe", renamed, []);

      expect(first.priceInsertReason).toBe("first_observation");
      expect(second.priceInsertReason).toBe("content_changed");
      expect(second.priceInserted).toBe(true);
      expect(second.priceObservationId).not.toBe(first.priceObservationId);
      expect(rowCount(writer, first.productId)).toBe(2);

      // The new row carries the NEW canonical hash so retrospective
      // diagnosis can answer "why does this row exist".
      const newPrice = writer.db
        .query<{ source_hash: string | null }, [number]>(
          "SELECT source_hash FROM price_observations WHERE id=?",
        )
        .get(second.priceObservationId);
      expect(newPrice?.source_hash).toBe(renamedHash);
    } finally {
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("same content + price change ⇒ 2 rows, second tagged 'price_changed'", () => {
    const { writer, dir } = openFresh("price");
    try {
      const runId = writer.runs.start("fixture", "ripley-pe");
      const original = baseInput({
        externalId: "price-product",
        price: {
          regularCents: 10_000,
          offerCents: 9_000,
          cardCents: null,
          currency: "PEN",
          sellerId: "seller-1",
          inStock: true,
        },
      });
      const repriced = baseInput({
        externalId: "price-product",
        price: {
          regularCents: 12_000,
          offerCents: 9_500,
          cardCents: null,
          currency: "PEN",
          sellerId: "seller-1",
          inStock: true,
        },
      });

      // Sanity check: a price-only change does not change the canonical
      // content identity hash (prices are excluded from `content-hash.ts`).
      const originalHash = computeContentIdentityHashV1(original);
      const repricedHash = computeContentIdentityHashV1(repriced);
      expect(originalHash).toBe(repricedHash);

      const first = writer.catalog.productSnapshot(runId, "ripley-pe", original, []);
      const second = writer.catalog.productSnapshot(runId, "ripley-pe", repriced, []);

      expect(first.priceInsertReason).toBe("first_observation");
      expect(second.priceInsertReason).toBe("price_changed");
      expect(second.priceInserted).toBe(true);
      expect(second.priceObservationId).not.toBe(first.priceObservationId);
      expect(rowCount(writer, first.productId)).toBe(2);

      // The new row carries the (unchanged) canonical hash, since the
      // server rewrites the row only because the price vector moved.
      const newPrice = writer.db
        .query<{ source_hash: string | null }, [number]>(
          "SELECT source_hash FROM price_observations WHERE id=?",
        )
        .get(second.priceObservationId);
      expect(newPrice?.source_hash).toBe(originalHash);
    } finally {
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("legacy callers that omit explicit hashes still get a valid price_observations.source_hash (FR-006 / FR-012 compat)", () => {
    const { writer, dir } = openFresh("legacy");
    try {
      const runId = writer.runs.start("fixture", "ripley-pe");
      // Strip the explicitly-hashed fields to simulate a pre-P-002 caller.
      const raw = baseInput({ externalId: "legacy-hash" });
      const input = omitOptionalHashes(raw);

      const result = writer.catalog.productSnapshot(runId, "ripley-pe", input, []);

      expect(result.priceInsertReason).toBe("first_observation");
      expect(result.priceInserted).toBe(true);

      const priceRow = writer.db
        .query<{ source_hash: string | null }, [number]>(
          "SELECT source_hash FROM price_observations WHERE id=?",
        )
        .get(result.priceObservationId);
      // Falls back to the freshly-computed canonical hash (P-002 wires it
      // automatically through `productSnapshot`). Never NULL.
      expect(priceRow?.source_hash).not.toBeNull();
      expect(priceRow?.source_hash).toBe(
        computeContentIdentityHashV1(input as ProductInput),
      );
      // Sanity: explicitly different from the legacy `identityHash` value
      // so we know we are exercising the new path (not the silent
      // fallback to `identityHash`).
      expect(priceRow?.source_hash).not.toBe(
        identityHash("ripley-pe", "legacy-hash"),
      );
    } finally {
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the priceInsertReason field validates against the contract enum (FR-011 wire-shape parity)", () => {
    for (const reason of [
      "noop",
      "price_changed",
      "content_changed",
      "first_observation",
    ] as const) {
      const parsed = PriceInsertReasonSchema.parse(reason);
      expect(parsed).toBe(reason);
    }
    expect(() => PriceInsertReasonSchema.parse("not-a-reason")).toThrow();
  });
});
