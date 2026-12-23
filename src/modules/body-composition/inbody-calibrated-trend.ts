/**
 * Display-only InBody anchoring for the weight & body-fat history chart.
 *
 * Two separate body-fat lines are shown:
 * - the raw scale body-fat percentage, exactly as recorded (never overwritten);
 * - a model line that starts at each dated InBody value, moves by the change in
 *   the model's own body-fat percentage, and smoothly reconciles cumulative
 *   drift across consecutive InBody reports so the line meets the next report
 *   without a jump or gap.
 *
 * The model percentage is the ratio of persisted model fat mass to model
 * weight. A segment without a model value close to its report has no model
 * line, so no baseline is invented across missing model intervals.
 */

export const INBODY_TREND_BASELINE_MAX_DAY_DISTANCE = 3;

export type InBodyTrendAnchor = {
  measuredOn: string;
  bodyFatPercent: number;
};

export type BodyFatObservation = {
  date: string;
  /** Any body-fat-percent series: here the model series, anchored at each report. */
  scaleBodyFatPercent: number | null;
};

export type InBodyCalibrationSegment = {
  index: number;
  anchorDate: string;
  anchorBodyFatPercent: number;
  /** Exclusive: the next InBody anchor date, or null for the last segment. */
  endDateExclusive: string | null;
  baselineDate: string | null;
  baselineObservedBodyFatPercent: number | null;
};

export type InBodyCalibratedTrend = {
  anchors: InBodyCalibrationSegment[];
  /** Anchored value for each observed date inside a usable segment. */
  calibratedByDate: Map<string, { segmentIndex: number; value: number }>;
};

function round2(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.round(Number(`${value}e+2`)) / 100;
}

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Keeps one anchor per measured date (the later input wins), sorted by date. */
export function normalizeInBodyTrendAnchors(anchors: readonly InBodyTrendAnchor[]): InBodyTrendAnchor[] {
  const byDate = new Map<string, InBodyTrendAnchor>();
  for (const anchor of anchors) {
    const bodyFatPercent = finiteOrNull(anchor.bodyFatPercent);
    if (bodyFatPercent === null) continue;
    byDate.set(anchor.measuredOn, { measuredOn: anchor.measuredOn, bodyFatPercent });
  }
  return [...byDate.values()].sort((left, right) => left.measuredOn.localeCompare(right.measuredOn));
}

export function buildInBodyCalibratedTrend(input: {
  anchors: readonly InBodyTrendAnchor[];
  observations: readonly BodyFatObservation[];
}): InBodyCalibratedTrend {
  const anchors = normalizeInBodyTrendAnchors(input.anchors);
  const observed = input.observations
    .map((observation) => ({ date: observation.date, value: finiteOrNull(observation.scaleBodyFatPercent) }))
    .filter((observation): observation is { date: string; value: number } => observation.value !== null)
    .sort((left, right) => left.date.localeCompare(right.date));

  const calibratedByDate = new Map<string, { segmentIndex: number; value: number }>();
  let runIndex = 0;
  let previousBridged = false;
  const segments: InBodyCalibrationSegment[] = anchors.map((anchor, index) => {
    if (index > 0 && !previousBridged) runIndex += 1;
    const previousDate = anchors[index - 1]?.measuredOn ?? null;
    const nextAnchor = anchors[index + 1] ?? null;
    const endDateExclusive = nextAnchor?.measuredOn ?? null;
    const anchorDay = dayNumber(anchor.measuredOn);
    const inSegment = (date: string) => date >= anchor.measuredOn && (endDateExclusive === null || date < endDateExclusive);
    // A baseline may sit just before the report (same week) but never in a neighbouring segment's future.
    const inBaselineWindow = (date: string) => (previousDate === null || date >= previousDate)
      && (endDateExclusive === null || date < endDateExclusive);

    let baseline: { date: string; value: number; distance: number } | null = null;
    for (const observation of observed) {
      if (!inBaselineWindow(observation.date)) continue;
      const distance = Math.abs(dayNumber(observation.date) - anchorDay);
      if (distance > INBODY_TREND_BASELINE_MAX_DAY_DISTANCE) continue;
      if (baseline === null || distance < baseline.distance) {
        baseline = { date: observation.date, value: observation.value, distance };
      }
    }

    // For a bounded segment [anchor, nextAnchor), find the latest pre-anchor model observation
    // close to nextAnchor so we can smoothly reconcile cumulative model drift right into nextAnchor
    // without being distorted by the simulator's post-anchor state reset on nextAnchor.measuredOn.
    let endPreAnchor: { date: string; value: number } | null = null;
    if (nextAnchor !== null) {
      const nextAnchorDay = dayNumber(nextAnchor.measuredOn);
      for (const observation of observed) {
        if (observation.date < anchor.measuredOn || observation.date >= nextAnchor.measuredOn) continue;
        const distance = nextAnchorDay - dayNumber(observation.date);
        if (distance > INBODY_TREND_BASELINE_MAX_DAY_DISTANCE) continue;
        endPreAnchor = observation;
      }
    }

    let bridgedToNext = false;
    if (baseline !== null) {
      if (nextAnchor !== null && endPreAnchor !== null) {
        const startDay = anchorDay;
        const spanDays = Math.max(1, dayNumber(nextAnchor.measuredOn) - startDay);
        const rawEndValue = anchor.bodyFatPercent + (endPreAnchor.value - baseline.value);
        const residual = nextAnchor.bodyFatPercent - rawEndValue;
        for (const observation of observed) {
          if (!inSegment(observation.date)) continue;
          const progress = Math.max(0, Math.min(1, (dayNumber(observation.date) - startDay) / spanDays));
          const value = anchor.bodyFatPercent + (observation.value - baseline.value) + progress * residual;
          if (Number.isFinite(value)) calibratedByDate.set(observation.date, { segmentIndex: runIndex, value });
        }
        if (Number.isFinite(nextAnchor.bodyFatPercent)) {
          calibratedByDate.set(nextAnchor.measuredOn, { segmentIndex: runIndex, value: nextAnchor.bodyFatPercent });
          bridgedToNext = true;
        }
      } else {
        for (const observation of observed) {
          if (!inSegment(observation.date)) continue;
          const value = anchor.bodyFatPercent + (observation.value - baseline.value);
          if (Number.isFinite(value)) calibratedByDate.set(observation.date, { segmentIndex: runIndex, value });
        }
      }
    }
    previousBridged = bridgedToNext;

    return {
      index,
      anchorDate: anchor.measuredOn,
      anchorBodyFatPercent: anchor.bodyFatPercent,
      endDateExclusive,
      baselineDate: baseline?.date ?? null,
      baselineObservedBodyFatPercent: baseline?.value ?? null,
    };
  });

  return { anchors: segments, calibratedByDate };
}

/**
 * Same InBody rule for any dated model series (for example fat mass in kg):
 * the value starts at each report and then moves by the model's own change
 * since that report. Dates outside a usable segment get no value.
 */
export function calibrateSeriesToInBody(input: {
  anchors: readonly { measuredOn: string; value: number }[];
  observations: readonly { date: string; value: number | null }[];
}): Map<string, number> {
  const trend = buildInBodyCalibratedTrend({
    anchors: input.anchors.map((anchor) => ({ measuredOn: anchor.measuredOn, bodyFatPercent: anchor.value })),
    observations: input.observations.map((observation) => ({
      date: observation.date,
      scaleBodyFatPercent: observation.value,
    })),
  });
  return new Map([...trend.calibratedByDate].map(([date, point]) => [date, point.value]));
}

/**
 * Latest calibrated value on or before `asOfDate`.
 * Models complete through yesterday (never today), so dashboards read the
 * most recent available calibrated day rather than querying today alone.
 */
export function latestCalibratedSeriesValue(
  calibratedByDate: ReadonlyMap<string, number>,
  asOfDate: string,
): { date: string; value: number } | null {
  let latest: { date: string; value: number } | null = null;
  for (const [date, value] of calibratedByDate) {
    if (date > asOfDate || !Number.isFinite(value)) continue;
    if (latest === null || date > latest.date) latest = { date, value };
  }
  return latest;
}

export type ChartWeightBodyFatDay = {
  date: string;
  weightKg: number | null;
  /** Raw scale body-fat percentage, shown as recorded. */
  scaleBodyFatPercent: number | null;
};

export type ModelBodyFatDay = {
  date: string;
  /** Persisted model fat mass divided by model weight, times 100; null when either is missing. */
  modelBodyFatPercent: number | null;
};

export type ChartBodyFatRow = {
  date: string;
  weightKg: number | null;
  scaleBodyFatPercent: number | null;
  inbodyBodyFatPercent: number | null;
  /** Keyed `modelBodyFat<segmentIndex>`; present only on dates inside that segment. */
  [modelKey: string]: string | number | null;
};

/**
 * Chart rows for weight, the raw scale body fat, InBody markers, and one model
 * line per InBody segment. Model lines never join across a report, and the raw
 * scale body fat is never replaced by a model value.
 */
export function buildWeightBodyFatChartRows(input: {
  days: readonly ChartWeightBodyFatDay[];
  modelDays: readonly ModelBodyFatDay[];
  anchors: readonly InBodyTrendAnchor[];
  from: string;
  to: string;
}): {
  rows: ChartBodyFatRow[];
  modelSegmentIndexes: number[];
  hasInBody: boolean;
} {
  const trend = buildInBodyCalibratedTrend({
    anchors: input.anchors,
    observations: input.modelDays.map((day) => ({ date: day.date, scaleBodyFatPercent: day.modelBodyFatPercent })),
  });
  const dayByDate = new Map(input.days.map((day) => [day.date, day]));
  const anchorByDate = new Map(trend.anchors.map((segment) => [segment.anchorDate, segment]));
  const inRange = (date: string) => date >= input.from && date <= input.to;
  const dates = new Set<string>(input.days.map((day) => day.date));
  for (const day of input.modelDays) if (inRange(day.date)) dates.add(day.date);
  for (const segment of trend.anchors) if (inRange(segment.anchorDate)) dates.add(segment.anchorDate);

  const modelSegmentIndexes = new Set<number>();
  const rows = [...dates].sort((left, right) => left.localeCompare(right)).map((date): ChartBodyFatRow => {
    const day = dayByDate.get(date);
    const anchor = anchorByDate.get(date);
    const modelPoint = trend.calibratedByDate.get(date);
    const row: ChartBodyFatRow = {
      date,
      weightKg: round2(day?.weightKg),
      scaleBodyFatPercent: round2(day?.scaleBodyFatPercent),
      inbodyBodyFatPercent: anchor ? round2(anchor.anchorBodyFatPercent) : null,
    };
    if (modelPoint) {
      modelSegmentIndexes.add(modelPoint.segmentIndex);
      row[`modelBodyFat${modelPoint.segmentIndex}`] = round2(modelPoint.value);
    }
    return row;
  });

  return {
    rows,
    modelSegmentIndexes: [...modelSegmentIndexes].sort((left, right) => left - right),
    hasInBody: trend.anchors.length > 0,
  };
}
