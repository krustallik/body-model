import { describe, expect, it } from "vitest";
import { FLAME_MAX_TIER, flameLook, flameTier } from "../src/app/calorie-diary/diary-streak-flame";

describe("streak flame", () => {
  it("is grey and unglowing without a streak", () => {
    const look = flameLook(0);
    expect(look.tier).toBe(0);
    expect(look.glow).toBe(0);
    expect(look.flicker).toBe(false);
  });

  it("steps up once per 10 days and stops at 100", () => {
    expect(flameTier(1)).toBe(1);
    expect(flameTier(9)).toBe(1);
    expect(flameTier(10)).toBe(2);
    expect(flameTier(19)).toBe(2);
    expect(flameTier(99)).toBe(FLAME_MAX_TIER);
    expect(flameTier(100)).toBe(FLAME_MAX_TIER + 1);
    expect(flameTier(100)).toBe(flameTier(1000));
  });

  it("grows and reddens with every tier", () => {
    const sizes = [1, 10, 50, 100].map((days) => flameLook(days).sizeRem);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(new Set(sizes).size).toBe(sizes.length);
    const red = (days: number) => Number(/rgb\((\d+) (\d+)/.exec(flameLook(days).outer)?.[2]);
    expect(red(100)).toBeLessThan(red(1));
    expect(flameLook(100).sizeRem).toBeGreaterThan(flameLook(1).sizeRem);
  });

  it("starts flickering at 10 days", () => {
    expect(flameLook(9).flicker).toBe(false);
    expect(flameLook(10).flicker).toBe(true);
    expect(flameLook(100).flicker).toBe(true);
  });

  it("treats bad input as no streak", () => {
    expect(flameTier(Number.NaN)).toBe(0);
    expect(flameTier(-3)).toBe(0);
  });
});
