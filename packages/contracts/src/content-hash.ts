import { createHash } from "node:crypto";
import type { ProductInput } from "./schemas.ts";
import { stripTrackingUrl } from "./strip-tracking.ts";

export const CONTENT_IDENTITY_HASH_VERSION = "identity-v1" as const;

type JsonObject = Record<string, unknown>;
type ContentHashProduct = ProductInput & { canonicalCategory?: unknown };

function nullableText(value: unknown): string | null {
  return typeof value === "string" ? value.trim().toLowerCase() : null;
}

function requiredText(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sortJsonDeep(value: unknown): unknown {
  if (typeof value === "string") return value.trim().toLowerCase();
  if (Array.isArray(value)) return value.map(sortJsonDeep);
  if (!isObject(value)) return value ?? null;

  const sorted: JsonObject = {};
  for (const key of Object.keys(value).sort()) {
    const child = value[key];
    if (child !== undefined) {
      sorted[key] = sortJsonDeep(child);
    }
  }
  return sorted;
}

function canonicalImageUrls(images: readonly unknown[] | undefined): string[] {
  return (images ?? [])
    .map((image) => (isObject(image) && typeof image.url === "string" ? stripTrackingUrl(image.url) : null))
    .filter((url): url is string => url !== null)
    .sort((a, b) => a.localeCompare(b));
}

function canonicalVariant(raw: unknown): JsonObject {
  const variant = isObject(raw) ? raw : {};
  return {
    externalId: requiredText(variant.externalId),
    sku: nullableText(variant.sku),
    name: nullableText(variant.name),
    colorName: nullableText(variant.colorName),
    colorHex: nullableText(variant.colorHex),
    size: nullableText(variant.size),
    inStock: Boolean(variant.inStock),
    attributes: sortJsonDeep(variant.attributes ?? {}),
    imageUrls: canonicalImageUrls(Array.isArray(variant.images) ? variant.images : []),
  };
}

function canonicalVariants(variants: readonly unknown[]): JsonObject[] {
  return variants
    .map(canonicalVariant)
    .sort((a, b) => String(a.externalId).localeCompare(String(b.externalId)));
}

function canonicalCategory(product: ContentHashProduct): unknown {
  if (product.canonicalCategory !== undefined) {
    return sortJsonDeep(product.canonicalCategory);
  }
  return null;
}

function canonicalContent(product: ContentHashProduct): JsonObject {
  return {
    name: requiredText(product.name),
    brand: nullableText(product.brand),
    sellerId: product.sellerId ?? null,
    sellerName: nullableText(product.sellerName),
    canonicalUrl: stripTrackingUrl(product.canonicalUrl),
    sponsored: Boolean(product.sponsored),
    attributes: sortJsonDeep(product.attributes ?? {}),
    variants: canonicalVariants(product.variants),
    imageUrls: canonicalImageUrls(product.images),
    canonicalCategory: canonicalCategory(product),
  };
}

export function computeContentIdentityHashV1(product: ContentHashProduct): `sha256:${typeof CONTENT_IDENTITY_HASH_VERSION}:${string}` {
  const canonical = JSON.stringify(canonicalContent(product));
  const hex = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `sha256:${CONTENT_IDENTITY_HASH_VERSION}:${hex}`;
}
