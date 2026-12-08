import { latestCompletedLocalDate } from "./model-calendar";

/** Days behind the last completed local day that still count as a soft, non-blocking note. */
export const MODEL_SOFT_STALE_MAX_DAYS = 7;

export type ModelFreshnessBand = "current" | "soft-stale" | "stale" | "unknown";

export type ModelFreshness = {
  latestModeledDate: string | null;
  latestCompletedDate: string | null;
  daysBehind: number | null;
  band: ModelFreshnessBand;
};

type ModelStatusLike = {
  latestModeledDate: string | null;
  timezone?: string | null;
};

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

/**
 * Describes how far the saved model lags behind the last completed local day.
 * Freshness is informational: it never gates a forecast and never implies a
 * replay. Unknown timezone or missing saved days stay "unknown", not zero.
 */
export function modelFreshness(status: ModelStatusLike, now: Date): ModelFreshness {
  if (!status.timezone || status.latestModeledDate === null) {
    return {
      latestModeledDate: status.latestModeledDate,
      latestCompletedDate: null,
      daysBehind: null,
      band: "unknown",
    };
  }
  const latestCompletedDate = latestCompletedLocalDate(now, status.timezone);
  const daysBehind = Math.max(0, dayNumber(latestCompletedDate) - dayNumber(status.latestModeledDate));
  const band: ModelFreshnessBand = daysBehind === 0
    ? "current"
    : daysBehind <= MODEL_SOFT_STALE_MAX_DAYS
      ? "soft-stale"
      : "stale";
  return { latestModeledDate: status.latestModeledDate, latestCompletedDate, daysBehind, band };
}

/**
 * Only a profile with no saved model days needs a first initialization. A
 * model that is merely behind is served from its last saved state instead.
 */
export function needsFirstModelInitialization(status: { daysModeled: number; latestModeledDate: string | null }): boolean {
  return status.daysModeled === 0 || status.latestModeledDate === null;
}
