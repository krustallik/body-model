import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { sameStoredContent, storedRowMatches } from "@/lib/stored-row";

describe("stored row comparison", () => {
  const stored = {
    name: "a", count: 3, empty: null, at: new Date("2026-08-21T10:00:00.000Z"),
    distance: new Prisma.Decimal("4.1235"), json: { b: [1, { c: 0.1 }], a: "x" },
  };

  it("matches when the write would change nothing", () => {
    expect(storedRowMatches(stored, {
      name: "a", count: 3, empty: null, at: new Date("2026-08-21T10:00:00.000Z"),
      distance: 4.12349, json: { a: "x", b: [1, { c: 0.1 }] }, untouched: undefined,
    })).toBe(true);
  });

  it.each([
    [{ name: "b" }], [{ count: null }], [{ empty: 0 }], [{ at: new Date("2026-08-21T10:00:00.001Z") }],
    [{ distance: 4.1236 }], [{ json: { b: [1, { c: 0.2 }], a: "x" } }], [{ json: { b: [1, { c: 0.1 }] } }],
    [{ json: { b: [1], a: "x" } }], [{ notSelected: 1 }],
  ])("does not match %j", (next) => expect(storedRowMatches(stored, next)).toBe(false));

  it("does not match a row that is not stored", () => {
    expect(storedRowMatches(undefined, { name: "a" })).toBe(false);
    expect(storedRowMatches(null, {})).toBe(false);
  });

  it("ignores only the last digit of a float that Prisma returns rounded", () => {
    expect(sameStoredContent(241.8730736101209, 241.87307361012085)).toBe(true);
    expect(sameStoredContent(-0, 0)).toBe(true);
    expect(sameStoredContent(241.8730736101209, 241.8730736102)).toBe(false);
    expect(sameStoredContent([1], { 0: 1 })).toBe(false);
  });
});
