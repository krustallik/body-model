/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from "vitest";
import { readRecentFoodsCache, writeRecentFoodsCache } from "@/app/calorie-diary/diary-shared";

const key = "bodycast.recentFoods.v1";
const snapshot = { amount: 45, unit: "g", portionLabel: null, portionCount: null };

describe("recent foods cache on this device", () => {
  beforeEach(() => window.localStorage.clear());

  it("keeps the last-amount snapshot, so the editor starts from the amount typed last before the server answers", () => {
    const product = { name: "Oats", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 380, proteinGPer100: 13, fatGPer100: 7, carbsGPer100: 68, lastEntry: snapshot };
    writeRecentFoodsCache([product as never]);
    expect(window.localStorage.getItem(key)).toContain("lastEntry");
    expect(readRecentFoodsCache()?.[0]?.lastEntry).toEqual(snapshot);
  });

  it("is replaced by the server's list on every open, so the cached amount is only the first moment", () => {
    window.localStorage.setItem(key, JSON.stringify([{ name: "Oats", lastEntry: snapshot }]));
    expect(readRecentFoodsCache()?.[0]?.lastEntry).toEqual(snapshot);
  });
});
