import { describe, expect, test } from "bun:test";
import { stripTrackingUrl } from "./strip-tracking.ts";

describe("stripTrackingUrl", () => {
  test("removes the v1 closed tracking list and any utm_* parameter", () => {
    const stripped = stripTrackingUrl(
      "https://simple.ripley.com.pe/p?keep=1&utm_source=a&utm_medium=b&utm_campaign=c&utm_term=d&utm_content=e&gclid=f&fbclid=g&msclkid=h&_ga=i&mc_cid=j&mc_eid=k&yclid=l",
    );

    expect(stripped).toBe("https://simple.ripley.com.pe/p?keep=1");
  });

  test("keeps path, hash, and non-tracking query parameters", () => {
    expect(stripTrackingUrl("https://www.promart.pe/tools/drill?sku=42&sort=price#details")).toBe(
      "https://www.promart.pe/tools/drill?sku=42&sort=price#details",
    );
  });
});
