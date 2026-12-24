import { addCalendarDays } from "./calendar-range";
import { latestCalibratedSeriesValue } from "@/modules/body-composition/inbody-calibrated-trend";
import type { DailyMetricDto, NightlySleepSummaryDto } from "./day.types";
import type { DashboardDto } from "./dashboard.types";

export type DashboardRecentRow = {
  date: string;
  weightKg: number | null;
  caloriesKcal: number | null;
  proteinG: number | null;
  steps: number | null;
  trainingDay: DashboardDto["todayTrainingDay"];
};

export type DashboardSparklinePoint = {
  date: string;
  value: number | null;
};

export type DashboardSparklineOverscanPoint = DashboardSparklinePoint & {
  /** 0..6 are visible calendar slots; negative values are left overscan, >=7 are right overscan. */
  slotIndex: number;
  inWindow: boolean;
};

export type DashboardSparklineSummary = {
  points: DashboardSparklinePoint[];
  /** Extended timeline including left/right overscan days for seamless edge-fading slide transitions. */
  extendedPoints?: DashboardSparklineOverscanPoint[];
  average: number | null;
  deltaFromAverage: number | null;
  nonNullCount: number;
};

export type DashboardMacroSplit = {
  proteinPct: number;
  fatPct: number;
  carbsPct: number;
  totalMacroKcal: number;
};

export type DashboardSleepSegment = {
  key: "deep" | "rem" | "light" | "awake";
  minutes: number;
  percent: number;
};

export type DashboardSleepVisual = {
  efficiencyPercent: number | null;
  segments: DashboardSleepSegment[];
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Merge event-only dates into the dashboard table without inventing metrics. */
export function dashboardRecentRows(dashboard: DashboardDto): DashboardRecentRow[] {
  const facts = new Map(dashboard.recentTrainingDays.map((fact) => [fact.date, fact]));
  const rows = new Map<string, DashboardRecentRow>();
  for (const day of dashboard.recentDays) {
    rows.set(day.date, {
      date: day.date,
      weightKg: day.weightKg,
      caloriesKcal: day.caloriesKcal,
      proteinG: day.proteinG,
      steps: day.steps,
      trainingDay: facts.get(day.date) ?? day.trainingDayFact ?? {
        date: day.date,
        eventCount: 0,
        durationMinutes: 0,
        hiddenEventCount: 0,
        events: [],
      },
    });
  }
  for (const fact of dashboard.recentTrainingDays) {
    if (fact.eventCount === 0 || rows.has(fact.date)) continue;
    rows.set(fact.date, {
      date: fact.date,
      weightKg: null,
      caloriesKcal: null,
      proteinG: null,
      steps: null,
      trainingDay: fact,
    });
  }
  return [...rows.values()].sort((left, right) => right.date.localeCompare(left.date));
}

export function dashboardTrainingMetricCaption(
  fact: DashboardDto["todayTrainingDay"],
  uk: boolean,
): string {
  if (fact.eventCount === 0) return uk ? "хв" : "min";
  const events = (uk ? "Подій" : "Events") + ": " + fact.eventCount;
  return fact.durationMinutes === null
    ? events + " · " + (uk ? "тривалість невідома" : "duration unknown")
    : events + " · " + (uk ? "хв" : "min");
}

/**
 * Resolve a 7-day sparkline window centered on `selectedDate` (`[selected - 3 .. selected + 3]`),
 * clamped at `todayDate` so future days are never shown.
 */
export function resolveCenteredSparklineWindow(
  selectedDate: string,
  todayDate: string,
): { from: string; to: string } {
  const candidateTo = addCalendarDays(selectedDate, 3);
  const to = candidateTo > todayDate ? todayDate : candidateTo;
  const from = addCalendarDays(to, -6);
  return { from, to };
}

/**
 * Build a chronological 7-day sparkline series and delta against its mean, plus optional left/right overscan points.
 * Food and steps of `unfinishedDate` (today) still grow, so that day is drawn but does not pull the mean down,
 * and it is not compared with finished days.
 */
export function buildDashboardSparkline(
  recentDays: readonly DailyMetricDto[],
  field: "weightKg" | "bodyFatPercent" | "caloriesKcal" | "steps",
  selectedDate: string,
  windowRange?: { from: string; to: string; overscanDays?: number },
  unfinishedDate?: string,
): DashboardSparklineSummary {
  let points: DashboardSparklinePoint[];
  let extendedPoints: DashboardSparklineOverscanPoint[] | undefined;
  if (windowRange) {
    const byDate = new Map(recentDays.map((day) => [day.date, day]));
    const overscan = windowRange.overscanDays ?? 0;
    points = [];
    extendedPoints = [];
    const extFrom = overscan > 0 ? addCalendarDays(windowRange.from, -overscan) : windowRange.from;
    const extTo = overscan > 0 ? addCalendarDays(windowRange.to, overscan) : windowRange.to;
    let slotIndex = -overscan;
    for (let cursor = extFrom; cursor <= extTo; cursor = addCalendarDays(cursor, 1), slotIndex += 1) {
      const raw = byDate.get(cursor)?.[field];
      const value = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
      const inWindow = cursor >= windowRange.from && cursor <= windowRange.to;
      extendedPoints.push({ date: cursor, value, slotIndex, inWindow });
      if (inWindow) points.push({ date: cursor, value });
    }
  } else {
    points = [...recentDays]
      .sort((left, right) => left.date.localeCompare(right.date))
      .map((day) => {
        const raw = day[field];
        return {
          date: day.date,
          value: typeof raw === "number" && Number.isFinite(raw) ? raw : null,
        };
      });
  }
  const numeric = points.filter((point): point is { date: string; value: number } => point.value !== null);
  const nonNullCount = numeric.length;
  if (nonNullCount === 0) {
    return { points, extendedPoints, average: null, deltaFromAverage: null, nonNullCount: 0 };
  }
  const finished = numeric.filter((point) => point.date !== unfinishedDate);
  const averaged = finished.length > 0 ? finished : numeric;
  const average = round1(averaged.reduce((sum, point) => sum + point.value, 0) / averaged.length);
  const selectedPoint = points.find((point) => point.date === selectedDate) ?? null;
  const referenceValue = selectedPoint?.value ?? null;
  const deltaFromAverage = referenceValue !== null && nonNullCount >= 2 && selectedDate !== unfinishedDate
    ? round1(referenceValue - average)
    : null;
  return { points, extendedPoints, average, deltaFromAverage, nonNullCount: averaged.length };
}

/** Build a 7-day sparkline summary from an InBody-calibrated body fat % series across all calendar slots plus overscan. */
export function buildCalibratedBodyFatSparkline(
  series: ReadonlyMap<string, number>,
  windowFromDate: string,
  windowToDate: string,
  selectedDate: string,
  overscanDays = 0,
): DashboardSparklineSummary {
  const points: DashboardSparklinePoint[] = [];
  const extendedPoints: DashboardSparklineOverscanPoint[] = [];
  const extFrom = overscanDays > 0 ? addCalendarDays(windowFromDate, -overscanDays) : windowFromDate;
  const extTo = overscanDays > 0 ? addCalendarDays(windowToDate, overscanDays) : windowToDate;
  let slotIndex = -overscanDays;
  for (let cursor = extFrom; cursor <= extTo; cursor = addCalendarDays(cursor, 1), slotIndex += 1) {
    const raw = series.get(cursor);
    const value = typeof raw === "number" && Number.isFinite(raw) ? round1(raw) : null;
    const inWindow = cursor >= windowFromDate && cursor <= windowToDate;
    extendedPoints.push({ date: cursor, value, slotIndex, inWindow });
    if (inWindow) points.push({ date: cursor, value });
  }
  const numeric = points.filter((point): point is { date: string; value: number } => point.value !== null);
  const nonNullCount = numeric.length;
  if (nonNullCount === 0) {
    return { points: [], extendedPoints: [], average: null, deltaFromAverage: null, nonNullCount: 0 };
  }
  const average = round1(numeric.reduce((sum, point) => sum + point.value, 0) / nonNullCount);
  // Models complete through yesterday; compare against selectedDate or the latest point on or before it.
  let referenceValue: number | null = null;
  for (let index = numeric.length - 1; index >= 0; index -= 1) {
    if (numeric[index]!.date <= selectedDate) {
      referenceValue = numeric[index]!.value;
      break;
    }
  }
  const deltaFromAverage = referenceValue !== null && nonNullCount >= 2
    ? round1(referenceValue - average)
    : null;
  return { points, extendedPoints, average, deltaFromAverage, nonNullCount };
}

export type DashboardBodyFatSource = "inbody-model" | "scale" | "none";

/**
 * Resolve the Dashboard body fat % headline value:
 * - When InBody anchors exist, show the InBody-calibrated physiology model value
 *   (exact selectedDate if modeled, otherwise latest available calibrated day on or before
 *   selectedDate since today is not yet modeled; falls back to scale only for dates before
 *   the very first InBody measurement).
 * - When no InBody measurements exist, show the scale body fat % for selectedDate.
 */
export function resolveDashboardBodyFatValue(input: {
  hasInBodyAnchors: boolean;
  calibratedSeries: ReadonlyMap<string, number>;
  selectedDate: string;
  scaleBodyFatPercent: number | null;
}): { value: number | null; source: DashboardBodyFatSource } {
  if (input.hasInBodyAnchors) {
    const exact = input.calibratedSeries.get(input.selectedDate);
    if (typeof exact === "number" && Number.isFinite(exact)) {
      return { value: round1(exact), source: "inbody-model" };
    }
    const latest = latestCalibratedSeriesValue(input.calibratedSeries, input.selectedDate);
    if (latest !== null) {
      return { value: round1(latest.value), source: "inbody-model" };
    }
    if (typeof input.scaleBodyFatPercent === "number" && Number.isFinite(input.scaleBodyFatPercent)) {
      return { value: round1(input.scaleBodyFatPercent), source: "scale" };
    }
    return { value: null, source: "inbody-model" };
  }
  if (typeof input.scaleBodyFatPercent === "number" && Number.isFinite(input.scaleBodyFatPercent)) {
    return { value: round1(input.scaleBodyFatPercent), source: "scale" };
  }
  return { value: null, source: "none" };
}
export function computeDashboardMacroSplit(
  proteinG: number | null | undefined,
  fatG: number | null | undefined,
  carbsG: number | null | undefined,
): DashboardMacroSplit | null {
  const p = typeof proteinG === "number" && Number.isFinite(proteinG) && proteinG > 0 ? proteinG * 4 : 0;
  const f = typeof fatG === "number" && Number.isFinite(fatG) && fatG > 0 ? fatG * 9 : 0;
  const c = typeof carbsG === "number" && Number.isFinite(carbsG) && carbsG > 0 ? carbsG * 4 : 0;
  const totalMacroKcal = p + f + c;
  if (totalMacroKcal <= 0) return null;
  const proteinPct = Math.round((p / totalMacroKcal) * 100);
  const fatPct = Math.round((f / totalMacroKcal) * 100);
  const carbsPct = Math.max(0, 100 - proteinPct - fatPct);
  return { proteinPct, fatPct, carbsPct, totalMacroKcal: Math.round(totalMacroKcal) };
}

/** Build proportional sleep phase bar segments and efficiency percentage. */
export function computeDashboardSleepVisual(
  sleep: Pick<NightlySleepSummaryDto, "totalSleepMinutes" | "timeInBedMinutes" | "deepMinutes" | "remMinutes" | "awakeMinutes"> | null,
): DashboardSleepVisual {
  if (!sleep) return { efficiencyPercent: null, segments: [] };
  const total = typeof sleep.totalSleepMinutes === "number" && sleep.totalSleepMinutes > 0 ? sleep.totalSleepMinutes : 0;
  const inBed = typeof sleep.timeInBedMinutes === "number" && sleep.timeInBedMinutes > 0 ? sleep.timeInBedMinutes : 0;
  const efficiencyPercent = total > 0 && inBed > 0
    ? Math.min(100, Math.max(0, Math.round((total / inBed) * 100)))
    : null;

  const deep = typeof sleep.deepMinutes === "number" && sleep.deepMinutes > 0 ? sleep.deepMinutes : 0;
  const rem = typeof sleep.remMinutes === "number" && sleep.remMinutes > 0 ? sleep.remMinutes : 0;
  const awake = typeof sleep.awakeMinutes === "number" && sleep.awakeMinutes > 0 ? sleep.awakeMinutes : 0;
  if (deep === 0 && rem === 0 && awake === 0) {
    return { efficiencyPercent, segments: [] };
  }
  const light = total > 0 ? Math.max(0, total - deep - rem) : 0;
  const candidates: Array<{ key: DashboardSleepSegment["key"]; minutes: number }> = [
    { key: "deep", minutes: deep },
    { key: "rem", minutes: rem },
    { key: "light", minutes: light },
    { key: "awake", minutes: awake },
  ];
  const rawSegments = candidates.filter((segment) => segment.minutes > 0);
  const sum = rawSegments.reduce((acc, segment) => acc + segment.minutes, 0);
  if (sum <= 0) return { efficiencyPercent, segments: [] };
  return {
    efficiencyPercent,
    segments: rawSegments.map((segment) => ({
      ...segment,
      percent: round1((segment.minutes / sum) * 100),
    })),
  };
}

/** Format a compact relative sync label while preserving exact timestamps in tooltips. */
export function formatRelativeSyncLabel(iso: string | null, nowMs: number, uk: boolean): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSeconds < 60) return uk ? "щойно" : "just now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return uk ? `${diffMinutes} хв тому` : `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return uk ? `${diffHours} год тому` : `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return uk ? `${diffDays} дн тому` : `${diffDays}d ago`;
}

/** Format an active workout elapsed duration as MM:SS or H:MM:SS. */
export function formatElapsedTimer(startedAtIso: string | null, nowMs: number): string | null {
  if (!startedAtIso) return null;
  const startMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startMs)) return null;
  const totalSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Resolve which sleep summary to display:
 * - On today: today's sleep if present, otherwise the latest available completed sleep.
 * - On any specific past date: strictly that date's sleep (or null if none).
 */
export function resolveDashboardSleepForDate(
  dashboard: Pick<DashboardDto, "sleep">,
  selectedDayRecord: Pick<DailyMetricDto, "sleep"> | null,
  selectedDate: string,
  isViewingToday: boolean,
): NightlySleepSummaryDto | null {
  if (isViewingToday) {
    return selectedDayRecord?.sleep ?? dashboard.sleep ?? null;
  }
  if (selectedDayRecord?.sleep) return selectedDayRecord.sleep;
  if (dashboard.sleep && dashboard.sleep.sleepDate === selectedDate) return dashboard.sleep;
  return null;
}

/**
 * Resolve which resting heart rate reading to display:
 * - On today: today's reading if present, otherwise the latest available reading.
 * - On any specific past date: strictly that date's reading (or null if none).
 */
export function resolveDashboardRestingHeartRateForDate(
  dashboard: Pick<DashboardDto, "restingHeartRate">,
  selectedDayRecord: Pick<DailyMetricDto, "restingHeartRate" | "restingHeartRateBpm"> | null,
  isViewingToday: boolean,
): { latestBpm: number | null; timestamp: string | null } {
  const dayBpm = selectedDayRecord?.restingHeartRate?.latestBpm ?? selectedDayRecord?.restingHeartRateBpm ?? null;
  const dayTimestamp = selectedDayRecord?.restingHeartRate?.latestTimestamp ?? null;
  if (isViewingToday) {
    if (dayBpm !== null) return { latestBpm: dayBpm, timestamp: dayTimestamp };
    return dashboard.restingHeartRate;
  }
  if (dayBpm !== null) return { latestBpm: dayBpm, timestamp: dayTimestamp };
  return { latestBpm: null, timestamp: null };
}
