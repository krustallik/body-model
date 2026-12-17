import { describe, expect, it } from "vitest";
import { withExactMatchesFirst } from "@/modules/food-catalog/food-search-exact-first";

describe("withExactMatchesFirst", () => {
  it("puts an exact name match before the ranked list", () => {
    const exact = [{ id: "ua-ref-34" }];
    const ranked = [{ id: "usda-sr-legacy:171697" }, { id: "usda-sr-legacy:171698" }];

    expect(withExactMatchesFirst(exact, ranked).map((product) => product.id)).toEqual([
      "ua-ref-34",
      "usda-sr-legacy:171697",
      "usda-sr-legacy:171698",
    ]);
  });

  it("keeps the exact position of a product that is also ranked", () => {
    const exact = [{ id: "a" }];
    const ranked = [{ id: "b" }, { id: "a" }, { id: "c" }];

    expect(withExactMatchesFirst(exact, ranked).map((product) => product.id)).toEqual(["a", "b", "c"]);
  });

  it("keeps the order of several exact matches", () => {
    const exact = [{ id: "first" }, { id: "second" }];

    expect(withExactMatchesFirst(exact, [{ id: "ranked" }]).map((product) => product.id)).toEqual([
      "first",
      "second",
      "ranked",
    ]);
  });

  it("returns the ranked list unchanged when nothing matches exactly", () => {
    const ranked = [{ id: "x" }, { id: "y" }];

    expect(withExactMatchesFirst([], ranked)).toEqual(ranked);
  });
});
