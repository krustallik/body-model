// Pure look of the streak flame: one tier per 10 days in a row, capped at 100 days.
// Tier 0 covers 1-9 days (small orange flame); tier 10 is 100+ days (largest, deep red).

export const FLAME_MAX_TIER = 10;
const DAYS_PER_TIER = 10;

const SIZE_MIN_REM = 2.1;
const SIZE_MAX_REM = 4.3;

type Rgb = readonly [number, number, number];
const OUTER_FROM: Rgb = [242, 150, 56];
const OUTER_TO: Rgb = [184, 16, 30];
const INNER_FROM: Rgb = [255, 208, 90];
const INNER_TO: Rgb = [255, 112, 64];

export type FlameLook = {
  /** 0 = no streak (grey flame); 1-11 = streak tiers 0-10 shifted by one. */
  tier: number;
  sizeRem: number;
  outer: string;
  inner: string;
  /** Glow strength from 0 to 1; 0 draws no glow. */
  glow: number;
  flicker: boolean;
};

export function flameTier(streak: number): number {
  if (!Number.isFinite(streak) || streak <= 0) return 0;
  return Math.min(FLAME_MAX_TIER, Math.floor(streak / DAYS_PER_TIER)) + 1;
}

function mix(from: Rgb, to: Rgb, t: number): string {
  const channel = (index: number) => Math.round(from[index] + (to[index] - from[index]) * t);
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)})`;
}

export function flameLook(streak: number): FlameLook {
  const tier = flameTier(streak);
  if (tier === 0) return { tier, sizeRem: SIZE_MIN_REM, outer: "#36403c", inner: "#4a5652", glow: 0, flicker: false };
  const progress = (tier - 1) / FLAME_MAX_TIER;
  return {
    tier,
    sizeRem: Number((SIZE_MIN_REM + (SIZE_MAX_REM - SIZE_MIN_REM) * progress).toFixed(2)),
    outer: mix(OUTER_FROM, OUTER_TO, progress),
    inner: mix(INNER_FROM, INNER_TO, progress),
    glow: progress,
    flicker: tier >= 4,
  };
}
