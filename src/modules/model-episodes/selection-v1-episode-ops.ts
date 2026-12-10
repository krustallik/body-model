import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { calculateEpisodeHistory } from "./episode-calculation";
import type { HistoricalModelSources, PersistedEpisode } from "./model-episode.types";
import { ModelEpisodeRepository } from "./model-episode.repository";
import { buildSimulationDays, eligibleHistoricalDonors } from "./simulation-input-builder";
import { stagedReplayFingerprintV1 } from "./staged-replay-v1";
import {
  activateVisibilityGenerationV1,
  rollbackVisibilityGenerationV1,
} from "./activation-rollback-v1";
import { prismaVisibilityStoreV1 } from "./activation-rollback-store";
import { PhysiologyV7PersistenceRepository } from "./physiology-v7-persistence.repository";
import { invalidateWorkoutEnergyInTransactionV1 } from "@/modules/activity/active-energy-invalidation";
import { CURRENT_MODEL_VERSION } from "./model-version";

export const SELECTION_V1_MODEL_VERSION = "bodycast-physiology-v7+selection-v1" as const;

/** Stable fingerprint of durable sources used for selection-v1 reconstruction. */
export function fingerprintHistoricalSourcesV1(sources: HistoricalModelSources): string {
  return stagedReplayFingerprintV1({
    days: sources.days.map((day) => ({
      date: day.date,
      weightKg: day.weightKg,
      walkingDistanceKm: day.walkingDistanceKm,
      workoutFeedObserved: day.workoutFeedObserved,
    })),
    workouts: (sources.workouts ?? []).map((workout) => ({
      id: workout.id,
      startAt: workout.startAt.toISOString(),
      endAt: workout.endAt.toISOString(),
      activeEnergyKcal: workout.activeEnergyKcal,
      manualStepCount: workout.manualStepCount ?? null,
      manualActiveEnergyKcal: workout.manualActiveEnergyKcal ?? null,
      bodyCastEstimateKcal: workout.bodyCastEstimateKcal ?? null,
      bodyCastEstimateFresh: workout.bodyCastEstimateFresh === true,
    })),
    webOnly: (sources.webOnlyStrengthSessions ?? []).map((session) => ({
      sessionId: session.sessionId,
      status: session.status,
      revision: session.revision,
      bodyCastEstimateKcal: session.bodyCastEstimateKcal,
    })),
    reconciliation: (sources.reconciliationLinks ?? []).map((link) => ({
      groupId: link.groupId,
      status: link.status,
      evaluationRevision: link.evaluationRevision,
      manualWorkoutId: link.manualWorkoutId,
      garminWorkoutId: link.garminWorkoutId,
    })),
    intervals: (sources.activityIntervals ?? []).map((row) => ({
      id: row.id,
      metric: row.metric,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      value: row.value,
    })),
  });
}

export type SelectionReconstructionV1 = {
  modelVersion: typeof SELECTION_V1_MODEL_VERSION;
  sourceRevision: string;
  status: "complete" | "stale-source" | "empty-history";
  completed: Array<{ date: string; fingerprint: string; donorEligible: boolean }>;
  donorEligibleDates: string[];
};

/**
 * Reconstructs a date range under selection-v1 using real ModelEpisode loaders
 * and calculation. Does not flip the active production episode version.
 */
export async function reconstructSelectionHistoryV1(input: {
  repository: ModelEpisodeRepository;
  episode: PersistedEpisode;
  from: string;
  to: string;
  expectedSourceRevision?: string | null;
  unifiedStartOfDayMassKgByDate?: Readonly<Record<string, number | null>>;
}): Promise<SelectionReconstructionV1> {
  const sources = await input.repository.loadSources(input.from, input.to, input.episode.timezone);
  const sourceRevision = fingerprintHistoricalSourcesV1(sources);
  if (input.expectedSourceRevision != null && input.expectedSourceRevision !== sourceRevision) {
    return {
      modelVersion: SELECTION_V1_MODEL_VERSION,
      sourceRevision,
      status: "stale-source",
      completed: [],
      donorEligibleDates: [],
    };
  }
  const days = buildSimulationDays({
    from: input.from,
    to: input.to,
    sources,
    modelVersion: SELECTION_V1_MODEL_VERSION,
    timeZone: input.episode.timezone,
    unifiedStartOfDayMassKgByDate: input.unifiedStartOfDayMassKgByDate,
    baselineNutritionFallback: input.episode.baselineNutritionFallback,
  });
  const episode: PersistedEpisode = {
    ...input.episode,
    modelVersion: SELECTION_V1_MODEL_VERSION,
    active: false,
  };
  const history = calculateEpisodeHistory({ episode, days });
  const donorEligible = new Set(
    eligibleHistoricalDonors(SELECTION_V1_MODEL_VERSION, days).map((day) => day.input.date),
  );
  return {
    modelVersion: SELECTION_V1_MODEL_VERSION,
    sourceRevision,
    status: "complete",
    completed: history.dailyStates.map((state) => ({
      date: state.date,
      fingerprint: stagedReplayFingerprintV1({
        date: state.date,
        sourceQuality: state.sourceQuality.selectionV1 ?? null,
        energy: state.sourceQuality.workoutEnergyResolution?.energyCoverage ?? null,
      }),
      donorEligible: donorEligible.has(state.date),
    })),
    donorEligibleDates: [...donorEligible].sort(),
  };
}

/**
 * Reconstructs selection-v1 history and persists DailyModelState rows for the
 * episode. Does not activate production readers unless confirmActivation is true.
 * Ordinary sync must never call this with confirmActivation.
 */
export async function persistSelectionEpisodeHistoryV1(input: {
  client: PrismaClient;
  repository: ModelEpisodeRepository;
  episode: PersistedEpisode;
  from: string;
  to: string;
  generationId: string;
  expectedSourceRevision?: string | null;
  unifiedStartOfDayMassKgByDate?: Readonly<Record<string, number | null>>;
  /**
   * When true, journals prior modelVersion and flips the episode to selection-v1.
   * Production activation remains unauthorized unless an operator sets this
   * explicitly against an isolated / approved environment.
   */
  confirmActivation?: boolean;
}): Promise<SelectionReconstructionV1 & {
  persisted: boolean;
  activated: boolean;
  previousModelVersion: string | null;
}> {
  const sources = await input.repository.loadSources(input.from, input.to, input.episode.timezone);
  const sourceRevision = fingerprintHistoricalSourcesV1(sources);
  if (input.expectedSourceRevision != null && input.expectedSourceRevision !== sourceRevision) {
    return {
      modelVersion: SELECTION_V1_MODEL_VERSION,
      sourceRevision,
      status: "stale-source",
      completed: [],
      donorEligibleDates: [],
      persisted: false,
      activated: false,
      previousModelVersion: null,
    };
  }
  const days = buildSimulationDays({
    from: input.from,
    to: input.to,
    sources,
    modelVersion: SELECTION_V1_MODEL_VERSION,
    timeZone: input.episode.timezone,
    unifiedStartOfDayMassKgByDate: input.unifiedStartOfDayMassKgByDate,
    baselineNutritionFallback: input.episode.baselineNutritionFallback,
  });
  const calcEpisode: PersistedEpisode = {
    ...input.episode,
    modelVersion: SELECTION_V1_MODEL_VERSION,
    active: input.episode.active,
  };
  const history = calculateEpisodeHistory({ episode: calcEpisode, days });
  // Zero-row staged history must not replace persisted rows: this caller bypasses
  // shouldSwitchModelEpisode, so an empty replacement would clear the horizon
  // while the episode still reports productionCurrent.
  if (history.dailyStates.length === 0) {
    return {
      modelVersion: SELECTION_V1_MODEL_VERSION,
      sourceRevision,
      status: "empty-history",
      completed: [],
      donorEligibleDates: [],
      persisted: false,
      activated: false,
      previousModelVersion: null,
    };
  }
  const donorEligible = new Set(
    eligibleHistoricalDonors(SELECTION_V1_MODEL_VERSION, days).map((day) => day.input.date),
  );
  const completed = history.dailyStates.map((state) => ({
    date: state.date,
    fingerprint: stagedReplayFingerprintV1({
      date: state.date,
      sourceQuality: state.sourceQuality.selectionV1 ?? null,
      energy: state.sourceQuality.workoutEnergyResolution?.energyCoverage ?? null,
    }),
    donorEligible: donorEligible.has(state.date),
  }));

  const activate = input.confirmActivation === true;
  const previousModelVersion = input.episode.modelVersion;
  if (activate) {
    await input.client.activationRollbackEntry.createMany({
      data: [
        {
          profileId: input.episode.profileId,
          generationId: input.generationId,
          recordKind: "model-episode",
          recordId: input.episode.id,
          field: "modelVersion",
          previousValue: previousModelVersion,
          newValue: SELECTION_V1_MODEL_VERSION,
          sourceRevision,
        },
        {
          profileId: input.episode.profileId,
          generationId: input.generationId,
          recordKind: "model-episode",
          recordId: input.episode.id,
          field: "donorFingerprints",
          previousValue: [],
          newValue: completed,
          sourceRevision,
        },
      ],
    });
  }

  await input.repository.persistCalculation(
    input.episode.id,
    history,
    activate ? SELECTION_V1_MODEL_VERSION : undefined,
  );

  return {
    modelVersion: SELECTION_V1_MODEL_VERSION,
    sourceRevision,
    status: "complete",
    completed,
    donorEligibleDates: [...donorEligible].sort(),
    persisted: true,
    activated: activate,
    previousModelVersion: activate ? previousModelVersion : null,
  };
}

/**
 * Rolls back a selection-v1 episode activation using the exact journal.
 * Rebuilds daily states under the restored model version.
 */
export async function rollbackSelectionEpisodeActivationV1(input: {
  client: PrismaClient;
  repository: ModelEpisodeRepository;
  episode: PersistedEpisode;
  from: string;
  to: string;
  generationId: string;
  unifiedStartOfDayMassKgByDate?: Readonly<Record<string, number | null>>;
}): Promise<{ restoredModelVersion: string; conflicts: boolean }> {
  const journal = await input.client.activationRollbackEntry.findMany({
    where: {
      generationId: input.generationId,
      recordKind: "model-episode",
      recordId: input.episode.id,
      field: "modelVersion",
    },
    orderBy: { id: "asc" },
  });
  const versionEntry = journal[0];
  if (versionEntry === undefined) {
    return { restoredModelVersion: input.episode.modelVersion, conflicts: true };
  }
  const restoredModelVersion = typeof versionEntry.previousValue === "string"
    ? versionEntry.previousValue
    : CURRENT_MODEL_VERSION;
  if (input.episode.modelVersion !== SELECTION_V1_MODEL_VERSION
    && input.episode.modelVersion !== restoredModelVersion) {
    return { restoredModelVersion: input.episode.modelVersion, conflicts: true };
  }

  const sources = await input.repository.loadSources(input.from, input.to, input.episode.timezone);
  const days = buildSimulationDays({
    from: input.from,
    to: input.to,
    sources,
    modelVersion: restoredModelVersion,
    timeZone: input.episode.timezone,
    unifiedStartOfDayMassKgByDate: input.unifiedStartOfDayMassKgByDate,
    baselineNutritionFallback: input.episode.baselineNutritionFallback,
  });
  const history = calculateEpisodeHistory({
    episode: { ...input.episode, modelVersion: restoredModelVersion },
    days,
  });
  // Same guard as the staged persist: an empty rollback replay must not erase
  // persisted rows or zero the horizon while the episode stays production-current.
  if (history.dailyStates.length === 0) {
    return { restoredModelVersion: input.episode.modelVersion, conflicts: true };
  }
  await input.repository.persistCalculation(input.episode.id, history, restoredModelVersion);
  return { restoredModelVersion, conflicts: false };
}

/** Activates confirmed reconciliation visibility with an exact rollback journal.
 * Hides the manual audit duplicate; Garmin remains the canonical visible workout.
 * Does not run on ordinary confirm — only when activation is explicitly authorized.
 */
export async function activateConfirmedReconciliationVisibilityV1(input: {
  client: PrismaClient | Prisma.TransactionClient;
  profileId: number;
  generationId: string;
  manualWorkoutId: number;
  garminWorkoutId: number;
}): Promise<{ applied: number }> {
  const activate = async (tx: Prisma.TransactionClient) => {
    await new PhysiologyV7PersistenceRepository(tx).lockProfile(input.profileId);
    const affected = await tx.workout.findMany({
      where: { profileId: input.profileId, id: { in: [input.manualWorkoutId, input.garminWorkoutId] } },
      select: { id: true, startAt: true, endAt: true },
    });
    const result = await activateVisibilityGenerationV1({
      store: prismaVisibilityStoreV1(tx, input.profileId),
      generationId: input.generationId,
      changes: [{
        // Manual is superseded by canonical Garmin, not the reverse.
        recordId: input.manualWorkoutId,
        supersedingWorkoutId: input.garminWorkoutId,
      }],
    });
    if (result.applied > 0 && affected.length > 0) {
      await invalidateWorkoutEnergyInTransactionV1({
        tx,
        profileId: input.profileId,
        workoutIds: affected.map((row) => row.id),
        affectedInstants: affected.flatMap((row) => [row.startAt, row.endAt]),
      });
    }
    return result;
  };
  if ("$transaction" in input.client) return input.client.$transaction(activate);
  return activate(input.client);
}

export async function rollbackActivationGenerationV1(input: {
  client: PrismaClient;
  profileId: number;
  generationId: string;
}): Promise<{ restored: number; conflicts: number[] }> {
  return input.client.$transaction(async (tx) => {
    const lifecycle = new PhysiologyV7PersistenceRepository(tx);
    await lifecycle.lockProfile(input.profileId);
    const journal = await tx.activationRollbackEntry.findMany({
      where: { profileId: input.profileId, generationId: input.generationId, recordKind: "workout" },
      select: { recordId: true },
    });
    const workoutIds = [...new Set(journal.map((row) => row.recordId))];
    const before = workoutIds.length === 0 ? [] : await tx.workout.findMany({
      where: { profileId: input.profileId, id: { in: workoutIds } },
      select: { id: true, startAt: true, endAt: true },
    });
    const result = await rollbackVisibilityGenerationV1({
      store: prismaVisibilityStoreV1(tx, input.profileId),
      generationId: input.generationId,
    });
    if (result.restored > 0 && before.length > 0) {
      await invalidateWorkoutEnergyInTransactionV1({
        tx,
        profileId: input.profileId,
        workoutIds: before.map((row) => row.id),
        affectedInstants: before.flatMap((row) => [row.startAt, row.endAt]),
      });
    }
    return result;
  });
}

export function visibilityRevisionV1(input: {
  hiddenFromHistory: boolean;
  syncProtected: boolean;
  supersededByWorkoutId: number | null;
}): string {
  return createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex")
    .slice(0, 32);
}
