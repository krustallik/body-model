import type { BodyMapGroupIdV2 } from "@/modules/training/body-map-catalog-v2";
import { resolveBodyMapExerciseMappingV3 } from "@/modules/training/resolve-body-map-exercise-mapping-v3";
import { projectExerciseAnatomyToBodyMapV2 } from "@/modules/training/body-map-training-exposure-v2";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { bodyMapLocalDateV1, type BodyMapAnalyticsSessionInputV1 } from "@/modules/training/body-map-training-analytics-v1";
import {
  BODY_MAP_COARSE_GROUPS_V2,
  coarseGroupById,
  coarseGroupForV2GroupId,
  computeEffectiveSetLoadV2,
  primaryV2GroupIdForCoarseGroup,
  resolveBodyweightForDateV2,
  SECONDARY_STABILIZER_ONLY_V2_GROUPS,
  v2GroupIdsForCoarseGroup,
  type BodyMapBodyweightSampleV2,
  type BodyMapCoarseGroupDefinitionV2,
  type BodyMapCoarseGroupIdV2,
} from "@/modules/training/body-map-load-v2";
import { addCalendarDays, calendarDayIndex } from "@/modules/model-episodes/model-calendar";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";

export {
  BODY_MAP_COARSE_GROUPS_V2,
  coarseGroupById,
  coarseGroupForV2GroupId,
  computeEffectiveSetLoadV2,
  primaryV2GroupIdForCoarseGroup,
  resolveBodyweightForDateV2,
  v2GroupIdsForCoarseGroup,
  type BodyMapBodyweightSampleV2,
  type BodyMapCoarseGroupDefinitionV2,
  type BodyMapCoarseGroupIdV2,
};

export const BODY_MAP_STATS_CONTRACT_V2 = "bodycast-body-map-stats-v2" as const;
export type BodyMapPeriodV2 = "1m" | "2m" | "3m" | "6m" | "all";
export type BodyMapAggregationV2 = "session" | "week";

export type BodyMapStatsSessionInputV2 = Omit<BodyMapAnalyticsSessionInputV1, "exercises"> & {
  exercises: readonly (BodyMapAnalyticsSessionInputV1["exercises"][number] & {
    loadAccountingConfigSnapshot?: unknown;
  })[];
};

export type BodyMapHalfSummaryV2 = {
  from: string;
  to: string;
  sessionCount: number;
  medianTonnageKg: number | null;
  medianSets: number | null;
};

export type BodyMapExerciseHalfSummaryV2 = {
  from: string;
  to: string;
  sessionCount: number;
  medianTonnageKg: number | null;
  medianTopWeightKg: number | null;
  medianTopReps: number | null;
};

export type BodyMapOverviewSessionPointV2 = {
  date: string;
  tonnageKg: number;
  sets: number;
  sessionCount: number;
};

export type BodyMapWeeklyRhythmPointV2 = {
  weekStart: string;
  sessions: number;
  sets: number;
};

export type BodyMapRirDistributionV2 = {
  rir01: number;
  rir23: number;
  rir4Plus: number;
  unknown: number;
  totalSets: number;
  medianRir: number | null;
};

export type BodyMapExerciseTopSetPointV2 = {
  date: string;
  weightKg: number | null;
  reps: number;
  rir: number | null;
  sessionCount: number;
};

export type BodyMapExerciseVolumePointV2 = {
  date: string;
  tonnageKg: number | null;
  sets: number;
  reps: number;
  sessionCount: number;
};

export type BodyMapExerciseSessionLogV2 = {
  sessionId: number;
  date: string;
  sets: Array<{
    setNumber: number;
    weightKg: number | null;
    reps: number;
    rir: number | null;
  }>;
};

export type BodyMapExerciseStatsV2 = {
  key: string;
  name: string;
  nameUk: string;
  stableKey: string | null;
  role: "primary" | "assisting";
  resistanceType: string;
  sessionCount: number;
  totalSets: number;
  bestSet: {
    date: string;
    weightKg: number | null;
    reps: number;
    rir: number | null;
  } | null;
  halves: {
    first: BodyMapExerciseHalfSummaryV2;
    second: BodyMapExerciseHalfSummaryV2;
  };
  topSetSeries: BodyMapExerciseTopSetPointV2[];
  volumeSeries: BodyMapExerciseVolumePointV2[];
  sessions: BodyMapExerciseSessionLogV2[];
};

export type BodyMapMuscleGroupStatsV2 = {
  groupId: BodyMapCoarseGroupIdV2;
  primaryV2GroupId: BodyMapGroupIdV2;
  v2GroupIds: readonly BodyMapGroupIdV2[];
  primarySets: number;
  assistingSets: number;
  totalSets: number;
  sessionCount: number;
  weeklyMedianSets: number | null;
  heatmapIntensity: number;
  halves: {
    first: BodyMapHalfSummaryV2;
    second: BodyMapHalfSummaryV2;
  };
  exercises: BodyMapExerciseStatsV2[];
};

export type BodyMapStatsResponseV2 = {
  contract: typeof BODY_MAP_STATS_CONTRACT_V2;
  requestedPeriod: BodyMapPeriodV2;
  effectivePeriod: {
    from: string;
    to: string;
    spanDays: number;
  };
  aggregation: BodyMapAggregationV2;
  overview: {
    sessionCount: number;
    totalSetCount: number;
    sessionsPerWeek: number | null;
    halves: {
      first: BodyMapHalfSummaryV2;
      second: BodyMapHalfSummaryV2;
    };
    sessionSeries: BodyMapOverviewSessionPointV2[];
    weeklyRhythm: BodyMapWeeklyRhythmPointV2[];
    rirDistribution: BodyMapRirDistributionV2;
  };
  groups: BodyMapMuscleGroupStatsV2[];
};

const CANONICAL_NAME_BY_KEY = new Map<string, string>(
  CANONICAL_EXERCISE_IDENTITIES.map((item) => [item.stableKey, item.displayName]),
);

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const raw = sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return round1(raw);
}

function subtractCalendarMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year!, month! - 1 - months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day!, lastDay));
  return target.toISOString().slice(0, 10);
}

export function bodyMapPeriodWindowStartV2(today: string, period: BodyMapPeriodV2): string | null {
  if (period === "all") return null;
  const months = period === "1m" ? 1 : period === "2m" ? 2 : period === "3m" ? 3 : 6;
  return subtractCalendarMonths(today, months);
}

function isoWeekMonday(date: string): string {
  const utc = new Date(`${date}T00:00:00.000Z`);
  const mondayOffset = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - mondayOffset);
  return utc.toISOString().slice(0, 10);
}

function resolveSessionDate(session: BodyMapStatsSessionInputV2, calendarTimeZone: string): string {
  if (session.entryMode === "MANUAL_RETROSPECTIVE" && session.trainingLocalDate) {
    return session.trainingLocalDate;
  }
  const instant = session.effectiveAccountingAt
    ?? session.matchedWorkout?.startAt
    ?? session.webStartedAt
    ?? session.createdAt;
  const tz = session.accountingTimeZone || calendarTimeZone || DEFAULT_TIME_ZONE;
  return bodyMapLocalDateV1(instant, tz);
}

function isBetterTopSet(
  candidate: { weightKg: number | null; reps: number },
  current: { weightKg: number | null; reps: number } | null,
): boolean {
  if (current === null) return true;
  const cWeight = candidate.weightKg ?? -1;
  const curWeight = current.weightKg ?? -1;
  if (cWeight !== curWeight) return cWeight > curWeight;
  return candidate.reps > current.reps;
}

function splitPeriodHalves(from: string, to: string): {
  firstFrom: string;
  firstTo: string;
  secondFrom: string;
  secondTo: string;
  hasSecondHalf: boolean;
} {
  const spanDays = Math.max(1, calendarDayIndex(to) - calendarDayIndex(from) + 1);
  if (spanDays < 2) {
    return { firstFrom: from, firstTo: to, secondFrom: to, secondTo: to, hasSecondHalf: false };
  }
  const firstDays = Math.floor(spanDays / 2);
  const firstTo = addCalendarDays(from, firstDays - 1);
  const secondFrom = addCalendarDays(firstTo, 1);
  return { firstFrom: from, firstTo, secondFrom, secondTo: to, hasSecondHalf: true };
}

type NormalizedExerciseOccurrence = {
  sessionId: number;
  date: string;
  key: string;
  name: string;
  nameUk: string;
  stableKey: string | null;
  resistanceType: string;
  sets: Array<{
    setNumber: number;
    weightKg: number | null;
    reps: number;
    rir: number | null;
  }>;
  topSet: {
    weightKg: number | null;
    reps: number;
    rir: number | null;
  };
  totalReps: number;
  tonnageKg: number | null;
  coarseRoles: Map<BodyMapCoarseGroupIdV2, "primary" | "assisting">;
};

export function buildBodyMapStatsV2(input: {
  period: BodyMapPeriodV2;
  now: Date;
  calendarTimeZone?: string;
  sessions: readonly BodyMapStatsSessionInputV2[];
  bodyweightByDate?: readonly BodyMapBodyweightSampleV2[];
}): BodyMapStatsResponseV2 {
  const tz = input.calendarTimeZone ?? DEFAULT_TIME_ZONE;
  const today = bodyMapLocalDateV1(input.now, tz);
  const requestedFrom = bodyMapPeriodWindowStartV2(today, input.period);
  const sortedWeights = (input.bodyweightByDate ?? [])
    .filter((sample) => Number.isFinite(sample.weightKg) && sample.weightKg > 0 && /^\d{4}-\d{2}-\d{2}$/.test(sample.date))
    .slice()
    .sort((left, right) => left.date.localeCompare(right.date));

  const normalizedSessions: Array<{
    sessionId: number;
    date: string;
    totalSets: number;
    tonnageKg: number;
    hasLoad: boolean;
    rirValues: Array<number | null>;
    exercises: NormalizedExerciseOccurrence[];
  }> = [];

  for (const session of input.sessions) {
    const date = resolveSessionDate(session, tz);
    if (date > today) continue;
    if (requestedFrom !== null && date < requestedFrom) continue;

    const sessionBodyweightKg = resolveBodyweightForDateV2(sortedWeights, date);
    const exercises: NormalizedExerciseOccurrence[] = [];
    let sessionSets = 0;
    let sessionTonnage = 0;
    let sessionHasLoad = false;
    const sessionRirs: Array<number | null> = [];

    for (const exercise of session.exercises) {
      const stableKey = exercise.sourceExerciseCatalog?.stableKey ?? null;
      const computedSets = exercise.sets
        .filter((set) => Number.isFinite(set.reps) && set.reps > 0)
        .map((set) => {
          const load = computeEffectiveSetLoadV2({
            stableKey,
            resistanceType: exercise.resistanceType,
            configSnapshot: exercise.loadAccountingConfigSnapshot,
            bodyweightKg: sessionBodyweightKg,
            set,
          });
          return {
            setNumber: set.setNumber,
            weightKg: load.weightKg,
            tonnageKg: load.tonnageKg,
            reps: load.displayReps,
            rir: set.rir !== null && Number.isFinite(set.rir) ? set.rir : null,
          };
        });
      if (computedSets.length === 0) continue;

      const resolved = resolveBodyMapExerciseMappingV3(
        exercise.muscleMappingSnapshot,
        stableKey,
      );
      const projected = resolved
        ? projectExerciseAnatomyToBodyMapV2(`ex-${session.id}-${exercise.id}`, resolved)
        : [];

      const coarseRoles = new Map<BodyMapCoarseGroupIdV2, "primary" | "assisting">();
      for (const target of projected) {
        if (target.exposure === "direct") {
          coarseRoles.set(coarseGroupForV2GroupId(target.groupId).id, "primary");
        }
      }
      for (const target of projected) {
        if (target.exposure !== "indirect") continue;
        if (SECONDARY_STABILIZER_ONLY_V2_GROUPS.has(target.groupId)) continue;
        const coarseId = coarseGroupForV2GroupId(target.groupId).id;
        if (!coarseRoles.has(coarseId)) coarseRoles.set(coarseId, "assisting");
      }

      let topSet = computedSets[0]!;
      let totalReps = 0;
      let tonnage = 0;
      let hasLoad = false;
      for (const set of computedSets) {
        if (isBetterTopSet(set, topSet)) topSet = set;
        totalReps += set.reps;
        if (set.tonnageKg !== null) {
          tonnage += set.tonnageKg;
          hasLoad = true;
        }
        sessionSets += 1;
        sessionRirs.push(set.rir);
      }
      if (hasLoad) {
        sessionTonnage += tonnage;
        sessionHasLoad = true;
      }

      const key = stableKey ?? `name:${exercise.snapshotExerciseName.trim().toLowerCase()}`;
      const nameUk = (stableKey ? CANONICAL_NAME_BY_KEY.get(stableKey) : undefined) ?? exercise.snapshotExerciseName;

      exercises.push({
        sessionId: session.id,
        date,
        key,
        name: exercise.snapshotExerciseName,
        nameUk,
        stableKey,
        resistanceType: exercise.resistanceType,
        sets: computedSets.map(({ setNumber, weightKg, reps, rir }) => ({ setNumber, weightKg, reps, rir })),
        topSet: { weightKg: topSet.weightKg, reps: topSet.reps, rir: topSet.rir },
        totalReps,
        tonnageKg: hasLoad ? round1(tonnage) : null,
        coarseRoles,
      });
    }

    if (sessionSets === 0) continue;
    normalizedSessions.push({
      sessionId: session.id,
      date,
      totalSets: sessionSets,
      tonnageKg: round1(sessionTonnage),
      hasLoad: sessionHasLoad,
      rirValues: sessionRirs,
      exercises,
    });
  }

  normalizedSessions.sort((left, right) => left.date.localeCompare(right.date) || left.sessionId - right.sessionId);

  const effectiveFrom = normalizedSessions.length > 0
    ? normalizedSessions[0]!.date
    : (requestedFrom ?? today);
  const effectiveTo = normalizedSessions.length > 0
    ? normalizedSessions[normalizedSessions.length - 1]!.date
    : today;
  const spanDays = normalizedSessions.length > 0
    ? Math.max(1, calendarDayIndex(effectiveTo) - calendarDayIndex(effectiveFrom) + 1)
    : 0;
  const aggregation: BodyMapAggregationV2 = spanDays > 45 ? "week" : "session";
  const split = splitPeriodHalves(effectiveFrom, effectiveTo);

  const firstHalfSessions = normalizedSessions.filter((s) => s.date >= split.firstFrom && s.date <= split.firstTo);
  const secondHalfSessions = split.hasSecondHalf
    ? normalizedSessions.filter((s) => s.date >= split.secondFrom && s.date <= split.secondTo)
    : [];

  const totalSetCount = normalizedSessions.reduce((sum, s) => sum + s.totalSets, 0);
  const weeksSpan = spanDays > 0 ? Math.max(1, spanDays / 7) : 0;
  const sessionsPerWeek = normalizedSessions.length > 0 ? round1(normalizedSessions.length / weeksSpan) : null;

  const sessionSeries: BodyMapOverviewSessionPointV2[] = (() => {
    if (aggregation === "session") {
      return normalizedSessions.map((s) => ({
        date: s.date,
        tonnageKg: s.tonnageKg,
        sets: s.totalSets,
        sessionCount: 1,
      }));
    }
    const byWeek = new Map<string, typeof normalizedSessions>();
    for (const s of normalizedSessions) {
      const week = isoWeekMonday(s.date);
      const bucket = byWeek.get(week) ?? [];
      bucket.push(s);
      byWeek.set(week, bucket);
    }
    return [...byWeek.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([weekStart, items]) => ({
        date: weekStart,
        tonnageKg: median(items.map((i) => i.tonnageKg)) ?? 0,
        sets: median(items.map((i) => i.totalSets)) ?? 0,
        sessionCount: items.length,
      }));
  })();

  const weeklyRhythm: BodyMapWeeklyRhythmPointV2[] = (() => {
    if (normalizedSessions.length === 0) return [];
    const counts = new Map<string, { sessions: number; sets: number }>();
    for (const s of normalizedSessions) {
      const week = isoWeekMonday(s.date);
      const entry = counts.get(week) ?? { sessions: 0, sets: 0 };
      entry.sessions += 1;
      entry.sets += s.totalSets;
      counts.set(week, entry);
    }
    const firstWeek = isoWeekMonday(effectiveFrom);
    const lastWeek = isoWeekMonday(effectiveTo);
    const result: BodyMapWeeklyRhythmPointV2[] = [];
    for (let cursor = firstWeek; cursor <= lastWeek; cursor = addCalendarDays(cursor, 7)) {
      const entry = counts.get(cursor);
      result.push({
        weekStart: cursor,
        sessions: entry?.sessions ?? 0,
        sets: entry?.sets ?? 0,
      });
    }
    return result;
  })();

  let rir01 = 0;
  let rir23 = 0;
  let rir4Plus = 0;
  let rirUnknown = 0;
  const knownRirs: number[] = [];
  for (const s of normalizedSessions) {
    for (const rir of s.rirValues) {
      if (rir === null) {
        rirUnknown += 1;
      } else {
        knownRirs.push(rir);
        if (rir <= 1) rir01 += 1;
        else if (rir <= 3) rir23 += 1;
        else rir4Plus += 1;
      }
    }
  }

  const rawGroups = BODY_MAP_COARSE_GROUPS_V2.map((groupDef) => {
    let primarySets = 0;
    let assistingSets = 0;
    const sessionTotals = new Map<number, { date: string; sets: number; tonnageKg: number; hasLoad: boolean }>();
    const weeklySetCounts = new Map<string, number>();
    const exercisesByKey = new Map<string, {
      key: string;
      name: string;
      nameUk: string;
      stableKey: string | null;
      resistanceType: string;
      role: "primary" | "assisting";
      occurrences: NormalizedExerciseOccurrence[];
    }>();

    for (const session of normalizedSessions) {
      for (const occurrence of session.exercises) {
        const role = occurrence.coarseRoles.get(groupDef.id);
        if (!role) continue;
        const setCount = occurrence.sets.length;
        if (role === "primary") primarySets += setCount;
        else assistingSets += setCount;

        const sessionEntry = sessionTotals.get(session.sessionId) ?? {
          date: session.date,
          sets: 0,
          tonnageKg: 0,
          hasLoad: false,
        };
        sessionEntry.sets += setCount;
        if (occurrence.tonnageKg !== null) {
          sessionEntry.tonnageKg += occurrence.tonnageKg;
          sessionEntry.hasLoad = true;
        }
        sessionTotals.set(session.sessionId, sessionEntry);

        const week = isoWeekMonday(session.date);
        weeklySetCounts.set(week, (weeklySetCounts.get(week) ?? 0) + setCount);

        const exEntry = exercisesByKey.get(occurrence.key) ?? {
          key: occurrence.key,
          name: occurrence.name,
          nameUk: occurrence.nameUk,
          stableKey: occurrence.stableKey,
          resistanceType: occurrence.resistanceType,
          role,
          occurrences: [],
        };
        if (role === "primary") exEntry.role = "primary";
        exEntry.occurrences.push(occurrence);
        exercisesByKey.set(occurrence.key, exEntry);
      }
    }

    const totalSets = primarySets + assistingSets;
    const groupSessions = [...sessionTotals.values()].sort((a, b) => a.date.localeCompare(b.date));
    const groupFirst = groupSessions.filter((s) => s.date >= split.firstFrom && s.date <= split.firstTo);
    const groupSecond = split.hasSecondHalf
      ? groupSessions.filter((s) => s.date >= split.secondFrom && s.date <= split.secondTo)
      : [];

    const exercises: BodyMapExerciseStatsV2[] = [...exercisesByKey.values()]
      .map((ex): BodyMapExerciseStatsV2 => {
        const sorted = [...ex.occurrences].sort((a, b) => a.date.localeCompare(b.date) || a.sessionId - b.sessionId);
        const bySession = new Map<number, {
          sessionId: number;
          date: string;
          sets: NormalizedExerciseOccurrence["sets"];
          topSet: { weightKg: number | null; reps: number; rir: number | null };
          totalReps: number;
          tonnageKg: number | null;
        }>();
        for (const occ of sorted) {
          const existing = bySession.get(occ.sessionId);
          if (!existing) {
            bySession.set(occ.sessionId, {
              sessionId: occ.sessionId,
              date: occ.date,
              sets: [...occ.sets],
              topSet: { ...occ.topSet },
              totalReps: occ.totalReps,
              tonnageKg: occ.tonnageKg,
            });
          } else {
            existing.sets.push(...occ.sets);
            if (isBetterTopSet(occ.topSet, existing.topSet)) existing.topSet = { ...occ.topSet };
            existing.totalReps += occ.totalReps;
            if (occ.tonnageKg !== null) {
              existing.tonnageKg = round1((existing.tonnageKg ?? 0) + occ.tonnageKg);
            }
          }
        }
        const sessionList = [...bySession.values()].sort((a, b) => a.date.localeCompare(b.date) || a.sessionId - b.sessionId);

        let bestSet: BodyMapExerciseStatsV2["bestSet"] = null;
        for (const item of sessionList) {
          if (isBetterTopSet(item.topSet, bestSet)) {
            bestSet = { date: item.date, ...item.topSet };
          }
        }

        const firstEx = sessionList.filter((s) => s.date >= split.firstFrom && s.date <= split.firstTo);
        const secondEx = split.hasSecondHalf
          ? sessionList.filter((s) => s.date >= split.secondFrom && s.date <= split.secondTo)
          : [];

        const topSetSeries: BodyMapExerciseTopSetPointV2[] = (() => {
          if (aggregation === "session") {
            return sessionList.map((s) => ({
              date: s.date,
              weightKg: s.topSet.weightKg,
              reps: s.topSet.reps,
              rir: s.topSet.rir,
              sessionCount: 1,
            }));
          }
          const byWeek = new Map<string, typeof sessionList>();
          for (const s of sessionList) {
            const week = isoWeekMonday(s.date);
            const bucket = byWeek.get(week) ?? [];
            bucket.push(s);
            byWeek.set(week, bucket);
          }
          return [...byWeek.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([weekStart, items]) => {
              let best = items[0]!.topSet;
              for (const item of items.slice(1)) {
                if (isBetterTopSet(item.topSet, best)) best = item.topSet;
              }
              return {
                date: weekStart,
                weightKg: best.weightKg,
                reps: best.reps,
                rir: best.rir,
                sessionCount: items.length,
              };
            });
        })();

        const volumeSeries: BodyMapExerciseVolumePointV2[] = (() => {
          if (aggregation === "session") {
            return sessionList.map((s) => ({
              date: s.date,
              tonnageKg: s.tonnageKg,
              sets: s.sets.length,
              reps: s.totalReps,
              sessionCount: 1,
            }));
          }
          const byWeek = new Map<string, typeof sessionList>();
          for (const s of sessionList) {
            const week = isoWeekMonday(s.date);
            const bucket = byWeek.get(week) ?? [];
            bucket.push(s);
            byWeek.set(week, bucket);
          }
          return [...byWeek.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([weekStart, items]) => {
              const tonnages = items.map((i) => i.tonnageKg).filter((v): v is number => v !== null);
              return {
                date: weekStart,
                tonnageKg: median(tonnages),
                sets: median(items.map((i) => i.sets.length)) ?? 0,
                reps: median(items.map((i) => i.totalReps)) ?? 0,
                sessionCount: items.length,
              };
            });
        })();

        const firstTonnages = firstEx.map((s) => s.tonnageKg).filter((v): v is number => v !== null);
        const secondTonnages = secondEx.map((s) => s.tonnageKg).filter((v): v is number => v !== null);
        const firstWeights = firstEx.map((s) => s.topSet.weightKg).filter((v): v is number => v !== null);
        const secondWeights = secondEx.map((s) => s.topSet.weightKg).filter((v): v is number => v !== null);

        return {
          key: ex.key,
          name: ex.name,
          nameUk: ex.nameUk,
          stableKey: ex.stableKey,
          role: ex.role,
          resistanceType: ex.resistanceType,
          sessionCount: sessionList.length,
          totalSets: sessionList.reduce((sum, s) => sum + s.sets.length, 0),
          bestSet,
          halves: {
            first: {
              from: split.firstFrom,
              to: split.firstTo,
              sessionCount: firstEx.length,
              medianTonnageKg: median(firstTonnages),
              medianTopWeightKg: median(firstWeights),
              medianTopReps: median(firstEx.map((s) => s.topSet.reps)),
            },
            second: {
              from: split.secondFrom,
              to: split.secondTo,
              sessionCount: secondEx.length,
              medianTonnageKg: median(secondTonnages),
              medianTopWeightKg: median(secondWeights),
              medianTopReps: median(secondEx.map((s) => s.topSet.reps)),
            },
          },
          topSetSeries,
          volumeSeries,
          sessions: [...sessionList].reverse().map((s) => ({
            sessionId: s.sessionId,
            date: s.date,
            sets: s.sets,
          })),
        };
      })
      .sort((a, b) =>
        (a.role === b.role ? 0 : a.role === "primary" ? -1 : 1)
        || b.sessionCount - a.sessionCount
        || b.totalSets - a.totalSets
        || a.name.localeCompare(b.name),
      );

    return {
      groupId: groupDef.id,
      primaryV2GroupId: groupDef.v2GroupIds[0],
      v2GroupIds: groupDef.v2GroupIds,
      primarySets,
      assistingSets,
      totalSets,
      sessionCount: groupSessions.length,
      weeklyMedianSets: weeklySetCounts.size > 0 ? median([...weeklySetCounts.values()]) : null,
      heatmapIntensity: 0,
      halves: {
        first: {
          from: split.firstFrom,
          to: split.firstTo,
          sessionCount: groupFirst.length,
          medianTonnageKg: median(groupFirst.filter((s) => s.hasLoad).map((s) => round1(s.tonnageKg))),
          medianSets: median(groupFirst.map((s) => s.sets)),
        },
        second: {
          from: split.secondFrom,
          to: split.secondTo,
          sessionCount: groupSecond.length,
          medianTonnageKg: median(groupSecond.filter((s) => s.hasLoad).map((s) => round1(s.tonnageKg))),
          medianSets: median(groupSecond.map((s) => s.sets)),
        },
      },
      exercises,
    };
  });

  const maxGroupSets = Math.max(0, ...rawGroups.map((g) => g.totalSets));
  const groups = rawGroups.map((group) => ({
    ...group,
    heatmapIntensity: maxGroupSets > 0 ? Math.round((group.totalSets / maxGroupSets) * 100) / 100 : 0,
  }));

  return {
    contract: BODY_MAP_STATS_CONTRACT_V2,
    requestedPeriod: input.period,
    effectivePeriod: {
      from: effectiveFrom,
      to: effectiveTo,
      spanDays,
    },
    aggregation,
    overview: {
      sessionCount: normalizedSessions.length,
      totalSetCount,
      sessionsPerWeek,
      halves: {
        first: {
          from: split.firstFrom,
          to: split.firstTo,
          sessionCount: firstHalfSessions.length,
          medianTonnageKg: median(firstHalfSessions.filter((s) => s.hasLoad).map((s) => s.tonnageKg)),
          medianSets: median(firstHalfSessions.map((s) => s.totalSets)),
        },
        second: {
          from: split.secondFrom,
          to: split.secondTo,
          sessionCount: secondHalfSessions.length,
          medianTonnageKg: median(secondHalfSessions.filter((s) => s.hasLoad).map((s) => s.tonnageKg)),
          medianSets: median(secondHalfSessions.map((s) => s.totalSets)),
        },
      },
      sessionSeries,
      weeklyRhythm,
      rirDistribution: {
        rir01,
        rir23,
        rir4Plus,
        unknown: rirUnknown,
        totalSets: totalSetCount,
        medianRir: median(knownRirs),
      },
    },
    groups,
  };
}

/** Expands coarse-group heatmap intensities onto every underlying V2 group id for 3D scene tinting. */
export function buildV2HeatmapByGroupId(
  groups: readonly BodyMapMuscleGroupStatsV2[],
): Partial<Record<BodyMapGroupIdV2, number>> {
  const result: Partial<Record<BodyMapGroupIdV2, number>> = {};
  for (const group of groups) {
    for (const v2Id of group.v2GroupIds) {
      result[v2Id] = group.heatmapIntensity;
    }
  }
  return result;
}
