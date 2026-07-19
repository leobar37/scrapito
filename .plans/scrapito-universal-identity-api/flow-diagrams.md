# Universal Identity API — Flow Diagrams

> Three diagrams persisted from the in-conversation render.
> ASCII-only because the repo doesn't ship an SVG-previewer. Mermaid is OK in
> PRs that target `apps/web` documentation, but `.plans/*.md` ships with
> plaintext so a terminal `cat` is enough.

---

## 1. End-to-end write path (SDK → apps/writer → catalog.db)

```
  ┌──────────────┐  POST /v1/snapshots   ┌──────────────────┐  WAL+lease   ┌──────────────┐
  │ SDK caller   │ ────────────────────▶ │ apps/writer      │ ───────────▶ │ catalog.db   │
  │ (laptop)     │  Bearer <token>       │ (Hono)           │  single      │              │
  └──────┬───────┘                       └─────────┬────────┘  writer      └──────┬───────┘
         │                                         │                              │
   canonicalize(input)                  Auth: bearer → sha256 compare        WriterLease
   computeContentIdentityHash           then capability+store check           "catalog-ingest"
   = sha256(stable JSON)                            │                         60s TTL, 10s beat
   priceFingerprintHash                             │                              │
         │                                         ▼                              │
         │                              RateLimit(token_sha_prefix, route)       │
         │                                         │                              │
         │                                         ▼                              │
         │                              Zod parse: ScraperRunParamsSchema        │
         │                              Zod parse: ProductInputSchema           │
         │                                         │                              │
         │                                         ▼                              │
         │                              contentIdentityHash present?             │
         │                              └───┬──────────────────────────┬──────── │
         │                                 yes                         no         │
         │                                  │                           │        │
         │                                  ▼                           ▼        │
         │                              recompute locally           recompute + │
         │                              and verify match             embed in    │
         │                                  │                       response     │
         │                                  ▼                           │        │
         │                              CONTENT_HASH_MISMATCH ◀─────────┘        │
         │                              (400)                                     │
         │                                                                       │
         │                                                                       │
         │                                  ▼                                    │
         │                          WriterLease.acquire()       ────────────────▶ │
         │                                                                       │
         │                                  ▼                                    │
         │                          CatalogStore.productSnapshot()                │
         │                          ┌──────────────────────────────────────────┐ │
         │                          │  1. assertCoverage(coverageId,runId,s)    │ │
         │                          │  2. upsertProduct (UNIQUE s+e)            │ │
         │                          │     source_hash = contentIdentityHash     │ │
         │                          │  3. upsertCategory + linkProductCategory  │ │
         │                          │  4. maybeInsertPrice  ◀──── see #2        │──▶ price_observations
         │                          │     source_hash = contentIdentityHash     │     + optional price_fng
         │                          │  5. recordSighting  if coverageId!=null   │──▶ product_sightings
         │                          │     source_hash = contentIdentityHash     │     identity_snapshot_v=1
         │                          │  6. syncVariants    UPSERT                │──▶ product_variants
         │                          │  7. linkImageTarget by image+variant      │──▶ image_source_targets
         │                          └──────────────────────────────────────────┘ │
         │                                  │                                    │
         │                                  ▼                                    │
         │                          WriterLease.release()                        │
         │                                  │                                    │
         │                                  ▼                                    │
         │                          {                                              │
         │                            productId,                                    │
         │                            priceInsertReason: 'noop'|'price_changed'|  │
         │                                          'content_changed'|'first',    │
         │                            contentIdentityHash,                         │
         │                            priceFingerprintHash,                        │
         │                            serverIdentityHashMatch: 'verified'         │
         │                          }                                              │
         │                                                                       │
         └── SDK never opens SQLite; all writes pass through bearer auth + lease.
```

---

## 2. Decision gate `samePrice` and the new `priceInsertReason`

```
              input.price = { regularCents, offerCents, cardCents,
                               sellerId, inStock }
              input.contentIdentityHash = "sha256:identity-v1:..."

                                   │
                                   ▼
        ┌──────────────────────────────────────────────────────────────────┐
        │ SELECT * FROM price_observations                                │
        │   WHERE product_id = ?                                          │
        │   ORDER BY observed_at DESC, id DESC LIMIT 1                    │
        └─────────────────────────────────┬────────────────────────────────┘
                                          │ prev
                                          ▼
        ┌──────────────────────────────────────────────────────────────────┐
        │ Compute price_key = sha256(JSON.stringify({                     │
        │     regular:next.regularCents,                                  │
        │     offer:next.offerCents,                                      │
        │     card:next.cardCents,                                        │
        │     seller:next.sellerId,                                       │
        │     inStock:next.inStock                                        │
        │ }))    // ephemeral; never persisted                             │
        └─────────────────────────────────┬────────────────────────────────┘
                                          │
                                          ▼
        ┌──────────────────────────────────────────────────────────────────┐
        │ samePrice(prev, next)                                           │
        │   prev.regular  == next.regularCents                             │
        │   prev.offer    == next.offerCents                               │
        │   prev.card     == next.cardCents                                │
        │   prev.sellerId == next.sellerId                                 │
        │   prev.in_stock == (next.inStock ? 1 : 0)                        │
        └─────────────────────────────────┬────────────────────────────────┘
                                          │
                                          ▼
        ┌──────────────────────────────────────────────────────────────────┐
        │ contentIdentityHash present?                                     │
        │   prev_product = SELECT products.source_hash WHERE id=?         │
        │   isContentSame = (prev_product == input.contentIdentityHash)   │
        └─────────────────────────────────┬────────────────────────────────┘
                                          │
              ┌────────────┬─────────────┴────────────────┬──────────────┐
              │            │                              │              │
           TRUE         FALSE                          FALSE           TRUE
           samePrice    samePrice                       samePrice       samePrice
              │            │                              │              │
              ▼            ▼                              ▼              ▼
         ┌──────────┐ ┌───────────────────┐ ┌──────────────────────────┐ ┌─────────────────────┐
         │ noop     │ │ content_changed   │ │ price_changed            │ │ first_observation   │
         │          │ │                   │ │                          │ │                     │
         │ reused   │ │ INSERT pk_id      │ │ INSERT pk_id             │ │ INSERT pk_id        │
         │ latest.id│ │ source_hash =     │ │ source_hash =            │ │ source_hash =       │
         │          │ │   input.hash      │ │   input.hash             │ │   input.hash        │
         │          │ │                   │ │                          │ │                     │
         │ 0 nuevas │ │ registers change  │ │ registers price change   │ │ first observation   │
         │ filas    │ │ of identity       │ │ (raw_json untouched if   │ │ for this product    │
         │          │ │ (raw_json embedded│ │  same price logic)       │ │                     │
         │          │ │ preferred)        │ │                          │ │                     │
         └──────────┘ └───────────────────┘ └──────────────────────────┘ └─────────────────────┘

   ──────────────────────────────────────────────────────────────────────────────
   Two-way guarantees:
     reused id  ──┐    ───▶  FK product_sightings.price_observation_id survives
     new id     ──┘         Handoff reads from sightings, never from latest global
     price_observations never UPDATE / DELETE anywhere in the workspace
     (grep 'UPDATE\s+price_observations|DELETE\s+FROM\s+price_observations'
       returns zero matches across packages/ and apps/).
   ──────────────────────────────────────────────────────────────────────────────
```

---

## 3. Matrix: what happens on each combination of re-run

```
              │   todo igual            │ contenido cambio    │ precio cambio
              │  (id hash + precio OK)  │  (nuevo idHash)     │ (idHash estable)
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   products    │ UPDATE                 │ UPDATE              │ UPDATE
               │ source_hash = idHash   │ source_hash = newH  │ source_hash = idH
               │ id estable             │ id estable          │ id estable
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   price_obs   │ NO INSERT              │ INSERT              │ INSERT
               │ (reusa latest.id)      │ source_hash = newH  │ source_hash = idH
               │ 0 filas nuevas         │ 1 fila              │ 1 fila
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   sightings   │ UPSERT                 │ UPSERT              │ UPSERT
               │ price_observation_id   │ price_observation_id│ price_observation_id
               │   = latest.id          │   = newId           │   = newId
               │ source_hash = idHash   │ source_hash = newH  │ source_hash = idHash
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   product_id  │ MISMO                  │ MISMO               │ MISMO
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   HTTP reply  │ priceInsertReason:     │ priceInsertReason:  │ priceInsertReason:
               │   "noop"               │   "content_changed" │   "price_changed"
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   SDK signal  │ "re-run idempotent"    │ "identity change"   │ "price change"

   where:  idHash = previous contentIdentityHash
           newH   = new contentIdentityHash
           INSERT in price_obs happens whenever samePrice == false
            + when contentIdentityHash itself is the trigger
           (because "structure changed" is a valid change-log reason)
   ────────────┼────────────────────────┼─────────────────────┼─────────────────
   notes:
     • two SDKs without coordination → UNIQUE(store_id, external_id) does UPSERT,
       then samePrice reuses the prior id → no double row
     • WRITER_LOCKED if another caller is running → the server fails
       409 immediately; the caller backs off (with exponential backoff)
       and retries. The lease is the only door; no server-side queue
       (per NFR-002).
     • price_observations.source_hash is the new contract: it tells you
       in retrospect why this row exists (not how to dedup — samePrice did
       that already)
```

---

## 4. Hash algorithm visualization (sanity-check)

```
   Raw input from SDK
   ┌────────────────────────────────────────────────────────┐
   │ {                                                     │
   │   externalId: "MLM-12345",                            │
   │   name: "TV Samsung 55\" 4K",                         │
   │   brand: "SAMSUNG",                                   │
   │   sellerId: null,                                     │
   │   sellerName: null,                                   │
   │   canonicalUrl: "https://simple.ripley.com.pe/...?utm_source=x", │
   │   sponsored: false,                                   │
   │   attributes: { "pulgadas": "55", "resolucion": "4K" },│
   │   variants: [ {externalId:"MLM-12345-1",colorName:"negro"}, │
   │               {externalId:"MLM-12345-2",colorName:"gris"}  ], │
   │   images: [ {url:"https://.../1.jpg"}, {url:"https://.../2.jpg"} ], │
   │   price: { regularCents: 250000, offerCents: 199900, cardCents: 189900 } │
   │ }                                                     │
   └────────────────────────────────────────────────────────┘

   Canonical form (sorted, lowercased, tracking-stripped)
   ┌────────────────────────────────────────────────────────┐
   │ {                                                     │
   │   name: "tv samsung 55\" 4k",                         │
   │   brand: "samsung",                                   │
   │   sellerId: null,                                     │
   │   sellerName: null,                                   │
   │   canonicalUrl: "https://simple.ripley.com.pe/",      │
   │   sponsored: false,                                   │
   │   attributes: { "pulgadas": "55", "resolucion": "4k" },│
   │   variants: [ {externalId:"mlm-12345-1",colorName:"negro"}, │
   │               {externalId:"mlm-12345-2",colorName:"gris"}  ], │
   │   imageUrls: [ "https://.../1.jpg", "https://.../2.jpg" ] // sorted + tracking-stripped │
   │ }                                                     │
   │   // price field intentionally NOT included          │
   └────────────────────────────────────────────────────────┘

   contentIdentityHashV1 = sha256(JSON.stringify(canonical))
                          = "sha256:identity-v1:abcd1234..."

   priceFingerprintHashV1 = sha256(JSON.stringify({
                                  regular: 250000,
                                  offer:   199900,
                                  card:    189900
                                }))
                            = "sha256:price-v1:ff00ee..."

   Re-running the same scraper with price 210000 → offer →
       contentIdentityHashV1 stays "sha256:identity-v1:abcd1234..."
       priceFingerprintHashV1 changes to "sha256:price-v1:88cc99..."
       /snapshots inserts ONE new price_observations row with
         source_hash="sha256:identity-v1:abcd1234..."
         priceInsertReason="price_changed"

   Re-running with renaming "Samsung TV 55" → "Samsung TV Pro 55" + same price →
       contentIdentityHashV1 changes
       priceFingerprintHashV1 stays
       /snapshots inserts ONE new price_observations row with
         source_hash=NEW contentIdentityHashV1
         priceInsertReason="content_changed"
```

This fourth diagram is the one to keep on hand when an SDK author asks "what
exactly goes into the hash?". It's the answer.

# end
