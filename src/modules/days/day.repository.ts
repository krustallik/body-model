import { randomUUID } from "node:crypto";
import { normalizeDailyMeasurements, prepareDailyMeasurementsForWrite } from "@/modules/days/measurement-policy";
import { summarizeDayWorkouts } from "@/modules/days/day-workout-presentation";
import { TrainingDayFactRepository } from "@/modules/days/training-day-fact.repository";
import type { TrainingDayFact } from "@/modules/days/training-day-fact";
import { emptyTrainingDayFact } from "@/modules/days/training-day-fact-empty";
import { MANUAL_HISTORY_SOURCE_PREFIX, workoutFingerprint } from "@/modules/health/workout-source-identity";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { SleepRepository } from "@/modules/health/sleep.repository";
import type { ActiveEnergyPublicationStatusV1 } from "@/modules/activity/active-energy-publication";
import { logEvent } from "@/lib/logger";
import { listExperimentalStrengthEnergySessionsForWeightDate } from "@/modules/training/experimental-strength-energy-shadow.service";
import { enqueueTrainingSourceChangeInTransaction } from "@/modules/training/training-refresh-queue";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import {
  invalidateStepperMassDependenciesInTransactionV1,
  invalidateWorkoutEnergyInTransactionV1,
} from "@/modules/activity/active-energy-invalidation";
import { DuplicateDayError, DuplicateWorkoutError } from "./day.errors";
import {
  addCalendarDays,
  inclusiveCalendarDayCount,
  MAX_MATERIALIZED_TRAINING_DAY_RANGE_DAYS,
} from "./calendar-range";
import type {
  CreateDailyMetricInput,
  DailyMetricListQuery,
  UpdateDailyMetricInput,
} from "./day.schema";
import { DAILY_METRIC_FIELDS, type DailyMetricDto, type NightlySleepSummaryDto } from "./day.types";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { HISTORY_PAGE_SIZE, historyDateKeyPage } from "./history-pagination";
import type { HistoryChartDay } from "./history-chart-data";

const dailyMetricSelect = {
  date: true,
  weightKg: true,
  bodyFatPercent: true,
  caloriesKcal: true,
  proteinG: true,
  fatG: true,
  carbsG: true,
  steps: true,
  activeEnergyKcal: true,
  averageWalkingSpeedKmh: true,
  walkingDistanceKm: true,
  strengthTrainingMinutes: true,
  workoutFeedObserved: true,
  updatedAt: true,
  workouts: {
    where: { hiddenFromHistory: false },
    select: {
      id: true,
      type: true,
      startAt: true,
      endAt: true,
      durationMinutes: true,
      activeEnergyKcal: true,
      syncProtected: true,
      matchedDiarySession: {
        select: {
          id: true,
          program: { select: { name: true } },
        },
      },
    },
    orderBy: { startAt: "asc" as const },
  },
  heartRateSamples: { select: { timestamp: true, bpm: true }, orderBy: { timestamp: "asc" as const } },
  restingHeartRateSamples: { select: { timestamp: true, bpm: true }, orderBy: { timestamp: "asc" as const } },
} satisfies Prisma.DailyHealthDataSelect;

type DailyMetricRecord = Prisma.DailyHealthDataGetPayload<{ select: typeof dailyMetricSelect }>;

type DailyMetricShadowReplayer = {
  replayFrom(profileId: number, date: string, options?: {
    weightSourceChanged?: boolean;
    affectedWorkoutIds?: readonly number[];
  }): Promise<ActiveEnergyPublicationStatusV1>;
};

/**
 * A bodyweight change on a day is the same Training input as a Health weight
 * change: completed strength sessions on that date must rebuild their
 * accounting snapshot. Queue that durable work in the caller's transaction;
 * the Training worker performs the rebuild, not the day write.
 */
async function enqueueWeightAccountingRefreshInTransaction(
  tx: Prisma.TransactionClient,
  profileId: number,
  date: string,
): Promise<void> {
  const sessionIds = await listExperimentalStrengthEnergySessionsForWeightDate({
    profileId, date, refreshHistoricalAsOfFallback: true,
  });
  if (sessionIds.length === 0) return;
  await enqueueTrainingSourceChangeInTransaction(tx, {
    profileId,
    operationKind: "health-strength-input-refresh",
    affectedSessionIds: sessionIds,
    publicationBlockSourceKeys: sessionIds.map(String),
    oldModelDates: [date],
    newModelDates: [date],
    deadlineMode: "health-fast",
  });
}

// Daily metric writes never replay the model or publish Active Energy inline.
// The source write already invalidates the production lifecycle through the
// DB source triggers; the Training worker rebuilds from the episode start on
// the profile's staggered daily slot or on a manual recalculation. Readers
// therefore see the model as stale until that durable refresh republishes.
export async function replayProductionDailyMetricShadowsV1(
  profileId: number,
  date: string,
): Promise<ActiveEnergyPublicationStatusV1> {
  void profileId;
  void date;
  return "stale";
}

async function restoreDailyPublicationRetryFenceV1(
  lifecycle: Pick<PhysiologyV7PersistenceRepository, "blockUnifiedPublication">,
  profileId: number,
  date: string,
  blockToken: { revision: number; fromDate: string } | null,
): Promise<void> {
  await lifecycle.blockUnifiedPublication({
    profileId,
    fromDate: blockToken?.fromDate ?? date,
    source: "day",
    sourceKey: date,
  });
}

const productionShadowReplayer: DailyMetricShadowReplayer = {
  replayFrom: (profileId, date) => replayProductionDailyMetricShadowsV1(profileId, date),
};

function workoutCreateData(workouts: NonNullable<CreateDailyMetricInput["workouts"]>, profileId: number) {
  const unique = new Map<string, {
    profileId: number;
    type: string;
    startAt: Date;
    endAt: Date;
    durationMinutes: number;
    activeEnergyKcal: number | null;
    sourceIdentity: string;
    syncProtected: boolean;
  }>();
  for (const workout of workouts) {
    const startAt = new Date(workout.startAt);
    const endAt = new Date(startAt.getTime() + workout.durationMinutes * 60_000);
    const fields = {
      profileId,
      type: workout.type,
      startAt,
      endAt,
      durationMinutes: workout.durationMinutes,
      activeEnergyKcal: workout.activeEnergyKcal ?? null,
      sourceIdentity: `${MANUAL_HISTORY_SOURCE_PREFIX}${randomUUID()}`,
      syncProtected: true,
    };
    unique.set(workoutFingerprint(fields), fields);
  }
  return [...unique.values()];
}

function sameEditableWorkoutInputs(
  existing: { type: string; startAt: Date; endAt: Date; durationMinutes: number | null; activeEnergyKcal: number | null },
  submitted: { type: string; startAt: Date; endAt: Date; durationMinutes: number; activeEnergyKcal: number | null },
): boolean {
  return existing.type === submitted.type
    && existing.startAt.getTime() === submitted.startAt.getTime()
    && existing.endAt.getTime() === submitted.endAt.getTime()
    && existing.durationMinutes === submitted.durationMinutes
    && existing.activeEnergyKcal === submitted.activeEnergyKcal;
}

function decimalToNumber(value: Prisma.Decimal | null): number | null {
  return value === null ? null : value.toNumber();
}

function sameStoredMetricValue(current: unknown, next: unknown): boolean {
  if (next === undefined) return true;
  if (current === null || current === undefined || next === null) return current === next;
  if (typeof current === "number") return current === next;
  return typeof current === "object" && current !== null
    && "equals" in current && typeof current.equals === "function"
    && current.equals(next);
}

function heartRateSummary(samples: Array<{ timestamp: Date; bpm: number }> | undefined) {
  const observedSamples = samples ?? [];
  const values = observedSamples.map(({ bpm }) => bpm);
  const latest = observedSamples.at(-1) ?? null;
  return {
    sampleCount: observedSamples.length,
    minBpm: values.length ? Math.min(...values) : null,
    maxBpm: values.length ? Math.max(...values) : null,
    avgBpm: values.length ? values.reduce((sum, bpm) => sum + bpm, 0) / values.length : null,
    latestBpm: latest?.bpm ?? null,
    latestTimestamp: latest?.timestamp.toISOString() ?? null,
    samples: observedSamples.map((sample) => ({ timestamp: sample.timestamp.toISOString(), bpm: sample.bpm })),
  };
}

function rawWorkoutEvents(fact: TrainingDayFact) {
  return fact.events.map((event) => ({
    id: event.workoutId ?? undefined,
    type: event.type,
    startAt: event.occurrenceAt === null ? null : new Date(event.occurrenceAt),
    endAt: event.endAt === null ? null : new Date(event.endAt),
    durationMinutes: event.durationMinutes,
    activeEnergyKcal: event.activeEnergyKcal,
    syncProtected: event.syncProtected,
    manualEditable: event.manualEditable,
    energySource: event.energySource,
    diaryOnly: event.diaryOnly,
    executionStatus: event.executionStatus,
    matchedDiarySession: event.diarySessionId === null ? null : {
      id: event.diarySessionId,
      program: event.diaryProgramName === null ? null : { name: event.diaryProgramName },
    },
    exerciseDetailAvailability: event.exerciseDetailAvailability,
    loggedSetCount: event.loggedSetCount,
  }));
}

function toDto(
  record: DailyMetricRecord,
  samples?: {
    heartRate: Array<{ timestamp: Date; bpm: number }>;
    restingHeartRate: Array<{ timestamp: Date; bpm: number }>;
  },
  sleep?: NightlySleepSummaryDto | null,
  trainingDayFact: TrainingDayFact = emptyTrainingDayFact(record.date),
): DailyMetricDto {
  record = normalizeDailyMeasurements(record);
  const strengthTrainingMinutes = decimalToNumber(record.strengthTrainingMinutes);
  const summary = summarizeDayWorkouts({
    workouts: rawWorkoutEvents(trainingDayFact),
    legacyStrengthTrainingMinutes: strengthTrainingMinutes,
    trainingDayFact,
  });
  const restingHeartRate = heartRateSummary(samples?.restingHeartRate ?? record.restingHeartRateSamples);
  return {
    date: record.date,
    hasHealthRecord: true,
    weightKg: record.weightKg,
    bodyFatPercent: decimalToNumber(record.bodyFatPercent),
    caloriesKcal: record.caloriesKcal,
    proteinG: record.proteinG,
    fatG: record.fatG,
    carbsG: record.carbsG,
    steps: record.steps,
    activeEnergyKcal: record.activeEnergyKcal,
    averageWalkingSpeedKmh: decimalToNumber(record.averageWalkingSpeedKmh),
    walkingDistanceKm: decimalToNumber(record.walkingDistanceKm),
    strengthTrainingMinutes,
    updatedAt: record.updatedAt.toISOString(),
    workouts: summary.workouts,
    totalWorkoutMinutes: summary.totalWorkoutMinutes,
    workoutSource: summary.workoutSource,
    workoutFeedObserved: record.workoutFeedObserved ?? null,
    trainingDayFact,
    heartRate: heartRateSummary(samples?.heartRate ?? record.heartRateSamples),
    restingHeartRate,
    restingHeartRateBpm: restingHeartRate.latestBpm,
    sleepMinutes: sleep?.totalSleepMinutes ?? null,
    sleep: sleep ?? null,
  };
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export class DailyMetricRepository {
  private readonly trainingFacts: TrainingDayFactRepository;
  private readonly profileId: number;
  private readonly shadowReplayer: DailyMetricShadowReplayer | null;

  constructor(
    profileId: number,
    private readonly client: PrismaClient = prisma,
    shadowReplayer?: DailyMetricShadowReplayer | null,
  ) {
    this.profileId = requireProfileId(profileId);
    this.shadowReplayer = shadowReplayer === undefined ? client === prisma ? productionShadowReplayer : null : shadowReplayer;
    this.trainingFacts = new TrainingDayFactRepository(this.profileId, client);
  }

  private async replayAndReadPublicationStatus(
    date: string,
    options: { weightSourceChanged?: boolean; affectedWorkoutIds?: readonly number[] } = {},
  ): Promise<ActiveEnergyPublicationStatusV1> {
    if (this.shadowReplayer === null) return "not-run";
    try {
      return await this.shadowReplayer.replayFrom(this.profileId, date, options);
    } catch (error) {
      logEvent("warn", "daily_metric_publication_failed_after_source_write", {
        date,
        errorType: error instanceof Error ? error.name : "unknown",
      });
      return "stale";
    }
  }

  async list(query: DailyMetricListQuery): Promise<DailyMetricDto[]> {
    return (await this.listWithTrainingFacts(query)).days;
  }

  async listWithTrainingFacts(query: DailyMetricListQuery, selectedTrainingDateKeys?: readonly string[]): Promise<{
    days: DailyMetricDto[];
    trainingDays: TrainingDayFact[];
  }> {
    const records = await this.client.dailyHealthData.findMany({
      where: {
        profileId: this.profileId,
        date: selectedTrainingDateKeys === undefined
          ? { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) }
          : { in: [...selectedTrainingDateKeys] },
      },
      orderBy: { date: "desc" },
      take: query.limit,
      skip: query.offset,
      select: dailyMetricSelect,
    });

    const dates = records.map(({ date }) => date);
    const selectedDates = selectedTrainingDateKeys === undefined ? dates : [...selectedTrainingDateKeys];
    const pageDates = records.map(({ date }) => date).sort();
    const trainingRangeDates = selectedTrainingDateKeys === undefined
      ? pageDates
      : [...selectedTrainingDateKeys].sort();
    const factsRange = query.includeTrainingDays === false && trainingRangeDates.length > 0
      ? { from: trainingRangeDates[0], to: trainingRangeDates.at(-1) }
      : { from: query.from, to: query.to };
    const eventFacts = query.includeTrainingDays === false && pageDates.length === 0
      ? selectedTrainingDateKeys === undefined || selectedTrainingDateKeys.length === 0
        ? []
        : await this.trainingFacts.list(factsRange)
      : await this.trainingFacts.list(factsRange);
    const factByDate = new Map(eventFacts.map((fact) => [fact.date, fact]));
    const trainingDaysByDate = new Map<string, TrainingDayFact>();
    if (query.includeTrainingDays !== false) {
      for (const fact of eventFacts) trainingDaysByDate.set(fact.date, fact);
      for (const date of dates) {
        if (!trainingDaysByDate.has(date)) trainingDaysByDate.set(date, emptyTrainingDayFact(date));
      }
      // Explicit calendar ranges return an explicit zero fact for every date.
      if (query.from && query.to) {
        for (let date = query.from; date <= query.to; date = addCalendarDays(date, 1)) {
          if (!trainingDaysByDate.has(date)) trainingDaysByDate.set(date, emptyTrainingDayFact(date));
        }
      }
    } else if (selectedTrainingDateKeys !== undefined) {
      const selectedDateSet = new Set(selectedTrainingDateKeys);
      for (const fact of eventFacts) {
        if (selectedDateSet.has(fact.date)) trainingDaysByDate.set(fact.date, fact);
      }
    }
    const trainingDays = [...trainingDaysByDate.values()].sort((left, right) => right.date.localeCompare(left.date));

    const readClient = this.client as unknown as {
      heartRateSample?: { findMany(args: unknown): Promise<Array<{ date: string; timestamp: Date; bpm: number }>> };
      restingHeartRateSample?: { findMany(args: unknown): Promise<Array<{ date: string; timestamp: Date; bpm: number }>> };
    };
    if (selectedDates.length === 0) {
      return { days: [], trainingDays };
    }

    const [heartRateRows, restingRows, sleepByDate] = await Promise.all([
      readClient.heartRateSample
        ? readClient.heartRateSample.findMany({ where: { profileId: this.profileId, date: { in: selectedDates } }, select: { date: true, timestamp: true, bpm: true }, orderBy: { timestamp: "asc" } })
        : Promise.resolve([] as Array<{ date: string; timestamp: Date; bpm: number }>),
      readClient.restingHeartRateSample
        ? readClient.restingHeartRateSample.findMany({ where: { profileId: this.profileId, date: { in: selectedDates } }, select: { date: true, timestamp: true, bpm: true }, orderBy: { timestamp: "asc" } })
        : Promise.resolve([] as Array<{ date: string; timestamp: Date; bpm: number }>),
      new SleepRepository(this.profileId, this.client).summariesByDates(selectedDates),
    ]);
    const group = (rows: Array<{ date: string; timestamp: Date; bpm: number }>) => rows.reduce<Map<string, Array<{ timestamp: Date; bpm: number }>>>((result, row) => {
      result.set(row.date, [...(result.get(row.date) ?? []), { timestamp: row.timestamp, bpm: row.bpm }]);
      return result;
    }, new Map());
    const heartRate = group(heartRateRows);
    const restingHeartRate = group(restingRows);
    const dayByDate = new Map(records.map((record) => [record.date, toDto(
      record,
      { heartRate: heartRate.get(record.date) ?? [], restingHeartRate: restingHeartRate.get(record.date) ?? [] },
      sleepByDate.get(record.date) ?? null,
      factByDate.get(record.date) ?? emptyTrainingDayFact(record.date),
    )]));
    if (selectedTrainingDateKeys !== undefined) {
      for (const date of selectedTrainingDateKeys) {
        if (dayByDate.has(date)) continue;
        const fact = factByDate.get(date) ?? emptyTrainingDayFact(date);
        const summary = summarizeDayWorkouts({ workouts: rawWorkoutEvents(fact), legacyStrengthTrainingMinutes: null, trainingDayFact: fact });
        const emptyMetrics = Object.fromEntries(DAILY_METRIC_FIELDS.map((field) => [field, null])) as Record<(typeof DAILY_METRIC_FIELDS)[number], number | null>;
        const resting = heartRateSummary(restingHeartRate.get(date));
        dayByDate.set(date, {
          ...emptyMetrics,
          date,
          updatedAt: null,
          hasHealthRecord: false,
          workouts: summary.workouts,
          totalWorkoutMinutes: summary.totalWorkoutMinutes,
          workoutSource: summary.workoutSource,
          workoutFeedObserved: null,
          trainingDayFact: fact,
          heartRate: heartRateSummary(heartRate.get(date)),
          restingHeartRate: resting,
          restingHeartRateBpm: resting.latestBpm,
          sleepMinutes: sleepByDate.get(date)?.totalSleepMinutes ?? null,
          sleep: sleepByDate.get(date) ?? null,
        });
      }
    }
    const days = [...dayByDate.values()].sort((left, right) => right.date.localeCompare(left.date));
    return { days, trainingDays };
  }

  async historyPage(input: { from?: string; to: string; page: number }): Promise<{
    days: DailyMetricDto[];
    trainingDays: TrainingDayFact[];
    page: number;
    pageCount: number;
    totalDateKeys: number;
    hasPrevious: boolean;
    hasNext: boolean;
  }> {
    const range = { ...(input.from ? { from: input.from } : {}), to: input.to };
    const [healthRows, trainingDateKeys] = await Promise.all([
      this.client.dailyHealthData.findMany({
        where: {
          profileId: this.profileId,
          date: {
            ...(input.from ? { gte: input.from } : {}),
            lte: input.to,
          },
        },
        distinct: ["date"],
        orderBy: { date: "desc" },
        select: { date: true },
      }),
      this.trainingFacts.listDateKeys(range),
    ]);
    const datePage = historyDateKeyPage({
      healthDateKeys: healthRows.map(({ date }) => date),
      trainingDateKeys,
      requestedPage: input.page,
      pageSize: HISTORY_PAGE_SIZE,
    });
    if (datePage.dateKeys.length === 0) {
      return {
        days: [], trainingDays: [], page: datePage.page, pageCount: datePage.pageCount,
        totalDateKeys: datePage.totalDateKeys, hasPrevious: datePage.hasPrevious, hasNext: datePage.hasNext,
      };
    }

    const daysRange = {
      from: datePage.dateKeys.at(-1)!,
      to: datePage.dateKeys[0]!,
      limit: HISTORY_PAGE_SIZE,
      offset: 0,
      includeTrainingDays: false as const,
    };
    const { days, trainingDays } = await this.listWithTrainingFacts(daysRange, datePage.dateKeys);
    return {
      days,
      trainingDays,
      page: datePage.page,
      pageCount: datePage.pageCount,
      totalDateKeys: datePage.totalDateKeys,
      hasPrevious: datePage.hasPrevious,
      hasNext: datePage.hasNext,
    };
  }

  async historyChart(input: { from?: string; to: string }): Promise<HistoryChartDay[]> {
    const readClient = this.client as unknown as {
      restingHeartRateSample?: { findMany(args: unknown): Promise<Array<{ date: string; timestamp: Date; bpm: number }>> };
      workInterval?: { findMany(args: unknown): Promise<Array<{ date: string; startAt: Date; endAt: Date; breakMinutes: number | null }>> };
    };
    const [healthRows, trainingDays, restingRows, workRows] = await Promise.all([
      this.client.dailyHealthData.findMany({
        where: {
          profileId: this.profileId,
          date: { ...(input.from ? { gte: input.from } : {}), lte: input.to },
        },
        orderBy: { date: "asc" },
        select: {
          date: true, weightKg: true, bodyFatPercent: true, caloriesKcal: true,
          proteinG: true, fatG: true, carbsG: true, steps: true,
          averageWalkingSpeedKmh: true, walkingDistanceKm: true,
          restingHeartRateSamples: { select: { timestamp: true, bpm: true }, orderBy: { timestamp: "asc" } },
        },
      }),
      this.trainingFacts.listChartFacts({ from: input.from, to: input.to }),
      // Resting samples are read by their own calendar date. A sample whose timestamp falls
      // on another day than the synced row is intentionally not linked to that row, so the
      // relation alone cannot see it.
      readClient.restingHeartRateSample
        ? readClient.restingHeartRateSample.findMany({
          where: { profileId: this.profileId, date: { ...(input.from ? { gte: input.from } : {}), lte: input.to } },
          select: { date: true, timestamp: true, bpm: true },
          orderBy: { timestamp: "asc" },
        })
        : Promise.resolve([] as Array<{ date: string; timestamp: Date; bpm: number }>),
      readClient.workInterval
        ? readClient.workInterval.findMany({
          where: { profileId: this.profileId, date: { ...(input.from ? { gte: input.from } : {}), lte: input.to } },
          select: { date: true, startAt: true, endAt: true, breakMinutes: true },
        })
        : Promise.resolve([] as Array<{ date: string; startAt: Date; endAt: Date; breakMinutes: number | null }>),
    ]);
    // Rows are ordered by timestamp ascending, so the last value per date is the latest.
    const restingLatestByDate = new Map<string, number>();
    for (const row of restingRows) restingLatestByDate.set(row.date, row.bpm);
    const workMinutesByDate = new Map<string, number>();
    for (const row of workRows) {
      const clockMinutes = Math.max(0, Math.round((row.endAt.getTime() - row.startAt.getTime()) / 60_000));
      const netMinutes = Math.max(0, clockMinutes - (row.breakMinutes ?? 0));
      workMinutesByDate.set(row.date, (workMinutesByDate.get(row.date) ?? 0) + netMinutes);
    }
    const dates = [...new Set([
      ...healthRows.map(({ date }) => date),
      ...trainingDays.map(({ date }) => date),
      ...restingLatestByDate.keys(),
      ...workMinutesByDate.keys(),
    ])];
    const sleepByDate = await new SleepRepository(this.profileId, this.client).summariesByDates(dates);
    const healthByDate = new Map(healthRows.map((row) => [row.date, row]));
    const trainingByDate = new Map(trainingDays.map((fact) => [fact.date, fact]));
    return dates.sort((left, right) => left.localeCompare(right)).map((date) => {
      const health = healthByDate.get(date);
      const training = trainingByDate.get(date);
      return {
        date,
        weightKg: health?.weightKg ?? null,
        bodyFatPercent: decimalToNumber(health?.bodyFatPercent ?? null),
        caloriesKcal: health?.caloriesKcal ?? null,
        proteinG: health?.proteinG ?? null,
        fatG: health?.fatG ?? null,
        carbsG: health?.carbsG ?? null,
        steps: health?.steps ?? null,
        averageWalkingSpeedKmh: decimalToNumber(health?.averageWalkingSpeedKmh ?? null),
        walkingDistanceKm: decimalToNumber(health?.walkingDistanceKm ?? null),
        workMinutes: workMinutesByDate.has(date) ? workMinutesByDate.get(date)! : null,
        sleepMinutes: sleepByDate.get(date)?.totalSleepMinutes ?? null,
        restingHeartRateLatest: restingLatestByDate.get(date) ?? health?.restingHeartRateSamples.at(-1)?.bpm ?? null,
        totalWorkoutMinutes: training ? training.durationMinutes : health ? 0 : null,
        workoutEventCount: training?.eventCount ?? 0,
      };
    });
  }

  async trainingDayFactForDate(date: string): Promise<TrainingDayFact> {
    return this.trainingFacts.forDate(date);
  }

  async walkingSpeedHistory(from: string, to: string): Promise<{
    observations: Array<{ date: string; averageWalkingSpeedKmh: number | null }>;
    earliestRecordedDate: string | null;
  }> {
    const [rows, earliest] = await Promise.all([
      this.client.dailyHealthData.findMany({
        where: {
          profileId: this.profileId,
          date: { gte: from, lte: to },
          averageWalkingSpeedKmh: { not: null },
        },
        select: { date: true, averageWalkingSpeedKmh: true },
        orderBy: { date: "asc" },
      }),
      this.client.dailyHealthData.findFirst({
        where: {
          profileId: this.profileId,
          date: { lte: to },
          averageWalkingSpeedKmh: { not: null },
        },
        select: { date: true },
        orderBy: { date: "asc" },
      }),
    ]);
    return {
      observations: rows.map((row) => ({
        date: row.date,
        averageWalkingSpeedKmh: decimalToNumber(row.averageWalkingSpeedKmh),
      })),
      earliestRecordedDate: earliest?.date ?? null,
    };
  }

  async trainingDayFactsForRange(from: string, to: string): Promise<TrainingDayFact[]> {
    const dayCount = inclusiveCalendarDayCount(from, to);
    if (dayCount === null || dayCount > MAX_MATERIALIZED_TRAINING_DAY_RANGE_DAYS) {
      throw new RangeError(`training-day fact ranges must not exceed ${MAX_MATERIALIZED_TRAINING_DAY_RANGE_DAYS} calendar days`);
    }
    const facts = new Map((await this.trainingFacts.list({ from, to })).map((fact) => [fact.date, fact]));
    const result: TrainingDayFact[] = [];
    for (let date = from; date <= to; date = addCalendarDays(date, 1)) {
      result.push(facts.get(date) ?? emptyTrainingDayFact(date));
    }
    return result;
  }

  private async dtoForRecord(record: DailyMetricRecord): Promise<DailyMetricDto> {
    return toDto(record, undefined, null, await this.trainingFacts.forDate(record.date));
  }

  /** Declared steps of manual stepper sessions done with a calorie-counting device worn, per date. */
  async deviceWornStepperStepsByDate(dates: readonly string[]): Promise<Map<string, number>> {
    const totals = new Map<string, number>();
    if (dates.length === 0) return totals;
    const rows = await this.client.workout.findMany({
      where: {
        profileId: this.profileId,
        hiddenFromHistory: false,
        manualDeviceWorn: true,
        manualStepCount: { not: null },
        dailyHealthData: { date: { in: [...new Set(dates)] } },
      },
      select: { manualStepCount: true, dailyHealthData: { select: { date: true } } },
    });
    for (const row of rows) {
      totals.set(row.dailyHealthData.date, (totals.get(row.dailyHealthData.date) ?? 0) + (row.manualStepCount ?? 0));
    }
    return totals;
  }

  async latestUpdatedAt(): Promise<string | null> {
    const record = await this.client.dailyHealthData.findFirst({
      where: { profileId: this.profileId },
      orderBy: { updatedAt: "desc" },
      select: { updatedAt: true },
    });
    return record?.updatedAt.toISOString() ?? null;
  }

  async latestRestingHeartRate(): Promise<{ latestBpm: number | null; timestamp: string | null }> {
    const sample = await this.client.restingHeartRateSample.findFirst({
      where: { profileId: this.profileId },
      orderBy: { timestamp: "desc" },
      select: { bpm: true, timestamp: true },
    });
    return { latestBpm: sample?.bpm ?? null, timestamp: sample?.timestamp.toISOString() ?? null };
  }

  async heartRateByDate(date: string): Promise<DailyMetricDto["heartRate"]> {
    const readClient = this.client as unknown as {
      heartRateSample?: { findMany(args: unknown): Promise<Array<{ timestamp: Date; bpm: number }>> };
    };
    if (!readClient.heartRateSample) {
      return heartRateSummary([]);
    }
    const samples = await readClient.heartRateSample.findMany({
      where: { profileId: this.profileId, date },
      select: { timestamp: true, bpm: true },
      orderBy: { timestamp: "asc" },
    });
    return heartRateSummary(samples);
  }

  async latestHeartRateDateOnOrBefore(date: string): Promise<string | null> {
    const readClient = this.client as unknown as {
      heartRateSample?: { findFirst?(args: unknown): Promise<{ date: string } | null> };
    };
    const findFirst = readClient.heartRateSample?.findFirst;
    if (!findFirst) return null;
    const latest = await findFirst.call(readClient.heartRateSample, {
      where: { profileId: this.profileId, date: { lte: date } },
      orderBy: { date: "desc" },
      select: { date: true },
    });
    return latest?.date ?? null;
  }

  async create(input: CreateDailyMetricInput): Promise<DailyMetricDto> {
    try {
      const { workouts, ...metrics } = input;
      const record = await this.client.$transaction(async (tx) => {
        const lifecycle = new PhysiologyV7PersistenceRepository(tx);
        await lifecycle.lockProfile(this.profileId);
        await lifecycle.blockUnifiedPublication({ profileId: this.profileId, fromDate: metrics.date, source: "day", sourceKey: metrics.date });
        const created = await tx.dailyHealthData.create({
          data: {
            profileId: this.profileId,
            ...prepareDailyMeasurementsForWrite(metrics),
            ...(workouts !== undefined ? {
              workouts: { create: workoutCreateData(workouts, this.profileId).map(({ profileId, ...workout }) => {
                void profileId;
                return workout;
              }) },
              strengthTrainingMinutes: null,
              activeEnergyKcal: null,
            } : {}),
            rawPayload: { source: "manual" },
          },
          select: dailyMetricSelect,
        });
        await invalidateWorkoutEnergyInTransactionV1({
          tx, profileId: this.profileId,
          workoutIds: created.workouts.map((workout) => workout.id),
          affectedInstants: created.workouts.flatMap((workout) => [workout.startAt, workout.endAt]),
          affectedModelDates: [created.date],
          staleMatchingAliasesOnly: true,
        });
        if (created.weightKg !== null) {
          await invalidateStepperMassDependenciesInTransactionV1({
            tx, profileId: this.profileId, measurementDates: [created.date],
          });
        }
        return created;
      });
      const modelPublicationStatus = await this.replayAndReadPublicationStatus(record.date, {
        weightSourceChanged: record.weightKg !== null,
        affectedWorkoutIds: record.workouts.map(({ id }) => id),
      });
      return { ...(await this.dtoForRecord(record)), modelPublicationStatus };
    } catch (error) {
      if (isPrismaError(error, "P2002")) throw new DuplicateDayError();
      throw error;
    }
  }

  async update(date: string, input: UpdateDailyMetricInput): Promise<DailyMetricDto | null> {
    try {
      const { workouts, ...metrics } = input;
      const outcome = await this.client.$transaction(async (tx) => {
        const lifecycle = new PhysiologyV7PersistenceRepository(tx);
        await lifecycle.lockProfile(this.profileId);
        const before = await tx.dailyHealthData.findUniqueOrThrow({
          where: { profileId_date: { profileId: this.profileId, date } },
          select: { id: true, weightKg: true, bodyFatPercent: true, caloriesKcal: true, proteinG: true, fatG: true, carbsG: true, steps: true, activeEnergyKcal: true, averageWalkingSpeedKmh: true, walkingDistanceKm: true, strengthTrainingMinutes: true, workoutFeedObserved: true, workouts: { where: { hiddenFromHistory: false }, select: { id: true, externalId: true, type: true, startAt: true, endAt: true, durationMinutes: true, activeEnergyKcal: true, sourceIdentity: true, syncProtected: true, matchedDiarySession: { select: { id: true } } } } },
        });
        const metricData = prepareDailyMeasurementsForWrite(metrics);
        const changedMetricData = { ...metricData };
        for (const field of Object.keys(changedMetricData) as Array<keyof typeof changedMetricData>) {
          if (sameStoredMetricValue(before[field], changedMetricData[field])) delete changedMetricData[field];
        }
        let workoutSourceChanged = false;
        const affectedWorkoutIds = new Set<number>();
        const affectedWorkoutRows: Array<{ id: number; startAt: Date; endAt: Date }> = [];
        const workoutUpdates: Array<{ id: number; data: ReturnType<typeof workoutCreateData>[number] & { sourceIdentity: string } }> = [];
        const workoutCreates: Array<ReturnType<typeof workoutCreateData>[number]> = [];
        let removedManualIds: number[] = [];
        if (workouts !== undefined) {
          const isHistoryManaged = (workout: typeof before.workouts[number]) => (
            !workout.matchedDiarySession && (
              workout.sourceIdentity.startsWith(MANUAL_HISTORY_SOURCE_PREFIX)
            )
          );
          const existingManual = before.workouts.filter(isHistoryManaged);
          const protectedFingerprints = new Set(before.workouts
            .filter((workout) => !isHistoryManaged(workout))
            .map((workout) => workoutFingerprint({ type: workout.type, startAt: workout.startAt, endAt: workout.endAt })));
          const retainedManualIds = new Set<number>();
          const seenFingerprints = new Set<string>();
          for (const workout of workouts) {
            const fields = workoutCreateData([workout], this.profileId)[0]!;
            const fingerprint = workoutFingerprint({ type: fields.type, startAt: fields.startAt, endAt: fields.endAt });
            if (seenFingerprints.has(fingerprint)) continue;
            seenFingerprints.add(fingerprint);
            const submittedId = "id" in workout ? workout.id : undefined;
            if (submittedId !== undefined) {
              const existing = existingManual.find((candidate) => candidate.id === submittedId);
              if (!existing) throw new Error("workout edit id is not a manual workout for this day");
              if (protectedFingerprints.has(fingerprint)) throw new DuplicateWorkoutError();
              if (!sameEditableWorkoutInputs(existing, fields)) {
                workoutUpdates.push({ id: existing.id, data: { ...fields, sourceIdentity: existing.sourceIdentity } });
                affectedWorkoutIds.add(existing.id);
                affectedWorkoutRows.push({ id: existing.id, startAt: existing.startAt, endAt: existing.endAt });
                affectedWorkoutRows.push({ id: existing.id, startAt: fields.startAt, endAt: fields.endAt });
              }
              retainedManualIds.add(submittedId);
              continue;
            }
            const matchingManual = existingManual.find((candidate) => !retainedManualIds.has(candidate.id)
              && (candidate.sourceIdentity === fields.sourceIdentity
                || workoutFingerprint({ type: candidate.type, startAt: candidate.startAt, endAt: candidate.endAt }) === fingerprint));
            if (matchingManual) {
              if (protectedFingerprints.has(fingerprint)) throw new DuplicateWorkoutError();
              if (!sameEditableWorkoutInputs(matchingManual, fields)) {
                workoutUpdates.push({ id: matchingManual.id, data: { ...fields, sourceIdentity: matchingManual.sourceIdentity } });
                affectedWorkoutIds.add(matchingManual.id);
                affectedWorkoutRows.push({ id: matchingManual.id, startAt: matchingManual.startAt, endAt: matchingManual.endAt });
                affectedWorkoutRows.push({ id: matchingManual.id, startAt: fields.startAt, endAt: fields.endAt });
              }
              retainedManualIds.add(matchingManual.id);
              continue;
            }
            // Older clients submitted every displayed workout. Preserve the synced row
            // and do not clone it into a manual row when its exact identity is present.
            if (protectedFingerprints.has(fingerprint)) continue;
            workoutCreates.push(fields);
          }
          removedManualIds = existingManual.filter((workout) => !retainedManualIds.has(workout.id)).map(({ id }) => id);
          if (removedManualIds.length > 0) {
            const removed = existingManual.filter(({ id }) => removedManualIds.includes(id));
            for (const workout of removed) {
              affectedWorkoutIds.add(workout.id);
              affectedWorkoutRows.push({ id: workout.id, startAt: workout.startAt, endAt: workout.endAt });
            }
          }
          workoutSourceChanged = workoutUpdates.length > 0 || workoutCreates.length > 0 || removedManualIds.length > 0;
        }
        const hasMetricChanges = Object.keys(changedMetricData).length > 0;
        if (!hasMetricChanges && !workoutSourceChanged) {
          const hasPendingPublication = (await lifecycle.readUnifiedPublicationBlockToken({
            profileId: this.profileId, source: "day", sourceKey: date,
          })) !== null;
          return {
            record: await tx.dailyHealthData.findUniqueOrThrow({ where: { profileId_id: { profileId: this.profileId, id: before.id } }, select: dailyMetricSelect }),
            shouldReplay: hasPendingPublication,
            weightSourceChanged: hasPendingPublication,
            // The durable fence does not retain affected IDs, so retry with
            // the existing full candidate fallback when a prior replay failed.
            affectedWorkoutIds: hasPendingPublication ? undefined : [] as number[],
          };
        }

        await lifecycle.blockUnifiedPublication({ profileId: this.profileId, fromDate: date, source: "day", sourceKey: date });
        for (const update of workoutUpdates) {
          await tx.workout.update({ where: { profileId_id: { profileId: this.profileId, id: update.id } }, data: update.data });
        }
        for (const data of workoutCreates) {
          const created = await tx.workout.create({
            data: { ...data, profileId: this.profileId, dailyHealthDataId: before.id },
            select: { id: true },
          });
          affectedWorkoutIds.add(created.id);
          affectedWorkoutRows.push({ id: created.id, startAt: data.startAt, endAt: data.endAt });
        }
        if (removedManualIds.length > 0) {
          await tx.workout.deleteMany({ where: { profileId: this.profileId, id: { in: removedManualIds }, hiddenFromHistory: false } });
        }
        const updated = await tx.dailyHealthData.update({
          where: { profileId_id: { profileId: this.profileId, id: before.id } },
          data: {
            ...changedMetricData,
            ...(workoutSourceChanged ? { strengthTrainingMinutes: null, activeEnergyKcal: null } : {}),
          },
          select: dailyMetricSelect,
        });
        const weightSourceChanged = !sameStoredMetricValue(before.weightKg, updated.weightKg);
        if (workoutSourceChanged) {
          await invalidateWorkoutEnergyInTransactionV1({
            tx, profileId: this.profileId,
            workoutIds: [...affectedWorkoutIds],
            affectedInstants: affectedWorkoutRows.flatMap((workout) => [workout.startAt, workout.endAt]),
            affectedModelDates: [date],
            staleMatchingAliasesOnly: true,
          });
        }
        if (weightSourceChanged) {
          await invalidateStepperMassDependenciesInTransactionV1({
            tx, profileId: this.profileId, measurementDates: [date],
          });
          await enqueueWeightAccountingRefreshInTransaction(tx, this.profileId, date);
        }
        const record = workouts === undefined
          ? updated
          : await tx.dailyHealthData.findUniqueOrThrow({
            where: { profileId_id: { profileId: this.profileId, id: before.id } },
            select: dailyMetricSelect,
          });
        return { record, shouldReplay: true, weightSourceChanged, affectedWorkoutIds: [...affectedWorkoutIds] };
      });
      if (!outcome.shouldReplay) return this.dtoForRecord(outcome.record);
      const modelPublicationStatus = await this.replayAndReadPublicationStatus(date, {
        weightSourceChanged: outcome.weightSourceChanged,
        affectedWorkoutIds: outcome.affectedWorkoutIds,
      });
      return { ...(await this.dtoForRecord(outcome.record)), modelPublicationStatus };
    } catch (error) {
      if (isPrismaError(error, "P2025")) return null;
      throw error;
    }
  }

  async delete(date: string): Promise<{ deleted: boolean; modelPublicationStatus?: ActiveEnergyPublicationStatusV1 }> {
    // Explicit application delete: remove workouts first so Restrict FK cannot
    // leave orphan intent — accidental raw day deletes without this path fail.
    const outcome = await this.client.$transaction(async (transaction) => {
      const lifecycle = new PhysiologyV7PersistenceRepository(transaction);
      await lifecycle.lockProfile(this.profileId);
      const day = await transaction.dailyHealthData.findUnique({
        where: { profileId_date: { profileId: this.profileId, date } },
        select: { id: true, weightKg: true, workouts: { where: { hiddenFromHistory: false }, select: { id: true, startAt: true, endAt: true } } },
      });
      if (!day) {
        const token = await lifecycle.readUnifiedPublicationBlockToken({ profileId: this.profileId, source: "day", sourceKey: date });
        // A prior DELETE may have committed the raw removal and failed during
        // derived refresh. Retrying the same idempotent DELETE repairs that
        // durable block without recreating the source row.
        // The durable day fence does not retain whether the committed delete
        // removed a weight. Re-run weight-dependent shadows conservatively so
        // a failed first attempt cannot publish candidates using the old mass.
        return { deleted: token !== null, needsPublication: token !== null, weightSourceChanged: token !== null, affectedWorkoutIds: undefined };
      }
      const weightSampleCount = await transaction.healthMetricSample.count({
        where: { profileId: this.profileId, date, metric: "weight-kg", source: "apple-health-shortcut" },
      });
      await lifecycle.blockUnifiedPublication({ profileId: this.profileId, fromDate: date, source: "day", sourceKey: date });
      await invalidateWorkoutEnergyInTransactionV1({
        tx: transaction, profileId: this.profileId,
        workoutIds: day.workouts.map((workout) => workout.id),
        affectedInstants: day.workouts.flatMap((workout) => [workout.startAt, workout.endAt]),
        affectedModelDates: [date],
        staleMatchingAliasesOnly: true,
      });
      if (day.weightKg !== null) {
        await invalidateStepperMassDependenciesInTransactionV1({
          tx: transaction, profileId: this.profileId, measurementDates: [date],
        });
        await enqueueWeightAccountingRefreshInTransaction(transaction, this.profileId, date);
      }
      await transaction.workout.deleteMany({ where: { profileId: this.profileId, dailyHealthDataId: day.id } });
      // Keep immutable sync evidence and detach only its optional daily-row pointer.
      await transaction.healthSyncSnapshot.updateMany({
        where: { profileId: this.profileId, dailyHealthDataId: day.id },
        data: { dailyHealthDataId: null },
      });
      // Keep immutable Health observations while detaching their optional
      // daily projection pointer. The tenant-scoped composite FKs are RESTRICT.
      await transaction.healthMetricSample.updateMany({
        where: { profileId: this.profileId, dailyHealthDataId: day.id },
        data: { dailyHealthDataId: null },
      });
      await transaction.heartRateSample.updateMany({
        where: { profileId: this.profileId, dailyHealthDataId: day.id },
        data: { dailyHealthDataId: null },
      });
      await transaction.restingHeartRateSample.updateMany({
        where: { profileId: this.profileId, dailyHealthDataId: day.id },
        data: { dailyHealthDataId: null },
      });
      await transaction.dailyHealthData.delete({ where: { profileId_id: { profileId: this.profileId, id: day.id } } });
      return {
        deleted: true,
        needsPublication: true,
        weightSourceChanged: day.weightKg !== null || weightSampleCount > 0,
        affectedWorkoutIds: day.workouts.map(({ id }) => id),
      };
    });
    if (!outcome.needsPublication) return { deleted: false };
    return {
      deleted: true,
      modelPublicationStatus: await this.replayAndReadPublicationStatus(date, {
        weightSourceChanged: outcome.weightSourceChanged,
        ...(outcome.affectedWorkoutIds === undefined ? {} : { affectedWorkoutIds: outcome.affectedWorkoutIds }),
      }),
    };
  }
}
