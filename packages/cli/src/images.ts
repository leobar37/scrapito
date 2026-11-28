import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProductRow } from "./rows.ts";
import { USER_AGENT } from "./http.ts";

const EXT_BY_CONTENT_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
};

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "product"
  );
}

export interface DownloadImagesResult {
  requested: number;
  downloaded: number;
  failed: { row: ProductRow; error: string }[];
}

/** Downloads the first image of each row (one HTTP GET per product, capped by
 * `limit`) into `outDir`. No retries, no concurrency — an on-demand, best-effort
 * grab for a handful of candidate products, not a crawl. */
export async function downloadImages(rows: ProductRow[], outDir: string, limit: number): Promise<DownloadImagesResult> {
  mkdirSync(outDir, { recursive: true });
  const targets = rows.filter((row) => row.imageUrl != null).slice(0, limit);
  const failed: DownloadImagesResult["failed"] = [];
  let downloaded = 0;
  let index = 0;
  for (const row of targets) {
    index += 1;
    try {
      const res = await fetch(row.imageUrl as string, { headers: { "user-agent": USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "image/jpeg";
      const ext = EXT_BY_CONTENT_TYPE[contentType] ?? "jpg";
      const bytes = new Uint8Array(await res.arrayBuffer());
      const filename = `${String(index).padStart(2, "0")}-${row.store}-${slugify(row.name)}.${ext}`;
      writeFileSync(join(outDir, filename), bytes);
      downloaded += 1;
    } catch (err) {
      failed.push({ row, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { requested: targets.length, downloaded, failed };
}
