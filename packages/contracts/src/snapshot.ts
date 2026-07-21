/**
 * Shared snapshot DTO surface — discriminated union for the writer-side
 * `productSnapshot` return value, extended in P-002 with
 * `priceInsertReason` (FR-011). Kept additive: every new field is
 * optional so older SDKs that do not yet understand it still parse.
 */
import { z } from "zod";

/** Discriminator describing why (or why-not) a new price_observations row
 * was inserted on this snapshot. Maps the matrix in
 * `.plans/scrapito-universal-identity-api/flow-diagrams.md` §3. */
export const PriceInsertReasonSchema = z.enum([
  "noop",
  "price_changed",
  "content_changed",
  "first_observation",
]);
export type PriceInsertReason = z.infer<typeof PriceInsertReasonSchema>;

/** Wire-shape complement of the writer-side `SnapshotResult` interface
 * (declared in `packages/catalog/src/write/catalog-store.ts`). Every new
 * field stays optional so older SDKs and older write paths parse cleanly.
 */
export const SnapshotResultSchema = z.object({
  productId: z.number().int().positive(),
  created: z.boolean(),
  priceInserted: z.boolean(),
  priceObservationId: z.number().int().positive(),
  /** Optional P-002 discriminator — writer ALWAYS populates this, but the
 * schema-and-type are optional for backward compat per FR-011. */
  priceInsertReason: PriceInsertReasonSchema.optional(),
  sightingId: z.number().int().positive().nullable(),
  sightingInserted: z.boolean(),
  variantsUpserted: z.number().int().nonnegative(),
  variantsDeactivated: z.number().int().nonnegative(),
  imageTargetsLinked: z.number().int().nonnegative(),
});
export type SnapshotResultDto = z.infer<typeof SnapshotResultSchema>;
