import { describe, expect, test } from "bun:test";
import { centsToSoles, formatPEN, solesToCents } from "./money.ts";

describe("centsToSoles", () => {
  test("converts céntimos to soles", () => {
    expect(centsToSoles(3461)).toBe(34.61);
  });

  test("passes through null/undefined", () => {
    expect(centsToSoles(null)).toBeNull();
    expect(centsToSoles(undefined)).toBeNull();
  });

  test("rounds fractional céntimos", () => {
    expect(centsToSoles(100.6)).toBe(1.01);
  });
});

describe("solesToCents", () => {
  test("converts soles to céntimos", () => {
    expect(solesToCents(34.61)).toBe(3461);
  });

  test("rounds floating point noise", () => {
    expect(solesToCents(19.9)).toBe(1990);
  });
});

describe("formatPEN", () => {
  test("formats with two decimals and the S/ prefix", () => {
    expect(formatPEN(3461)).toBe("S/ 34.61");
  });

  test("returns a dash for missing price", () => {
    expect(formatPEN(null)).toBe("-");
    expect(formatPEN(undefined)).toBe("-");
  });
});
