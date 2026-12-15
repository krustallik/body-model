import { describe, expect, it } from "vitest";
import { chooseCorrection, CATALOG_THRESHOLDS } from "@/modules/food-catalog/food-catalog-correction";
import { chooseUkrainianCorrection, editDistanceWithSwap, isUkrainianWord } from "@/modules/food-catalog/food-catalog-correction-ua";

const near = (word: string, freq: number) => ({ word, freq });

describe("Ukrainian typo correction", () => {
  it("corrects a one-letter misspelling to the frequent neighbour", () => {
    expect(chooseUkrainianCorrection("шоклад", 0, [near("шоколад", 900)])).toBe("шоколад");
  });

  it("corrects a swap of two neighbouring letters", () => {
    expect(chooseUkrainianCorrection("шоколда", 0, [near("шоколад", 900)])).toBe("шоколад");
  });

  it("does not correct a two-letter difference", () => {
    expect(chooseUkrainianCorrection("шоцлад", 0, [near("шоколад", 900)])).toBe("шоцлад");
  });

  it("never corrects a word the glossary already knows, however close its neighbours are", () => {
    expect(chooseUkrainianCorrection("кефір", 5, [near("кефіру", 900)])).toBe("кефір");
  });

  it("ignores candidates below the frequency floor", () => {
    expect(chooseUkrainianCorrection("шоклад", 0, [near("шоколад", 1)])).toBe("шоклад");
  });

  it("keeps the word as typed when two neighbours are close in frequency", () => {
    expect(chooseUkrainianCorrection("шоклад", 0, [near("шоколад", 100), near("шокалад", 60)])).toBe("шоклад");
  });

  it("chooses the most frequent neighbour when it clearly dominates", () => {
    expect(chooseUkrainianCorrection("шоклад", 0, [near("шоколад", 900), near("шокалад", 100)])).toBe("шоколад");
  });

  it("never touches a word shorter than four letters", () => {
    expect(chooseUkrainianCorrection("сыр", 0, [near("сир", 9000)])).toBe("сыр");
  });

  it("keeps Latin and mixed words out of the Ukrainian path", () => {
    expect(isUkrainianWord("шоколад")).toBe(true);
    expect(isUkrainianWord("з'їсти")).toBe(true);
    expect(isUkrainianWord("choclate")).toBe(false);
    expect(isUkrainianWord("шoколад")).toBe(false); // a Latin o among Cyrillic letters
    expect(chooseUkrainianCorrection("choclate", 0, [near("chocolate", 900)])).toBe("choclate");
  });

  it("measures one edit, a swap as one, and anything further as its full distance", () => {
    expect(editDistanceWithSwap("шоклад", "шоколад")).toBe(1);
    expect(editDistanceWithSwap("ab", "ba")).toBe(1);
    expect(editDistanceWithSwap("кот", "код")).toBe(1);
    expect(editDistanceWithSwap("abc", "xyz")).toBe(3);
  });

  it("leaves the catalog correction as it was: default thresholds are the catalog's", () => {
    expect(CATALOG_THRESHOLDS).toEqual({ commonWord: 50, minCorrectionFreq: 100, minSimilarity: 0.45, minLength: 4 });
    expect(chooseCorrection("choclate", 0, [{ word: "chocolate", freq: 150, sim: 0.7 }])).toBe("chocolate");
    expect(chooseCorrection("choclate", 0, [{ word: "chocolate", freq: 80, sim: 0.7 }])).toBe("choclate");
  });
});
