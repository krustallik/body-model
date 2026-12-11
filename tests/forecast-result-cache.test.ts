import { describe, expect, it } from "vitest";
import { readResultCache, writeResultCache } from "@/modules/browser-settings/result-cache";
import { summarizeEnergyOverPeriod } from "@/modules/model-forecast/forecast-ui";
import type { PredictiveSummary } from "@/modules/model-forecast/forecast.types";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => data[key] ?? null,
    setItem: (key: string, value: string) => { data[key] = value; },
    removeItem: (key: string) => { delete data[key]; },
  };
}
const isNumberBox = (value: unknown): value is { n: number } => typeof value === "object" && value !== null && typeof (value as { n?: unknown }).n === "number";

describe("result cache", () => {
  it("round-trips a value with its save time", () => {
    const storage = memoryStorage();
    expect(writeResultCache("k", { n: 3 }, new Date("2026-12-11T10:00:00.000Z"), storage)).toBe(true);
    expect(readResultCache("k", isNumberBox, storage)).toEqual({ value: { n: 3 }, savedAt: "2026-12-11T10:00:00.000Z" });
  });
  it("ignores corrupt, wrong-version and invalid entries", () => {
    expect(readResultCache("k", isNumberBox, memoryStorage({ k: "{oops" }))).toBeNull();
    expect(readResultCache("k", isNumberBox, memoryStorage({ k: JSON.stringify({ version: 99, savedAt: "x", value: { n: 1 } }) }))).toBeNull();
    expect(readResultCache("k", isNumberBox, memoryStorage({ k: JSON.stringify({ version: 1, savedAt: "x", value: { n: "no" } }) }))).toBeNull();
    expect(readResultCache("missing", isNumberBox, memoryStorage())).toBeNull();
  });
  it("reports failure instead of throwing when storage is full", () => {
    const full = { setItem: () => { throw new Error("quota"); } };
    expect(writeResultCache("k", { n: 1 }, new Date(), full)).toBe(false);
  });
});

describe("summarizeEnergyOverPeriod", () => {
  const summary = (value: number): PredictiveSummary => ({ mean: value, p05: value - 40, p25: value - 20, median: value, p75: value + 20, p95: value + 40 });
  const day = (intake: number, tdee: number) => ({
    energyIntakeKcal: summary(intake), tdeeKcalPerDay: summary(tdee), dynamicRmrKcalPerDay: summary(1700), netActivityKcalPerDay: summary(tdee - 1700),
  });
  it("averages each daily value over the whole period", () => {
    const result = summarizeEnergyOverPeriod({ dates: [day(2000, 2400), day(2200, 2600), day(2400, 2800)] } as never);
    expect(result?.intake.median).toBe(2200);
    expect(result?.intake.p25).toBe(2180);
    expect(result?.tdee.median).toBe(2600);
    expect(result?.movementBurn.median).toBe(900);
  });
  it("returns null for an empty period", () => {
    expect(summarizeEnergyOverPeriod({ dates: [] })).toBeNull();
  });
});
