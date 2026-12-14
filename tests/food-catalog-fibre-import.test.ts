import { describe, expect, it } from "vitest";
import { fibreImportRowOf } from "@/modules/food-catalog/fibre-import";

describe("fibre in a normalized catalog line", () => {
  it("keeps a stated zero as zero", () => {
    expect(fibreImportRowOf('{"id":"usda-branded:1","fibreG":0}', 1)).toEqual({ id: "usda-branded:1", fibreG: 0 });
  });
  it("keeps a stated value", () => {
    expect(fibreImportRowOf('{"id":"uk-cofid-2021:1","fibreG":3.5}', 1)).toEqual({ id: "uk-cofid-2021:1", fibreG: 3.5 });
  });
  it("returns nothing for a record without fibre, so unknown is never written as zero", () => {
    expect(fibreImportRowOf('{"id":"open-food-facts:1","fibreG":null}', 1)).toBeNull();
    expect(fibreImportRowOf('{"id":"open-food-facts:2"}', 2)).toBeNull();
  });
  it("refuses a bad line instead of guessing", () => {
    expect(() => fibreImportRowOf('{"fibreG":1}', 3)).toThrow(/Line 3: missing id/);
    expect(() => fibreImportRowOf('{"id":"x","fibreG":-1}', 4)).toThrow(/Line 4: invalid fibreG/);
    expect(() => fibreImportRowOf('{"id":"x","fibreG":"2"}', 5)).toThrow(/Line 5: invalid fibreG/);
    expect(() => fibreImportRowOf('not json', 6)).toThrow();
  });
});
