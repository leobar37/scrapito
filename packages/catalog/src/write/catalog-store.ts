/**
 * CatalogStore — all catalog/history/variant/image-source persistence. The
 * only public write is `productSnapshot`, which commits one normalized
 * product, its authoritative-or-preserved variants, canonical image sources,
 * and run-owned image destination targets in a single short synchronous
 * transaction (no network/image I/O inside). Price observations are
 * append-only but change-gated. A source failure never rolls back
 * product/variant rows (images are drained separately by ImageWorker).
 */
import type { Database } from "bun:sqlite";
import type { SQLQueryBindings } from "bun:sqlite";
import type {
  CategoryInput,
  ImageInput,
  PriceInsertReason,
  ProductInput,
  StoreId,
  VariantInput,
} from "@scrapito/contracts";
import {
  computeContentIdentityHashV1,
  identityHash,
} from "@scrapito/contracts";
import type { ImageDestinationKind, ImageSourceTargetRow, ImageSourceRow, PriceRow, ProductRow, VariantRow } from "../rows.ts";

export interface SnapshotOptions {
  /** Omit for legacy callers. No sighting is fabricated without valid coverage. */
  coverageId?: number;
}



export interface SnapshotResult {
  productId: number;
  created: boolean;
  priceInserted: boolean;
  priceObservationId: number;
  /** Server-computed discriminator for the price_write step (FR-011). */
  priceInsertReason?: PriceInsertReason;
  sightingId: number | null;
  sightingInserted: boolean;
  variantsUpserted: number;
  variantsDeactivated: number;
  imageTargetsLinked: number;
}

interface IdRow {
  id: number;
}

function samePrice(prev: PriceRow | undefined, next: ProductInput["price"]): boolean {
  if (!prev) return false;
  return (
    (prev.regular_cents ?? null) === (next.regularCents ?? null) &&
    (prev.offer_cents ?? null) === (next.offerCents ?? null) &&
    (prev.card_cents ?? null) === (next.cardCents ?? null) &&
    (prev.seller_id ?? null) === (next.sellerId ?? null) &&
    prev.in_stock === (next.inStock ? 1 : 0)
  );
}

export class CatalogStore {
  constructor(private readonly db: Database) {}

  /** Commit one validated product + categories + current price + variants +
   * run-owned image destinations atomically. `variants` must already be
   * validated (see `validateVariants` in @scrapito/contracts) — each entry is
   * trusted as-is. `variantsObserved` controls whether variants missing from
   * this snapshot are deactivated (true) or preserved (false). */
  productSnapshot(
    runId: number,
    store: StoreId,
    input: ProductInput,
    variants: readonly VariantInput[],
    options: SnapshotOptions = {},
  ): SnapshotResult {
    const now = new Date().toISOString();
    const tx = this.db.transaction((): SnapshotResult => {
      if (options.coverageId != null) {
        this.assertCoverage(options.coverageId, runId, store);
      }
      // FR-006 / FR-012: read products.source_hash BEFORE upsert so we can
      // tell the price-write path whether content actually changed on this
      // re-run (vs. a re-run where price changed but content was stable).
      const prevProductSourceHash = this.productSourceHashFor(store, input.externalId);
      // Canonical contentIdentityHashV1 over the freshly-validated input —
      // shared between products.source_hash and price_observations.source_hash
      // so both columns agree on "the same content identity, two rows".
      const currentContentIdentityHash = computeContentIdentityHashV1(input);
      const { id: productId, created } = this.upsertProduct(
        store,
        input,
        now,
        currentContentIdentityHash,
      );
      for (const cat of input.categories) {
        const categoryId = this.upsertCategory(store, cat);
        this.linkProductCategory(productId, categoryId);
      }
      const price = this.maybeInsertPrice(productId, input, now, {
        prevProductSourceHash,
        canonicalContentIdentityHash: currentContentIdentityHash,
        // Forward the SDK's price fingerprint when present — kept optional so
        // legacy callers without PriceFingerprintHash keep working.
        priceFingerprintHash: input.priceFingerprintHash,
      });
      const sighting =
        options.coverageId == null
          ? { id: null, inserted: false }
          : this.recordSighting(
              options.coverageId,
              productId,
              price.id,
              now,
              input,
            );

      let imageTargetsLinked = 0;
      for (const [i, img] of input.images.entries()) {
        if (this.linkImageTarget(runId, "product", productId, img, i)) imageTargetsLinked++;
      }

      const { upserted: variantsUpserted, deactivated: variantsDeactivated } = this.syncVariants(
        productId,
        variants,
        input.variantsObserved,
        now,
      );
      for (const variant of variants) {
        const variantId = this.variantIdFor(productId, variant.externalId);
        if (variantId == null) continue;
        for (const [i, img] of variant.images.entries()) {
          if (this.linkImageTarget(runId, "variant", variantId, img, i)) imageTargetsLinked++;
        }
      }

      return {
        productId,
        created,
        priceInserted: price.inserted,
        priceObservationId: price.id,
        priceInsertReason: price.reason,
        sightingId: sighting.id,
        sightingInserted: sighting.inserted,
        variantsUpserted,
        variantsDeactivated,
        imageTargetsLinked,
      };
    });
    return tx();
  }

  private assertCoverage(coverageId: number, runId: number, store: StoreId): void {
    const valid = this.db
      .query<IdRow, [number, number, StoreId]>(
        `SELECT c.id
           FROM target_coverages c
           JOIN scrape_target_identities t ON t.id=c.target_id
          WHERE c.id=? AND c.run_id=? AND c.status='running' AND t.store_id=?`,
      )
      .get(coverageId, runId, store);
    if (!valid) {
      throw new Error(`invalid coverage ${coverageId} for running run ${runId} and store ${store}`);
    }
  }

  private recordSighting(
    coverageId: number,
    productId: number,
    priceObservationId: number,
    seenAt: string,
    input: ProductInput,
  ): { id: number; inserted: boolean } {
    const existing = this.db
      .query<IdRow, [number, number]>(
        "SELECT id FROM product_sightings WHERE coverage_id=? AND product_id=?",
      )
      .get(coverageId, productId);
    const row = this.db
      .query<
        IdRow,
        [number, number, number, string, string | null, string, string | null, string, string | null, string | null, number]
      >(
        `INSERT INTO product_sightings
           (coverage_id, product_id, price_observation_id, seen_at, source_hash,
            name_snapshot, brand_snapshot, canonical_url_snapshot,
            seller_id_snapshot, seller_name_snapshot, identity_snapshot_version)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(coverage_id, product_id) DO UPDATE SET
           price_observation_id=excluded.price_observation_id,
           seen_at=excluded.seen_at,
           source_hash=excluded.source_hash,
           name_snapshot=excluded.name_snapshot,
           brand_snapshot=excluded.brand_snapshot,
           canonical_url_snapshot=excluded.canonical_url_snapshot,
           seller_id_snapshot=excluded.seller_id_snapshot,
           seller_name_snapshot=excluded.seller_name_snapshot,
           identity_snapshot_version=excluded.identity_snapshot_version
         RETURNING id`,
      )
      .get(
        coverageId,
        productId,
        priceObservationId,
        seenAt,
        input.sourceHash ?? null,
        input.name,
        input.brand ?? null,
        input.canonicalUrl,
        input.sellerId ?? null,
        input.sellerName ?? null,
        1,
      );
    if (!row) throw new Error("failed to persist product sighting");
    return { id: row.id, inserted: existing == null };
  }

  /** Read products.source_hash for an existing (store, external_id) pair, or
   * null when no row exists. Used to decide whether the upcoming SNAPSHOT is a
   * content change vs. a pure re-run. Read BEFORE the upsert so the answer
   * reflects the previous state, not the freshly overwritten value. */
  private productSourceHashFor(store: StoreId, externalId: string): string | null {
    const row = this.db
      .query<{ source_hash: string | null }, [StoreId, string]>(
        "SELECT source_hash FROM products WHERE store_id=? AND external_id=?",
      )
      .get(store, externalId);
    return row?.source_hash ?? null;
  }

  private upsertProduct(
    store: StoreId,
    input: ProductInput,
    now: string,
    canonicalContentIdentityHash?: string,
  ): { id: number; created: boolean } {
    // Per FR-012: the products.source_hash column now holds the canonical
    // content identity from `computeContentIdentityHashV1` (computed at the
    // call site — see `productSnapshot`). Legacy callers that did not pass
    // a canonical hash fall back to `identityHash(store, externalId)` so the
    // column is never NULL going forward.
    const sourceHash =
      canonicalContentIdentityHash ?? identityHash(store, input.externalId);
    const existing = this.db
      .query<ProductRow, SQLQueryBindings[]>("SELECT * FROM products WHERE store_id = ? AND external_id = ?")
      .get(store, input.externalId);

    if (existing) {
      this.db
        .query(
          `UPDATE products SET canonical_url=?, name=?, description=?, brand=?, seller_id=?, seller_name=?,
             sponsored=?, attributes_json=?, source_hash=?, last_seen_at=? WHERE id=?`,
        )
        .run(
          input.canonicalUrl,
          input.name,
          input.description ?? null,
          input.brand ?? null,
          input.sellerId ?? null,
          input.sellerName ?? null,
          input.sponsored ? 1 : 0,
          JSON.stringify(input.attributes ?? {}),
          sourceHash,
          now,
          existing.id,
        );
      return { id: existing.id, created: false };
    }

    const res = this.db
      .query(
        `INSERT INTO products
           (store_id, external_id, canonical_url, name, description, brand, seller_id, seller_name,
            sponsored, attributes_json, source_hash, first_seen_at, last_seen_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        store,
        input.externalId,
        input.canonicalUrl,
        input.name,
        input.description ?? null,
        input.brand ?? null,
        input.sellerId ?? null,
        input.sellerName ?? null,
        input.sponsored ? 1 : 0,
        JSON.stringify(input.attributes ?? {}),
        sourceHash,
        now,
        now,
      );
    return { id: Number(res.lastInsertRowid), created: true };
  }

  private upsertCategory(store: StoreId, cat: CategoryInput): number {
    let parentId: number | null = null;
    if (cat.parentExternalId) {
      const parent = this.db
        .query<IdRow, SQLQueryBindings[]>("SELECT id FROM categories WHERE store_id=? AND external_id=?")
        .get(store, cat.parentExternalId);
      parentId = parent?.id ?? null;
    }
    const existing = this.db
      .query<IdRow, SQLQueryBindings[]>("SELECT id FROM categories WHERE store_id=? AND external_id=?")
      .get(store, cat.externalId);
    if (existing) {
      this.db
        .query("UPDATE categories SET name=?, url=?, parent_id=? WHERE id=?")
        .run(cat.name, cat.url ?? null, parentId, existing.id);
      return existing.id;
    }
    const res = this.db
      .query("INSERT INTO categories (store_id, external_id, parent_id, name, url) VALUES (?,?,?,?,?)")
      .run(store, cat.externalId, parentId, cat.name, cat.url ?? null);
    return Number(res.lastInsertRowid);
  }

  private linkProductCategory(productId: number, categoryId: number): void {
    this.db
      .query("INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)")
      .run(productId, categoryId);
  }

  /** Optional hash context threaded down from `productSnapshot` so the price
   * write can both (a) populate `price_observations.source_hash` per FR-006
   * and (b) compute the FR-011 `priceInsertReason` discriminator. */
  private maybeInsertPrice(
    productId: number,
    input: ProductInput,
    now: string,
    options: {
      prevProductSourceHash: string | null;
      canonicalContentIdentityHash: string;
      priceFingerprintHash?: string;
    },
  ): { id: number; inserted: boolean; reason: PriceInsertReason } {
    const latest = this.db
      .query<PriceRow, SQLQueryBindings[]>(
        "SELECT * FROM price_observations WHERE product_id=? ORDER BY observed_at DESC, id DESC LIMIT 1",
      )
      .get(productId);
    // Decide the FR-011 reason FIRST so the API contract reports it for
    // "noop" re-runs too. Priority order per the §3 matrix in
    // `.plans/scrapito-universal-identity-api/flow-diagrams.md`:
    //   1. first_observation — no prior row exists
    //   2. content_changed — content identity differs from prev (insert
    //      regardless of price, because "structure changed" is a valid
    //      change-log reason by itself)
    //   3. price_changed   — content identity matches prev, price vector
    //      differs from latest observation
    //   4. noop            — identical content AND identical price vector
    let reason: PriceInsertReason;
    if (!latest) {
      reason = "first_observation";
    } else if (options.prevProductSourceHash !== options.canonicalContentIdentityHash) {
      reason = "content_changed";
    } else if (!samePrice(latest, input.price)) {
      reason = "price_changed";
    } else {
      reason = "noop";
    }
    if (reason === "noop") {
      return { id: latest!.id, inserted: false, reason };
    }
    // Bind the canonical contentIdentityHashV1 onto the INSERT (FR-006). If
    // the caller somehow provided a price fingerprint but not the canonical
    // hash, prefer the latter; otherwise fall back to identityHash so legacy
    // callers (who never compute either) keep producing valid rows.
    const sourceHash =
      options.canonicalContentIdentityHash ??
      options.priceFingerprintHash ??
      identityHash(input.store, input.externalId);
    const inserted = this.db
      .query<IdRow, SQLQueryBindings[]>(
        `INSERT INTO price_observations
           (product_id, observed_at, regular_cents, offer_cents, card_cents, currency, seller_id, in_stock, raw_json, source_hash)
         VALUES (?,?,?,?,?,?,?,?,?,?)
         RETURNING id`,
      )
      .get(
        productId,
        now,
        input.price.regularCents ?? null,
        input.price.offerCents ?? null,
        input.price.cardCents ?? null,
        input.price.currency,
        input.price.sellerId ?? null,
        input.price.inStock ? 1 : 0,
        input.price.raw !== undefined ? JSON.stringify(input.price.raw) : null,
        sourceHash,
      );
    if (!inserted) throw new Error("failed to persist price observation");
    return { id: inserted.id, inserted: true, reason };
  }

  /** Upsert every valid variant seen this snapshot; when `variantsObserved` is
   * true, deactivate any active variant for this product NOT in the seen set
   * (including deactivating all of them for an authoritative empty snapshot).
   * A non-authoritative (variantsObserved=false) snapshot never deactivates. */
  private syncVariants(
    productId: number,
    variants: readonly VariantInput[],
    variantsObserved: boolean,
    now: string,
  ): { upserted: number; deactivated: number } {
    let upserted = 0;
    const seenExternalIds: string[] = [];
    for (const v of variants) {
      seenExternalIds.push(v.externalId);
      const existing = this.db
        .query<IdRow, SQLQueryBindings[]>(
          "SELECT id FROM product_variants WHERE product_id=? AND external_id=?",
        )
        .get(productId, v.externalId);
      if (existing) {
        this.db
          .query(
            `UPDATE product_variants SET sku=?, name=?, color_name=?, color_hex=?, size=?,
               in_stock=?, attributes_json=?, active=1, last_seen_at=? WHERE id=?`,
          )
          .run(
            v.sku,
            v.name,
            v.colorName,
            v.colorHex,
            v.size,
            v.inStock ? 1 : 0,
            JSON.stringify(v.attributes ?? {}),
            now,
            existing.id,
          );
      } else {
        this.db
          .query(
            `INSERT INTO product_variants
               (product_id, external_id, sku, name, color_name, color_hex, size, in_stock,
                attributes_json, active, first_seen_at, last_seen_at)
             VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`,
          )
          .run(
            productId,
            v.externalId,
            v.sku,
            v.name,
            v.colorName,
            v.colorHex,
            v.size,
            v.inStock ? 1 : 0,
            JSON.stringify(v.attributes ?? {}),
            now,
            now,
          );
      }
      upserted++;
    }

    let deactivated = 0;
    if (variantsObserved) {
      if (seenExternalIds.length === 0) {
        const res = this.db
          .query("UPDATE product_variants SET active=0 WHERE product_id=? AND active=1")
          .run(productId);
        deactivated = Number(res.changes);
      } else {
        const placeholders = seenExternalIds.map(() => "?").join(",");
        const res = this.db
          .query(
            `UPDATE product_variants SET active=0
               WHERE product_id=? AND active=1 AND external_id NOT IN (${placeholders})`,
          )
          .run(productId, ...seenExternalIds);
        deactivated = Number(res.changes);
      }
    }
    return { upserted, deactivated };
  }

  private variantIdFor(productId: number, externalId: string): number | undefined {
    const row = this.db
      .query<IdRow, SQLQueryBindings[]>("SELECT id FROM product_variants WHERE product_id=? AND external_id=?")
      .get(productId, externalId);
    return row?.id;
  }

  /** Upsert a canonical image source by URL, then link a run-owned target for
   * this destination/position. Returns true when a new target link was
   * created (idempotent — replays of the same run/destination/position are
   * no-ops thanks to the partial unique index). */
  private linkImageTarget(
    runId: number,
    kind: ImageDestinationKind,
    destinationId: number,
    img: ImageInput,
    position: number,
  ): boolean {
    const now = new Date().toISOString();
    const sourceRow = this.db
      .query<IdRow, SQLQueryBindings[]>(
        `INSERT INTO image_sources (url, status, created_at) VALUES (?, 'pending', ?)
           ON CONFLICT(url) DO UPDATE SET url = excluded.url
         RETURNING id`,
      )
      .get(img.url, now);
    if (!sourceRow) return false;
    const res = this.db
      .query(
        `INSERT INTO image_source_targets (source_id, run_id, destination_kind, destination_id, position, alt)
           VALUES (?,?,?,?,?,?)
         ON CONFLICT DO NOTHING`,
      )
      .run(sourceRow.id, runId, kind, destinationId, img.position ?? position, img.alt ?? null);
    return Number(res.changes) > 0;
  }

  // ---- Internal read/write helpers used by the image worker ----

  /** Pending image sources owned (via a target) by the given run. */
  claimPendingImageSourcesForRun(runId: number, limit: number): ImageSourceRow[] {
    return this.db
      .query<ImageSourceRow, SQLQueryBindings[]>(
        `SELECT DISTINCT s.* FROM image_sources s
           JOIN image_source_targets t ON t.source_id = s.id
          WHERE t.run_id = ? AND s.status = 'pending'
          ORDER BY s.id LIMIT ?`,
      )
      .all(runId, limit);
  }

  targetsForSource(sourceId: number): ImageSourceTargetRow[] {
    return this.db
      .query<ImageSourceTargetRow, SQLQueryBindings[]>("SELECT * FROM image_source_targets WHERE source_id=?")
      .all(sourceId);
  }

  markImageSourceDone(id: number, sha256: string): void {
    this.db
      .query("UPDATE image_sources SET status='done', sha256=?, last_error=NULL WHERE id=?")
      .run(sha256, id);
  }

  markImageSourceFailed(id: number, error: string): void {
    this.db
      .query("UPDATE image_sources SET status='failed', attempts=attempts+1, last_error=? WHERE id=?")
      .run(error, id);
  }

  updateImageSourceValidators(id: number, etag: string | null, lastModified: string | null): void {
    this.db.query("UPDATE image_sources SET etag=?, last_modified=? WHERE id=?").run(etag, lastModified, id);
  }

  upsertImage(row: {
    sha256: string;
    byteSize: number;
    mime: string;
    width: number | null;
    height: number | null;
    relativePath: string;
  }): boolean {
    const existing = this.db
      .query<{ sha256: string }, SQLQueryBindings[]>("SELECT sha256 FROM images WHERE sha256=?")
      .get(row.sha256);
    if (existing) return false;
    this.db
      .query(
        `INSERT INTO images (sha256, byte_size, mime, width, height, relative_path, first_seen_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(row.sha256, row.byteSize, row.mime, row.width, row.height, row.relativePath, new Date().toISOString());
    return true;
  }

  /** Link a downloaded image to every product/variant target for its source. */
  linkImageToTargets(sourceId: number, sha256: string): void {
    const targets = this.targetsForSource(sourceId);
    for (const t of targets) {
      if (t.destination_kind === "product") {
        this.db
          .query("INSERT OR IGNORE INTO product_images (product_id, sha256, position) VALUES (?,?,?)")
          .run(t.destination_id, sha256, t.position);
      } else {
        this.db
          .query(
            "INSERT OR IGNORE INTO variant_images (variant_id, sha256, position) VALUES (?,?,?)",
          )
          .run(t.destination_id, sha256, t.position);
      }
    }
  }
}
