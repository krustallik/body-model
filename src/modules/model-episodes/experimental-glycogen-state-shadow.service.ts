import { requireProfileId } from "@/modules/profile/profile-scope";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { episodeTimeContextForInstantV1, type EpisodeTimeContextRowV1 } from "./episode-time-context-v1";
import { strengthOccurrenceInstant } from "@/model/strength-occurrence";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import {
  assertUnifiedSourceFenceV1,
  PhysiologyV7ConcurrentSourceChangeError,
  PhysiologyV7PersistenceRepository,
  readUnifiedSourceFenceV1,
} from "./physiology-v7-persistence.repository";
import {
  EXPERIMENTAL_GLYCOGEN_STATE_V1_REVISION,
  initialExperimentalGlycogenStateV1,
  transitionExperimentalGlycogenStateV1,
  type ExperimentalGlycogenStateV1,
} from "@/model/physiology-v7/experimental-glycogen-state-v1";
import {
  transitionExperimentalDataGapContextV1,
  type ExperimentalDataGapContextV1,
  type ExperimentalSourceCoverageV1,
} from "@/model/physiology-v7/experimental-data-gap-context-v1";

type GlycogenShadowResult = {
  availability?: string;
  estimatedGlycogenDeltaKg?: number | null;
  lowerBoundKg?: number | null;
  upperBoundKg?: number | null;
};

function readDepletion(result: unknown): {
  point: number;
  lower: number;
  upper: number;
} | null {
  if (!result || typeof result !== "object") return null;
  const row = result as GlycogenShadowResult;
  if (row.availability !== "available") return null;
  const point = row.estimatedGlycogenDeltaKg;
  if (point === null || point === undefined || !Number.isFinite(point) || point > 0) {
    return null;
  }
  const lower = row.lowerBoundKg === null || row.lowerBoundKg === undefined
    || !Number.isFinite(row.lowerBoundKg)
    ? point
    : row.lowerBoundKg;
  const upper = row.upperBoundKg === null || row.upperBoundKg === undefined
    || !Number.isFinite(row.upperBoundKg)
    ? point
    : row.upperBoundKg;
  return { point, lower, upper };
}

function sumDepletions(
  parts: Array<{ point: number; lower: number; upper: number } | null>,
): { point: number; lower: number; upper: number } | null {
  const available = parts.filter((part): part is NonNullable<typeof part> => part !== null);
  if (available.length === 0) return null;
  return {
    point: available.reduce((sum, part) => sum + part.point, 0),
    lower: available.reduce((sum, part) => sum + Math.min(part.lower, part.upper, part.point), 0),
    upper: available.reduce((sum, part) => sum + Math.max(part.lower, part.upper, part.point), 0),
  };
}

function stateFromStoredResult(result: unknown): ExperimentalGlycogenStateV1 | null {
  if (!result || typeof result !== "object") return null;
  const state = (result as { state?: ExperimentalGlycogenStateV1 }).state;
  if (!state || state.availability !== "available" || state.relativeDeviationKg === null) {
    return null;
  }
  return state;
}

function gapContextFromStoredResult(result: unknown): ExperimentalDataGapContextV1 | null {
  if (!result || typeof result !== "object") return null;
  const context = (result as { gapContext?: ExperimentalDataGapContextV1 }).gapContext;
  return context?.fingerprint ? context : null;
}

type DbClient = PrismaClient | Prisma.TransactionClient;

const MAX_GLYCOGEN_SOURCE_CONFLICT_ATTEMPTS = 3;

async function loadDayInputs(client: DbClient, profileId: number, date: string, episodes: readonly EpisodeTimeContextRowV1[]): Promise<{
  exerciseDepletionKg: number | null;
  exerciseDepletionLowerKg: number | null;
  exerciseDepletionUpperKg: number | null;
  workoutFeedObserved: boolean | null;
  carbsG: number | null;
  proteinG: number | null;
  activeEnergyKcal: number | null;
  sourceLineage: {
    dailyHealthData: { id: number; updatedAt: string } | null;
    strengthDemandShadows: Array<{
      sessionId: number;
      modelRevision: string;
      sourceFingerprint: string;
    }>;
    stepperDemandShadows: Array<{
      workoutId: number;
      modelRevision: string;
      sourceFingerprint: string;
    }>;
  };
}> {
  const [health, strengthShadows, stepperShadows] = await Promise.all([
    client.dailyHealthData.findUnique({
      where: { profileId_date: { profileId, date } },
      select: {
        id: true,
        updatedAt: true,
        carbsG: true,
        proteinG: true,
        activeEnergyKcal: true,
        workoutFeedObserved: true,
      },
    }),
    client.experimentalStrengthGlycogenDemandShadow.findMany({
      where: {
        profileId,
        session: {
          status: "COMPLETED",
          OR: [
            { matchedWorkout: { dailyHealthData: { date } } },
            {
              matchedWorkoutId: null,
              OR: [
                { effectiveAccountingAt: { gte: new Date(`${addCalendarDays(date, -2)}T00:00:00.000Z`), lt: new Date(`${addCalendarDays(date, 3)}T00:00:00.000Z`) } },
                { effectiveAccountingAt: null, webStartedAt: { gte: new Date(`${addCalendarDays(date, -2)}T00:00:00.000Z`), lt: new Date(`${addCalendarDays(date, 3)}T00:00:00.000Z`) } },
                { trainingLocalDate: date },
                { effectiveAccountingAt: null, webStartedAt: null, trainingLocalDate: null, createdAt: { gte: new Date(`${addCalendarDays(date, -2)}T00:00:00.000Z`), lt: new Date(`${addCalendarDays(date, 3)}T00:00:00.000Z`) } },
              ],
            },
          ],
        },
      },
      orderBy: { sessionId: "asc" },
      select: {
        sessionId: true, modelRevision: true, sourceFingerprint: true, result: true,
        session: {
          select: {
            effectiveAccountingAt: true, accountingTimeZone: true, webStartedAt: true, trainingLocalDate: true, createdAt: true,
            matchedWorkout: { select: { startAt: true } },
          },
        },
      },
    }),
    client.experimentalStepperGlycogenDemandShadow.findMany({
      where: {
        profileId,
        workout: { hiddenFromHistory: false, dailyHealthData: { date } },
      },
      orderBy: { workoutId: "asc" },
      select: { workoutId: true, modelRevision: true, sourceFingerprint: true, result: true },
    }),
  ]);

  const dayStrengthShadows = strengthShadows.filter((row) => {
    const instant = strengthOccurrenceInstant(row.session);
    return episodeTimeContextForInstantV1(episodes, instant, row.session.accountingTimeZone ?? DEFAULT_TIME_ZONE).date === date;
  });

  const depletion = sumDepletions([
    ...dayStrengthShadows.map((row) => readDepletion(row.result)),
    ...stepperShadows.map((row) => readDepletion(row.result)),
  ]);

  return {
    exerciseDepletionKg: depletion?.point ?? null,
    exerciseDepletionLowerKg: depletion?.lower ?? null,
    exerciseDepletionUpperKg: depletion?.upper ?? null,
    workoutFeedObserved: health?.workoutFeedObserved ?? null,
    carbsG: health?.carbsG ?? null,
    proteinG: health?.proteinG ?? null,
    activeEnergyKcal: health?.activeEnergyKcal ?? null,
    sourceLineage: {
      dailyHealthData: health === null ? null : {
        id: health.id,
        updatedAt: health.updatedAt.toISOString(),
      },
      strengthDemandShadows: dayStrengthShadows.map((row) => ({
        sessionId: row.sessionId,
        modelRevision: row.modelRevision,
        sourceFingerprint: row.sourceFingerprint,
      })),
      stepperDemandShadows: stepperShadows.map((row) => ({
        workoutId: row.workoutId,
        modelRevision: row.modelRevision,
        sourceFingerprint: row.sourceFingerprint,
      })),
    },
  };
}

function glycogenCoverage(day: Awaited<ReturnType<typeof loadDayInputs>>): Record<string, ExperimentalSourceCoverageV1> {
  return {
    // Glycogen needs carbohydrate evidence; protein is retained separately as
    // context for the existing transition and never fabricated here.
    nutrition: day.carbsG === null ? "missing" : "observed",
    training: day.workoutFeedObserved === true ? "observed"
      : day.workoutFeedObserved === false ? "observed" : "unresolved",
    activity: day.activeEnergyKcal === null ? "missing" : "device-estimated",
  };
}

/**
 * Deterministic historical rebuild of experimental glycogen state.
 * Delayed sync / replay with the same day inputs reproduces the same trajectory.
 */
export async function rebuildExperimentalGlycogenStateShadows(input: {
  profileId: number;
  fromDate: string;
  toDate: string;
  /** Deterministic interleaving seam for isolated PostgreSQL concurrency tests. */
  onCandidateComputed?: (event: { date: string; attempt: number }) => Promise<void>;
  /** Deterministic interleaving seam after loading the durable predecessor. */
  onPriorLoaded?: (event: { fromDate: string; attempt: number }) => Promise<void>;
  /** Deterministic interleaving seam for isolated PostgreSQL concurrency tests. */
  onCandidateCommitted?: (event: { date: string; attempt: number }) => Promise<void>;
}): Promise<void> {
  const profileId = requireProfileId(input.profileId);
  if (input.toDate < input.fromDate) {
    throw new RangeError("toDate must be ≥ fromDate");
  }

  for (let attempt = 1; attempt <= MAX_GLYCOGEN_SOURCE_CONFLICT_ATTEMPTS; attempt += 1) {
    try {
      await rebuildExperimentalGlycogenStateShadowsAttempt({
        profileId,
        fromDate: input.fromDate,
        toDate: input.toDate,
        attempt,
        onCandidateComputed: input.onCandidateComputed,
        onPriorLoaded: input.onPriorLoaded,
        onCandidateCommitted: input.onCandidateCommitted,
      });
      return;
    } catch (error) {
      if (!(error instanceof PhysiologyV7ConcurrentSourceChangeError)
          || attempt === MAX_GLYCOGEN_SOURCE_CONFLICT_ATTEMPTS) {
        throw error;
      }
      // Restart the entire stateful suffix from its durable predecessor. Rows
      // already committed by the failed attempt are idempotent and revalidated
      // against freshly loaded sources; no stale predecessor is reused.
    }
  }
}

async function rebuildExperimentalGlycogenStateShadowsAttempt(input: {
  profileId: number;
  fromDate: string;
  toDate: string;
  attempt: number;
  onCandidateComputed?: (event: { date: string; attempt: number }) => Promise<void>;
  onPriorLoaded?: (event: { fromDate: string; attempt: number }) => Promise<void>;
  onCandidateCommitted?: (event: { date: string; attempt: number }) => Promise<void>;
}): Promise<void> {
  const { profileId } = input;

  // A corrected transition contract must never continue from a predecessor
  // written by an older contract. Rebuild its whole durable-input history once
  // rather than treating an obsolete shadow row as current lineage.
  const staleRow = await prisma.experimentalGlycogenStateShadow.findFirst({
    where: { profileId, modelRevision: { not: EXPERIMENTAL_GLYCOGEN_STATE_V1_REVISION } },
    orderBy: { date: "asc" },
    select: { date: true },
  });
  // Rebuild from the earliest obsolete shadow row. Looking up the oldest
  // DailyHealthData globally can pull an unrelated, much older account
  // history into a targeted suffix replay and turn a three-day repair into a
  // multi-year day-by-day rebuild.
  const fromDate = staleRow?.date && staleRow.date < input.fromDate
    ? staleRow.date
    : input.fromDate;

  // Capture before loading the durable predecessor so a source refresh between
  // those reads cannot pair an old predecessor with a newer lifecycle fence.
  let expectedFence = await readUnifiedSourceFenceV1(prisma, profileId);
  const episodes = await prisma.modelEpisode.findMany({
    where: { profileId },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: { startDate: true, timezone: true, active: true },
  });
  const priorRow = await prisma.experimentalGlycogenStateShadow.findFirst({
    where: { profileId, date: { lt: fromDate } },
    orderBy: { date: "desc" },
    select: { result: true },
  });
  let prior = stateFromStoredResult(priorRow?.result) ?? initialExperimentalGlycogenStateV1();
  let priorGapContext = gapContextFromStoredResult(priorRow?.result);
  await input.onPriorLoaded?.({ fromDate, attempt: input.attempt });
  // Keep the fence continuous across the entire stateful suffix. Re-reading a
  // fresh token for each day could accept a source update between two committed
  // days while still carrying the old predecessor in memory.
  for (let date = fromDate; date <= input.toDate; date = addCalendarDays(date, 1)) {
    const fence = expectedFence;
    const day = await loadDayInputs(prisma, profileId, date, episodes);
    const gapContext = transitionExperimentalDataGapContextV1({
      date,
      sources: glycogenCoverage(day),
      prior: priorGapContext,
    });
    const transition = transitionExperimentalGlycogenStateV1({
      prior,
      exerciseDepletionKg: day.exerciseDepletionKg,
      exerciseDepletionLowerKg: day.exerciseDepletionLowerKg,
      exerciseDepletionUpperKg: day.exerciseDepletionUpperKg,
      workoutFeedObserved: day.workoutFeedObserved,
      carbsG: day.carbsG,
      proteinG: day.proteinG,
      activeEnergyKcal: day.activeEnergyKcal,
    });
    // `transition.fingerprint` is an output fingerprint. Persisted
    // currentness additionally needs the durable/source-child lineage: an
    // unchanged numerical result from a revised child model is still a new
    // derivation and must not collide with the prior row.
    const result = { ...transition, gapContext, sourceLineage: day.sourceLineage };
    const features = { ...transition.features, gapContext };
    const sourceFingerprint = stableSha256(result);
    await input.onCandidateComputed?.({ date, attempt: input.attempt });
    expectedFence = await prisma.$transaction(async (tx) => {
      const lifecycle = new PhysiologyV7PersistenceRepository(tx);
      await lifecycle.lockProfile(profileId);
      await assertUnifiedSourceFenceV1(tx, profileId, fence);
      const currentDay = await loadDayInputs(tx, profileId, date, episodes);
      if (stableSha256(currentDay.sourceLineage) !== stableSha256(day.sourceLineage)) {
        throw new PhysiologyV7ConcurrentSourceChangeError();
      }
      const existing = await tx.experimentalGlycogenStateShadow.findUnique({
        where: { profileId_date: { profileId, date } },
        select: { sourceFingerprint: true, modelRevision: true },
      });
      if (existing === null || existing.sourceFingerprint !== sourceFingerprint
          || existing.modelRevision !== EXPERIMENTAL_GLYCOGEN_STATE_V1_REVISION) {
        await tx.experimentalGlycogenStateShadow.upsert({
          where: { profileId_date: { profileId, date } },
          create: { profileId, date, sourceFingerprint, modelRevision: EXPERIMENTAL_GLYCOGEN_STATE_V1_REVISION, features, result },
          update: { sourceFingerprint, modelRevision: EXPERIMENTAL_GLYCOGEN_STATE_V1_REVISION, features, result },
        });
        await lifecycle.invalidateUnifiedPublication(profileId);
      }
      // Carry forward this transaction's committed fence, including our own
      // invalidation, and require it unchanged before the next day can use the
      // in-memory predecessor.
      return readUnifiedSourceFenceV1(tx, profileId);
    });
    prior = transition.state;
    priorGapContext = gapContext;
    await input.onCandidateCommitted?.({ date, attempt: input.attempt });
  }
}

/**
 * Isolated experimental/shadow daily glycogen state step.
 * Never an input to TDEE, production physiology, forecast, or GREEN contracts.
 */
export async function recordExperimentalGlycogenStateShadow(input: {
  date: string;
  profileId: number;
  onCandidateCommitted?: (date: string) => Promise<void>;
}): Promise<void> {
  const profileId = requireProfileId(input.profileId);
  const last = await prisma.dailyHealthData.findFirst({
    where: { profileId, date: { gte: input.date } },
    orderBy: { date: "desc" },
    select: { date: true },
  });
  if (last === null) return;
  await rebuildExperimentalGlycogenStateShadows({
    profileId,
    fromDate: input.date,
    toDate: last.date,
    onCandidateCommitted: async ({ date }) => input.onCandidateCommitted?.(date),
  });
}
