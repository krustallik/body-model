import { describe, expect, it } from "vitest";
import { isUsOnlyPortionLabel, localizePortionLabel, parsePortionLabel } from "@/modules/food-catalog/portion-units";

describe("isUsOnlyPortionLabel", () => {
  it("drops the American-only measures", () => {
    for (const label of ["1 fl oz", "1 oz (28 g)", "2 fluid ounces", "1 lb", "1 pound", "1 gallon", "1 quart", "1 pint", "8 Fl. Oz."]) {
      expect(isUsOnlyPortionLabel(label), label).toBe(true);
    }
  });

  it("drops the USDA spellings of the same measures", () => {
    for (const label of ["1 ONZ (28 g)", "2 ONZ", "8 OZA (240 ml)", "12 OZA", "4 ozs (112 g)", "4 ozz (112 g)", "12 fl (355 ml)", "8 FL OZ", "1 PT", "1.25 PT", "16 gal", "1 fluid oz", "1 ozl (28 g)", "4 ozes (112 g)", "4 ozzie (112 g)", "1.6 ozi (46 g)"]) {
      expect(isUsOnlyPortionLabel(label), label).toBe(true);
    }
  });

  it("keeps words that only contain those letters", () => {
    for (const label of ["1 gyoza (28 g)", "1 cup mozzarella", "1 pot", "1 link"]) {
      expect(isUsOnlyPortionLabel(label), label).toBe(false);
    }
  });

  it("keeps words in other languages that start with those letters", () => {
    for (const label of ["1 flødeboller (18 g)", "3 flûtes 23 g", "une flûte de 12cl", "1 Wing / Flügel (79 g)", "1 fläsklägg (400 g)", "1 hálf flök (542 g)"]) {
      expect(isUsOnlyPortionLabel(label), label).toBe(false);
    }
  });

  it("drops a measure next to punctuation or brackets", () => {
    for (const label of ["1 oz·(28 g)", "4 oz. (112 g)", "(1 ONZ)", "28 g (1 ONZ)"]) {
      expect(isUsOnlyPortionLabel(label), label).toBe(true);
    }
  });

  it("keeps the measures the app still uses", () => {
    for (const label of ["1 cup (240 ml)", "1 tbsp", "1 tsp", "1 large", "1 extra large", "1 can (355 ml)", "1 bottle", "30 g", "1 slice"]) {
      expect(isUsOnlyPortionLabel(label), label).toBe(false);
    }
  });
});

describe("parsePortionLabel", () => {
  it("reads the count and the known unit, ignoring the parenthesis", () => {
    expect(parsePortionLabel("2 large")).toEqual({ count: "2", phrase: "large" });
    expect(parsePortionLabel("1 cup (240 ml)")).toEqual({ count: "1", phrase: "cup" });
    expect(parsePortionLabel("1/2 cup")).toEqual({ count: "1/2", phrase: "cup" });
    expect(parsePortionLabel("1,5 can")).toEqual({ count: "1,5", phrase: "can" });
  });

  it("leaves an unknown unit without a phrase", () => {
    expect(parsePortionLabel("1 NLEA serving")).toEqual({ count: "1", phrase: null });
    expect(parsePortionLabel("100 g")).toEqual({ count: "100", phrase: null });
  });
});

describe("localizePortionLabel", () => {
  it("keeps the source label in English", () => {
    expect(localizePortionLabel("1 extra large", false)).toBe("1 extra large");
    expect(localizePortionLabel("1 cup (240 ml)", false)).toBe("1 cup (240 ml)");
  });

  it("names a known unit in Ukrainian and keeps the count", () => {
    expect(localizePortionLabel("1 cup (240 ml)", true)).toBe("1 склянка");
    expect(localizePortionLabel("2 large egg", true)).toBe("2 велике яйце");
    expect(localizePortionLabel("1 tbsp", true)).toBe("1 ст. л.");
    expect(localizePortionLabel("1/2 can", true)).toBe("1/2 банка");
  });

  it("returns an unknown label unchanged in either language", () => {
    expect(localizePortionLabel("1 NLEA serving", true)).toBe("1 NLEA serving");
  });
});
