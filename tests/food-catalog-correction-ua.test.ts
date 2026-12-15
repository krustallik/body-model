import { describe, expect, it } from "vitest";
import { chooseCorrection, CATALOG_THRESHOLDS } from "@/modules/food-catalog/food-catalog-correction";
import { chooseUkrainianCorrection, isUkrainianWord, UA_CORRECTION_THRESHOLDS } from "@/modules/food-catalog/food-catalog-correction-ua";

const near = (word: string, freq: number, sim: number) => ({ word, freq, sim });

describe("Ukrainian typo correction", () => {
  it("corrects a rare misspelling to the frequent neighbour", () => {
    expect(chooseUkrainianCorrection("шоклад", 0, [near("шоколад", 900, 0.7), near("шоколадний", 200, 0.5)])).toBe("шоколад");
  });

  it("takes a one-letter neighbour when similarity is low", () => {
    expect(chooseUkrainianCorrection("молоко", 0, [near("молоко", 5000, 1)])).toBe("молоко"); // itself is never a correction
    expect(chooseUkrainianCorrection("моложо", 0, [near("молоко", 5000, 0.3)])).toBe("молоко");
  });

  it("leaves a real word alone, however many close neighbours it has", () => {
    expect(chooseUkrainianCorrection("кефір", UA_CORRECTION_THRESHOLDS.commonWord, [near("кефіру", 900, 0.8)])).toBe("кефір");
  });

  it("does not replace a word with a rarer one or one below the correction floor", () => {
    expect(chooseUkrainianCorrection("шоклад", 10, [near("шоколад", 5, 0.8)])).toBe("шоклад");
    expect(chooseUkrainianCorrection("шоклад", 0, [near("шоколад", UA_CORRECTION_THRESHOLDS.minCorrectionFreq - 1, 0.8)])).toBe("шоклад");
  });

  it("never touches a word shorter than four letters", () => {
    expect(chooseUkrainianCorrection("сыр", 0, [near("сир", 9000, 0.9)])).toBe("сыр");
    expect(chooseUkrainianCorrection("мед", 0, [near("мєд", 9000, 0.9)])).toBe("мед");
  });

  it("keeps the word as typed with no close frequent neighbour", () => {
    expect(chooseUkrainianCorrection("кардамон", 0, [near("шоколад", 900, 0.1)])).toBe("кардамон");
    expect(chooseUkrainianCorrection("кардамон", 0, [])).toBe("кардамон");
  });

  it("keeps Latin and mixed words out of the Ukrainian path", () => {
    expect(isUkrainianWord("шоколад")).toBe(true);
    expect(isUkrainianWord("з'їсти")).toBe(true);
    expect(isUkrainianWord("choclate")).toBe(false);
    expect(isUkrainianWord("шoколад")).toBe(false); // a Latin o among Cyrillic letters
    expect(chooseUkrainianCorrection("choclate", 0, [near("chocolate", 900, 0.9)])).toBe("choclate");
  });

  it("leaves the catalog correction as it was: default thresholds are the catalog's", () => {
    expect(CATALOG_THRESHOLDS).toEqual({ commonWord: 50, minCorrectionFreq: 100, minSimilarity: 0.45, minLength: 4 });
    expect(chooseCorrection("choclate", 0, [near("chocolate", 150, 0.7)])).toBe("chocolate");
    expect(chooseCorrection("choclate", 0, [near("chocolate", 80, 0.7)])).toBe("choclate");
  });
});
