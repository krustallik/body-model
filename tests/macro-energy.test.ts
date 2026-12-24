import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmMacroEnergy } from "@/app/calorie-diary/diary-shared";
import { macroEnergyAboveCalories } from "@/modules/calorie-diary/macro-energy";

const food = (caloriesKcal: number | null, proteinG: number, fatG: number, carbsG: number) => ({ caloriesKcal, proteinG, fatG, carbsG });

describe("calories against macros", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("finds calories that miss a digit", () => {
    expect(macroEnergyAboveCalories(food(100, 50, 50, 50))).toBe(850);
  });

  it("accepts rounded labels, fibre-rich food, alcohol and unknown values", () => {
    expect(macroEnergyAboveCalories(food(520, 30, 20, 60))).toBeNull();
    expect(macroEnergyAboveCalories(food(35, 3, 0.5, 9))).toBeNull();
    expect(macroEnergyAboveCalories(food(230, 0, 0, 0))).toBeNull();
    expect(macroEnergyAboveCalories(food(null, 50, 50, 50))).toBeNull();
  });

  it("asks only when the numbers do not fit, and the person decides", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("window", { confirm });
    expect(confirmMacroEnergy(food(850, 50, 50, 50), true)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(confirmMacroEnergy(food(100, 50, 50, 50), true)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("850"));
  });
});
