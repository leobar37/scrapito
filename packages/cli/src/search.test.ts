import { describe, expect, test } from "bun:test";
import { allStoreIds, parseStoreList } from "./search.ts";

describe("parseStoreList", () => {
  test("defaults to every store when unset", () => {
    expect(parseStoreList(undefined)).toEqual(allStoreIds());
  });

  test("parses a comma-separated list", () => {
    expect(parseStoreList("promart-pe,oechsle-pe")).toEqual(["promart-pe", "oechsle-pe"]);
  });

  test("trims whitespace around store ids", () => {
    expect(parseStoreList(" promart-pe , ripley-pe ")).toEqual(["promart-pe", "ripley-pe"]);
  });

  test("rejects an unknown store id", () => {
    expect(() => parseStoreList("promart-pe,not-a-store")).toThrow(/unknown store/);
  });
});
