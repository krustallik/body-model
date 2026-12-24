import { describe, expect, it } from "vitest";
import { estimateMorningWeight, gutContentKg, type MorningWeightDay } from "@/model/morning-weight/morning-weight-state-v1";

const filter = { measurementNoiseVarianceKg2: 0.25, processNoiseVarianceKg2PerDay: 0.01 };
const REFERENCE = 2_300;
const noise = (index: number) => 0.4 * Math.sin(index * 12.9898 + 4);

/** A person whose scale shows yesterday's food: `gut` kg per 1000 kcal above the reference. */
function person(input: { days: number; gut?: number; burnError?: number; noisy?: boolean; missing?: number[] }): { days: MorningWeightDay[]; level: number[] } {
  let level = 90;
  let eatenYesterday = REFERENCE;
  const levels: number[] = [];
  const days = Array.from({ length: input.days }, (_, day) => {
    levels.push(level);
    const caloriesKcal = REFERENCE + 900 * Math.sin(day * 1.7);
    const weightChangeKg = (caloriesKcal - 2_600) / 7_700;
    const morningWeightKg = level + (input.gut ?? 0) * (eatenYesterday - REFERENCE) / 1_000 + (input.noisy ? noise(day) : 0);
    level += weightChangeKg - (input.burnError ?? 0) / 7_700;
    eatenYesterday = caloriesKcal;
    return { day, weightChangeKg: input.missing?.includes(day) ? null : weightChangeKg, caloriesKcal, morningWeightKg };
  });
  return { days, level: levels };
}
const estimate = (days: MorningWeightDay[], onDay = days.at(-1)!.day) => (
  estimateMorningWeight({ days, onDay, referenceCaloriesKcal: REFERENCE, filter })!
);

describe("morning weight state v1", () => {
  it("compares a morning reading with the day before it, not with the same day's food", () => {
    const { days, level } = person({ days: 60 });
    const state = estimate(days);
    expect(state.levelKg).toBeCloseTo(level.at(-1)!, 2);
    expect(state.gutKgPer1000Kcal).toBeCloseTo(0, 1);
  });

  it("learns how much of yesterday's food the scale still shows", () => {
    const { days, level } = person({ days: 90, gut: 0.3, noisy: true });
    const state = estimate(days);
    expect(state.gutKgPer1000Kcal).toBeGreaterThan(0.2);
    expect(state.gutKgPer1000Kcal).toBeLessThan(0.4);
    expect(Math.abs(state.levelKg - level.at(-1)!)).toBeLessThan(0.3);
    expect(gutContentKg(state, REFERENCE)).toBe(0);
  });

  it("is not moved by one odd reading as much as the reading itself", () => {
    const { days } = person({ days: 60, noisy: true });
    const usual = estimate(days).levelKg;
    const odd = estimate(days.map((day, index) => (index === 59 ? { ...day, morningWeightKg: day.morningWeightKg! + 1.2 } : day)));
    expect(odd.levelKg - usual).toBeLessThan(0.35);
  });

  it("uses only readings up to the requested morning", () => {
    const { days } = person({ days: 40, noisy: true });
    expect(estimate(days, 30)).toEqual(estimate(days.slice(0, 31), 30));
  });

  it("trusts the next reading more after unrecorded days, and grows less certain only gradually", () => {
    const { days } = person({ days: 80, gut: 0.3 });
    const jump = (missing: number[]) => {
      const state = estimate([
        ...days.map((day) => (missing.includes(day.day) ? { ...day, weightChangeKg: null, caloriesKcal: null } : day)),
        { day: 80, weightChangeKg: null, caloriesKcal: null, morningWeightKg: days[79]!.morningWeightKg! + 3 },
      ]);
      return state.levelKg - estimate(days).levelKg;
    };
    expect(jump([77, 78, 79])).toBeGreaterThan(jump([]) + 0.5);
    const week = estimateMorningWeight({ days, onDay: 87, referenceCaloriesKcal: REFERENCE, filter })!;
    expect(Math.sqrt(week.levelVarianceKg2)).toBeGreaterThan(1);
    expect(Math.sqrt(week.levelVarianceKg2)).toBeLessThan(2);
    expect(week.gutKgPer1000Kcal).toBeGreaterThan(0.2);
  });

  it("reports a larger burn error for a person the formulas miss, without changing the level", () => {
    const fits = estimate(person({ days: 90, noisy: true }).days);
    const misses = estimate(person({ days: 90, noisy: true, burnError: 400 }).days);
    expect(misses.burnErrorSdKcalPerDay).toBeGreaterThan(fits.burnErrorSdKcalPerDay + 100);
    expect(fits.burnErrorSdKcalPerDay).toBeGreaterThan(0);
  });

  it("returns nothing without a reading and rejects unusable input", () => {
    expect(estimateMorningWeight({ days: [], onDay: 1, referenceCaloriesKcal: REFERENCE, filter })).toBeNull();
    const { days } = person({ days: 3 });
    expect(() => estimate([days[1]!, days[0]!, days[2]!])).toThrow(RangeError);
    expect(() => estimateMorningWeight({ days, onDay: 2, referenceCaloriesKcal: Number.NaN, filter })).toThrow(RangeError);
  });
});
