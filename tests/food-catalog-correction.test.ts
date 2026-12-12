import { describe, expect, it } from "vitest";
import { chooseCorrection, editDistance } from "@/modules/food-catalog/food-catalog-correction";

const c = (word: string, freq: number, sim: number) => ({ word, freq, sim });

describe("food catalog word correction", () => {
  it("measures edit distance over insert, delete and substitute", () => {
    expect(editDistance("kefer", "kefir")).toBe(1);
    expect(editDistance("aple", "apple")).toBe(1);
    expect(editDistance("cocacola", "cola")).toBe(4);
    expect(editDistance("same", "same")).toBe(0);
  });

  it("corrects a rare word by similarity to a frequent word", () => {
    expect(chooseCorrection("nutela", 3, [c("nutella", 674, 0.67), c("nut", 10623, 0.4)])).toBe("nutella");
  });

  it("corrects a rare word one edit away from a frequent word when similarity is too low", () => {
    // kefer and kefir share only 3 of 9 trigrams: below the similarity threshold, one letter apart.
    expect(chooseCorrection("kefer", 0, [c("kefir", 2458, 0.33), c("ker", 468, 0.43)])).toBe("kefir");
  });

  it("never corrects a common word, a short word, or a word with no close frequent neighbour", () => {
    expect(chooseCorrection("miss", 562, [c("miso", 2007, 0.43)])).toBe("miss");
    expect(chooseCorrection("ker", 0, [c("kefir", 2458, 0.3)])).toBe("ker");
    expect(chooseCorrection("zzyzx", 0, [c("zebra", 500, 0.2)])).toBe("zzyzx");
  });

  it("ignores neighbours used too rarely to trust", () => {
    expect(chooseCorrection("kefer", 0, [c("kefie", 5, 0.4)])).toBe("kefer");
  });
});
