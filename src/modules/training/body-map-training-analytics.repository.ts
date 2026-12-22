import { prisma } from "@/lib/db/prisma";
import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { SleepRepository } from "@/modules/health/sleep.repository";
import { summarizeBodyMapEnergyBalanceContextV1 } from "@/modules/training/body-map-energy-balance-context-v1";
import {
  buildBodyMapTrainingAnalyticsV1,
  bodyMapAnalyticsWindowStartV1,
  bodyMapLocalDateV1,
  type BodyMapAnalyticsSessionIntentV1,
  type BodyMapAnalyticsMonthsV1,
  type BodyMapAnalyticsWeeksV1,
  type BodyMapTrainingAnalyticsResponseV1,
} from "@/modules/training/body-map-training-analytics-v1";
import {
  bodyMapPeriodWindowStartV2,
  buildBodyMapStatsV2,
  type BodyMapPeriodV2,
  type BodyMapStatsResponseV2,
} from "@/modules/training/body-map-stats-v2";

/** Read-only, profile-scoped projection over immutable session exercise snapshots and actual set rows. */
export async function readBodyMapTrainingAnalyticsV1(
  profileId: number,
  weeks: BodyMapAnalyticsWeeksV1,
  now = new Date(),
  months?: BodyMapAnalyticsMonthsV1,
): Promise<BodyMapTrainingAnalyticsResponseV1> {
  const modelEpisodes = createModelEpisodeRepository(profileId);
  // Episode timezone improves date-only boundaries, but its lookup is not a
  // prerequisite for the underlying training analytics.
  const activeEpisode = await modelEpisodes.getActive().catch(() => null);
  const calendarTimeZone = activeEpisode?.timezone ?? DEFAULT_TIME_ZONE;
  const periodStart = bodyMapAnalyticsWindowStartV1({ now, weeks, months });
  // Preserve the existing 12-week per-user baseline needed to classify lighter sessions.
  const lookback = new Date(periodStart.getTime() - 12 * 7 * 86_400_000);
  const dateOnlyFrom = bodyMapLocalDateV1(lookback, calendarTimeZone);
  const dateOnlyTo = bodyMapLocalDateV1(now, calendarTimeZone);
  const rows = await prisma.strengthDiarySession.findMany({
    where: {
      profileId,
      status: "COMPLETED",
      OR: [
        { entryMode: { not: "MANUAL_RETROSPECTIVE" }, effectiveAccountingAt: { gte: lookback, lte: now } },
        { entryMode: { not: "MANUAL_RETROSPECTIVE" }, matchedWorkout: { is: { startAt: { gte: lookback, lte: now } } } },
        { entryMode: { not: "MANUAL_RETROSPECTIVE" }, webStartedAt: { gte: lookback, lte: now } },
        { entryMode: { not: "MANUAL_RETROSPECTIVE" }, createdAt: { gte: lookback, lte: now } },
        { entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: { gte: dateOnlyFrom, lte: dateOnlyTo } },
      ],
    },
    select: {
      id: true,
      entryMode: true,
      trainingLocalDate: true,
      effectiveAccountingAt: true,
      matchedWorkout: { select: { startAt: true } },
      webStartedAt: true,
      createdAt: true,
      accountingTimeZone: true,
      sessionIntent: true,
      sessionLoadAssessment: true,
      trainingBlockLabel: true,
      trainingWeekNumber: true,
      exercises: {
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          snapshotExerciseName: true,
          sortOrder: true,
          plannedSets: true,
          plannedRepsMin: true,
          plannedRepsMax: true,
          plannedRir: true,
          resistanceType: true,
          muscleMappingSnapshot: true,
          sourceExerciseCatalog: { select: { stableKey: true } },
          sets: {
            orderBy: { setNumber: "asc" },
            select: {
              id: true,
              setNumber: true,
              reps: true,
              weightKg: true,
              bandNominalResistanceKg: true,
              loadAccountingOverride: true,
              rir: true,
              restBeforeSeconds: true,
              completedAt: true,
            },
          },
        },
      },
    },
  });

  const analytics = buildBodyMapTrainingAnalyticsV1({
    weeks,
    months,
    now,
    calendarTimeZone,
    sessions: rows.map((row) => ({
      id: row.id,
      entryMode: row.entryMode,
      trainingLocalDate: row.trainingLocalDate,
      effectiveAccountingAt: row.effectiveAccountingAt,
      matchedWorkout: row.matchedWorkout,
      webStartedAt: row.webStartedAt,
      createdAt: row.createdAt,
      accountingTimeZone: row.accountingTimeZone,
      sessionIntent: (row.sessionIntent as BodyMapAnalyticsSessionIntentV1 | null) ?? null,
      sessionLoadAssessment: row.sessionLoadAssessment as "LIGHTER" | "NOT_LIGHTER" | null,
      trainingBlockLabel: row.trainingBlockLabel,
      trainingWeekNumber: row.trainingWeekNumber,
      exercises: row.exercises.map((exercise) => ({
        id: exercise.id,
        snapshotExerciseName: exercise.snapshotExerciseName,
        sortOrder: exercise.sortOrder,
        plannedSets: exercise.plannedSets,
        plannedRepsMin: exercise.plannedRepsMin,
        plannedRepsMax: exercise.plannedRepsMax,
        plannedRir: exercise.plannedRir,
        resistanceType: exercise.resistanceType,
        muscleMappingSnapshot: exercise.muscleMappingSnapshot,
        sourceExerciseCatalog: exercise.sourceExerciseCatalog,
        sets: exercise.sets.map((set) => ({
          id: set.id,
          setNumber: set.setNumber,
          reps: set.reps,
          weightKg: set.weightKg?.toNumber() ?? null,
          bandNominalResistanceKg: set.bandNominalResistanceKg?.toNumber() ?? null,
          loadAccountingOverride: set.loadAccountingOverride,
          rir: set.rir,
          restBeforeSeconds: set.restBeforeSeconds,
          completedAt: set.completedAt,
        })),
      })),
    })),
  });

  const sessionById = new Map(rows.map((row) => [row.id, row]));
  const periodFromDate = bodyMapLocalDateV1(new Date(analytics.period.from), calendarTimeZone);
  const periodToDate = bodyMapLocalDateV1(new Date(analytics.period.to), calendarTimeZone);
  const [healthRows, sleepByDateAndZone, energySource] = await Promise.all([
    prisma.dailyHealthData.findMany({
      where: { profileId, date: { gte: periodFromDate, lte: periodToDate } },
      select: { date: true, caloriesKcal: true, proteinG: true, updatedAt: true },
    }),
    (async () => {
      const datesByTimeZone = new Map<string, Set<string>>();
      for (const item of analytics.sessions) {
        const source = sessionById.get(item.id);
        const timeZone = source?.entryMode === "MANUAL_RETROSPECTIVE"
          ? calendarTimeZone
          : source?.accountingTimeZone || "UTC";
        const dates = datesByTimeZone.get(timeZone) ?? new Set<string>();
        dates.add(item.sessionDate);
        datesByTimeZone.set(timeZone, dates);
      }
      const entries = await Promise.all([...datesByTimeZone.entries()].map(async ([timeZone, dates]) => {
        const summaries = await new SleepRepository(profileId).summariesByDates([...dates], timeZone);
        return [...summaries.entries()].map(([date, summary]) => [`${timeZone}|${date}`, summary] as const);
      }));
      return new Map(entries.flat());
    })(),
    (async () => {
      try {
        if (!activeEpisode) return { activeEpisodeId: null, modeledDays: [], modelHistoryCurrent: false };
        const history = await modelEpisodes.history({
          episodeId: activeEpisode.id,
          from: periodFromDate,
          to: periodToDate,
          limit: 366,
          offset: 0,
        });
        return { activeEpisodeId: activeEpisode.id, modeledDays: history?.days ?? [], modelHistoryCurrent: history !== null };
      } catch {
        return { activeEpisodeId: null, modeledDays: [], modelHistoryCurrent: false };
      }
    })(),
  ]);
  const energyBalanceContext = summarizeBodyMapEnergyBalanceContextV1({
    periodFrom: periodFromDate,
    periodTo: periodToDate,
    ...energySource,
    nutritionDays: healthRows,
  });
  const healthByDate = new Map(healthRows.map((row) => [row.date, row]));
  const sessionContexts = analytics.sessions.map((item) => {
    const session = sessionById.get(item.id);
    const timeZone = session?.entryMode === "MANUAL_RETROSPECTIVE"
      ? calendarTimeZone
      : session?.accountingTimeZone ?? null;
    const sleep = sleepByDateAndZone.get(`${timeZone || "UTC"}|${item.sessionDate}`);
    const health = healthByDate.get(item.sessionDate);
    const hasNutrition = health?.caloriesKcal != null || health?.proteinG != null;
    return {
      sessionId: item.id,
      sessionDate: item.sessionDate,
      timeZone,
      sleep: sleep ? {
        status: "recorded" as const,
        sleepDate: sleep.sleepDate,
        totalSleepMinutes: sleep.totalSleepMinutes,
        segmentCount: sleep.segmentCount,
        source: sleep.sources,
        dateAttribution: sleep.sleepDateAttribution,
      } : null,
      nutrition: {
        status: hasNutrition ? "recorded" as const : "unavailable" as const,
        date: item.sessionDate,
        caloriesKcal: health?.caloriesKcal ?? null,
        proteinG: health?.proteinG ?? null,
        source: hasNutrition ? "daily-health-record" as const : null,
        updatedAt: hasNutrition ? health!.updatedAt.toISOString() : null,
      },
    };
  });

  return { ...analytics, sessionContexts, energyBalanceContext };
}

/** Read-only, profile-scoped BodyMap v2 stats over completed training sessions (supports all-time). */
export async function readBodyMapStatsV2(
  profileId: number,
  period: BodyMapPeriodV2,
  now = new Date(),
): Promise<BodyMapStatsResponseV2> {
  const modelEpisodes = createModelEpisodeRepository(profileId);
  const activeEpisode = await modelEpisodes.getActive().catch(() => null);
  const calendarTimeZone = activeEpisode?.timezone ?? DEFAULT_TIME_ZONE;
  const today = bodyMapLocalDateV1(now, calendarTimeZone);
  const windowFrom = bodyMapPeriodWindowStartV2(today, period);
  const queryStart = windowFrom ? new Date(Date.parse(`${windowFrom}T00:00:00.000Z`) - 2 * 86_400_000) : null;

  const [rows, weightRows] = await Promise.all([
    prisma.strengthDiarySession.findMany({
      where: {
        profileId,
        status: "COMPLETED",
        ...(queryStart && windowFrom ? {
          OR: [
            { entryMode: { not: "MANUAL_RETROSPECTIVE" }, effectiveAccountingAt: { gte: queryStart, lte: now } },
            { entryMode: { not: "MANUAL_RETROSPECTIVE" }, matchedWorkout: { is: { startAt: { gte: queryStart, lte: now } } } },
            { entryMode: { not: "MANUAL_RETROSPECTIVE" }, webStartedAt: { gte: queryStart, lte: now } },
            { entryMode: { not: "MANUAL_RETROSPECTIVE" }, createdAt: { gte: queryStart, lte: now } },
            { entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: { gte: windowFrom, lte: today } },
          ],
        } : {}),
      },
      select: {
        id: true,
        entryMode: true,
        trainingLocalDate: true,
        effectiveAccountingAt: true,
        matchedWorkout: { select: { startAt: true } },
        webStartedAt: true,
        createdAt: true,
        accountingTimeZone: true,
        sessionIntent: true,
        sessionLoadAssessment: true,
        trainingBlockLabel: true,
        trainingWeekNumber: true,
        exercises: {
          orderBy: { sortOrder: "asc" },
          select: {
            id: true,
            snapshotExerciseName: true,
            sortOrder: true,
            plannedSets: true,
            plannedRepsMin: true,
            plannedRepsMax: true,
            plannedRir: true,
            resistanceType: true,
            muscleMappingSnapshot: true,
            loadAccountingConfigSnapshot: true,
            sourceExerciseCatalog: { select: { stableKey: true } },
            sets: {
              orderBy: { setNumber: "asc" },
              select: {
                id: true,
                setNumber: true,
                reps: true,
                weightKg: true,
                bandNominalResistanceKg: true,
                loadAccountingOverride: true,
                rir: true,
                restBeforeSeconds: true,
                completedAt: true,
              },
            },
          },
        },
      },
    }),
    prisma.dailyHealthData.findMany({
      where: { profileId, weightKg: { not: null } },
      orderBy: { date: "asc" },
      select: { date: true, weightKg: true },
    }).catch(() => []),
  ]);

  return buildBodyMapStatsV2({
    period,
    now,
    calendarTimeZone,
    bodyweightByDate: weightRows.flatMap((row) =>
      row.weightKg !== null && Number.isFinite(row.weightKg) && row.weightKg > 0
        ? [{ date: row.date, weightKg: row.weightKg }]
        : [],
    ),
    sessions: rows.map((row) => ({
      id: row.id,
      entryMode: row.entryMode,
      trainingLocalDate: row.trainingLocalDate,
      effectiveAccountingAt: row.effectiveAccountingAt,
      matchedWorkout: row.matchedWorkout,
      webStartedAt: row.webStartedAt,
      createdAt: row.createdAt,
      accountingTimeZone: row.accountingTimeZone,
      sessionIntent: (row.sessionIntent as BodyMapAnalyticsSessionIntentV1 | null) ?? null,
      sessionLoadAssessment: row.sessionLoadAssessment as "LIGHTER" | "NOT_LIGHTER" | null,
      trainingBlockLabel: row.trainingBlockLabel,
      trainingWeekNumber: row.trainingWeekNumber,
      exercises: row.exercises.map((exercise) => ({
        id: exercise.id,
        snapshotExerciseName: exercise.snapshotExerciseName,
        sortOrder: exercise.sortOrder,
        plannedSets: exercise.plannedSets,
        plannedRepsMin: exercise.plannedRepsMin,
        plannedRepsMax: exercise.plannedRepsMax,
        plannedRir: exercise.plannedRir,
        resistanceType: exercise.resistanceType,
        muscleMappingSnapshot: exercise.muscleMappingSnapshot,
        loadAccountingConfigSnapshot: exercise.loadAccountingConfigSnapshot,
        sourceExerciseCatalog: exercise.sourceExerciseCatalog,
        sets: exercise.sets.map((set) => ({
          id: set.id,
          setNumber: set.setNumber,
          reps: set.reps,
          weightKg: set.weightKg?.toNumber() ?? null,
          bandNominalResistanceKg: set.bandNominalResistanceKg?.toNumber() ?? null,
          loadAccountingOverride: set.loadAccountingOverride,
          rir: set.rir,
          restBeforeSeconds: set.restBeforeSeconds,
          completedAt: set.completedAt,
        })),
      })),
    })),
  });
}
