import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@prisma/client";
import { calculateStrengthActivity } from "@/model/activity/strength";
import { canonicalizeWorkoutType } from "@/model/activity/workout-energy";
import { persistActiveEnergyCanonicalResolutionV1, type ActiveEnergyCandidateV1 } from "@/model/activity/active-energy-canonical.repository";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import { stepperMassCandidateDependsOnReplayV1 } from "@/model/activity/stepper-historical-mass-v1";
import { isProductionGenerationCurrentV1 } from "@/modules/model-episodes/publication-generation-v1";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import type { ActiveEnergyConvergenceOwnerToken } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { TrainingRepository } from "@/modules/training/training.repository";
import { requireProfileId } from "@/modules/profile/profile-scope";
import {
  historicalBodyweightSourceChangeMayAffectSessionV1,
  recordExperimentalStrengthEnergyShadow,
  recordExperimentalStrengthEnergyShadowBySessionId,
} from "@/modules/training/experimental-strength-energy-shadow.service";
import { recordExperimentalStepperActiveEnergyShadow } from "@/modules/profile/experimental-stepper-active-energy-shadow.service";

export type ActiveEnergyModelChangedDayV1 = {
  episodeId: number;
  date: string;
  strengthRmrChanged: boolean;
  modelMassChanged: boolean;
};

export type ActiveEnergyResolutionSnapshotV1 = {
  id: number;
  modelDate: string;
  isStale: boolean;
  currentResolutionFingerprint: string | null;
  resolutionRevision: number;
};

/** Exact source rows already captured by a durable caller; omitted means full recovery materialization. */
export type ActiveEnergyCandidateScopeV1 = {
  strengthSessionIds: readonly number[];
  workoutIds: readonly number[];
};

async function readResolutionSnapshot(profileId: number): Promise<ActiveEnergyResolutionSnapshotV1[]> {
  return prisma.activeEnergyCanonicalEvent.findMany({
    where: { profileId, eventKind: { in: ["strength", "stepper"] }, supersededByEventId: null },
    select: { id: true, modelDate: true, isStale: true, currentResolutionFingerprint: true, resolutionRevision: true },
    orderBy: { id: "asc" },
  });
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

// Persist model-derived fallback evidence at a precision well below one
// thousandth of a kcal so floating-point replay noise cannot keep its own
// downstream model input perpetually stale.
function canonicalFallbackNumber(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? Number(value.toFixed(6)) : null;
}

export function changedResolutionDatesV1(
  before: readonly ActiveEnergyResolutionSnapshotV1[],
  after: readonly ActiveEnergyResolutionSnapshotV1[],
): string[] {
  const oldById = new Map(before.map((row) => [row.id, row]));
  const newById = new Map(after.map((row) => [row.id, row]));
  const dates: string[] = [];
  for (const id of new Set([...oldById.keys(), ...newById.keys()])) {
    const oldRow = oldById.get(id);
    const newRow = newById.get(id);
    if (!oldRow || !newRow || oldRow.modelDate !== newRow.modelDate
        || oldRow.isStale !== newRow.isStale
        || oldRow.currentResolutionFingerprint !== newRow.currentResolutionFingerprint
        || oldRow.resolutionRevision !== newRow.resolutionRevision) {
      // A moved event invalidates both sides of the relocation: the old date
      // loses its event and the new date gains it.
      if (oldRow?.modelDate) dates.push(oldRow.modelDate);
      if (newRow?.modelDate) dates.push(newRow.modelDate);
    }
  }
  return [...new Set(dates)].sort();
}

export async function invalidateActiveEnergyResolutionDatesV1(
  profileId: number,
  dates: readonly string[],
  activeEnergyConvergenceOwner?: ActiveEnergyConvergenceOwnerToken,
): Promise<void> {
  const earliest = [...dates].sort()[0];
  if (!earliest) return;
  await prisma.$transaction(async (tx) => {
    const lifecycle = new PhysiologyV7PersistenceRepository(tx);
    await lifecycle.lockProfile(profileId);
    if (activeEnergyConvergenceOwner) await lifecycle.assertActiveEnergyConvergenceOwner(profileId, activeEnergyConvergenceOwner);
    await lifecycle.invalidate(profileId, earliest);
  });
}

export async function materializeActiveEnergyCandidatesV1(
  profileId: number,
  options: {
    candidateScope?: ActiveEnergyCandidateScopeV1;
    activeEnergyConvergenceOwner?: ActiveEnergyConvergenceOwnerToken;
    onLifecycleFenceChanged?: (fence: { invalidationGeneration: number; updatedAt: string }) => void | Promise<void>;
    onCandidateProcessed?: () => void | Promise<void>;
  } = {},
): Promise<{
  stepperWorkoutIds: number[];
  strengthSessionIds: number[];
  strengthWorkoutIds: number[];
  convergenceCandidateCount: number;
  changedDates: string[];
}> {
  profileId = requireProfileId(profileId);
  const before = await readResolutionSnapshot(profileId);
  const candidateScope = options.candidateScope;
  const [sessions, workouts] = await Promise.all([
    prisma.strengthDiarySession.findMany({
      where: {
        profileId,
        status: "COMPLETED",
        // Manual retrospective entries are calendar-dated and carry no
        // Active Energy mass reference, so they are not Active Energy inputs.
        entryMode: { not: "MANUAL_RETROSPECTIVE" },
        ...(candidateScope === undefined ? {} : { id: { in: [...new Set(candidateScope.strengthSessionIds)] } }),
      },
      select: { id: true },
      orderBy: { id: "asc" },
    }),
    prisma.workout.findMany({
      where: {
        profileId,
        hiddenFromHistory: false,
        ...(candidateScope === undefined ? {} : { id: { in: [...new Set(candidateScope.workoutIds)] } }),
      },
      select: { id: true, type: true, matchedDiarySession: { select: { id: true } } },
      orderBy: { id: "asc" },
    }),
  ]);
  for (const session of sessions) {
    await recordExperimentalStrengthEnergyShadowBySessionId({
      sessionId: session.id,
      profileId,
      ...(options.activeEnergyConvergenceOwner === undefined ? {} : { activeEnergyConvergenceOwner: options.activeEnergyConvergenceOwner }),
      ...(options.onLifecycleFenceChanged === undefined ? {} : { onLifecycleFenceChanged: options.onLifecycleFenceChanged }),
    });
    await options.onCandidateProcessed?.();
  }
  const strengthWorkoutIds = workouts
    .filter((workout) => workout.matchedDiarySession === null
      && canonicalizeWorkoutType(workout.type).classification === "traditional-strength-training")
    .map((workout) => workout.id);
  for (const workoutId of strengthWorkoutIds) {
    await recordUnmatchedStrengthWorkoutV1({ workoutId, profileId, activeEnergyConvergenceOwner: options.activeEnergyConvergenceOwner });
    await options.onCandidateProcessed?.();
  }
  const stepperWorkoutIds = workouts
    .filter((workout) => canonicalizeWorkoutType(workout.type).classification === "stair-climbing")
    .map((workout) => workout.id);
  for (const workoutId of stepperWorkoutIds) {
    await recordExperimentalStepperActiveEnergyShadow({
      workoutId,
      profileId,
      ...(options.activeEnergyConvergenceOwner === undefined ? {} : { activeEnergyConvergenceOwner: options.activeEnergyConvergenceOwner }),
      ...(options.onLifecycleFenceChanged === undefined ? {} : { onLifecycleFenceChanged: options.onLifecycleFenceChanged }),
    });
    await options.onCandidateProcessed?.();
  }
  return {
    stepperWorkoutIds,
    strengthSessionIds: sessions.map(({ id }) => id),
    strengthWorkoutIds,
    // Existing canonical events bound the convergence cycle count. Include
    // newly scoped rows that do not yet have a canonical event (bootstrap).
    convergenceCandidateCount: before.length + sessions.length + strengthWorkoutIds.length + stepperWorkoutIds.length,
    changedDates: changedResolutionDatesV1(before, await readResolutionSnapshot(profileId)),
  };
}

async function recordUnmatchedStrengthWorkoutV1(input: {
  workoutId: number;
  profileId: number;
  activeEnergyConvergenceOwner?: ActiveEnergyConvergenceOwnerToken;
}): Promise<void> {
  const workout = await prisma.workout.findFirst({
    where: { profileId: input.profileId, id: input.workoutId, hiddenFromHistory: false, matchedDiarySession: null },
    select: {
      id: true, type: true, sourceIdentity: true, startAt: true, endAt: true,
      durationMinutes: true, activeEnergyKcal: true, manualActiveEnergyKcal: true, updatedAt: true,
    },
  });
  if (!workout || canonicalizeWorkoutType(workout.type).classification !== "traditional-strength-training") return;
  const episodes = await prisma.modelEpisode.findMany({
    where: { profileId: input.profileId },
    select: { id: true, startDate: true, timezone: true, modelVersion: true, active: true, latestModeledDate: true },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
  });
  const context = episodeTimeContextForInstantV1(episodes, workout.startAt);
  const episode = context.episode;
  const lifecycle = await prisma.physiologyV7Lifecycle.findUnique({
    where: { profileId: input.profileId },
    select: { invalidationGeneration: true, productionPublishedGeneration: true, productionStaleFromDate: true },
  });
  const productionCurrent = isProductionGenerationCurrentV1(lifecycle);
  const modelDay = productionCurrent && episode !== null
    ? await prisma.dailyModelState.findUnique({
      where: { episodeId_date: { episodeId: episode.id, date: context.date } },
      select: {
        id: true, date: true, status: true, modelVersion: true, dynamicRmrKcalPerDay: true,
        filteredWeightKg: true, endWeightKg: true, updatedAt: true,
      },
    })
    : null;
  const massKg = modelDay?.filteredWeightKg ?? modelDay?.endWeightKg ?? null;
  const durationMinutes = workout.durationMinutes !== null && Number.isFinite(workout.durationMinutes) && workout.durationMinutes > 0
    ? workout.durationMinutes
    : (workout.endAt.getTime() - workout.startAt.getTime()) / 60_000;
  const metKcal = modelDay?.status === "complete" && modelDay.modelVersion === episode?.modelVersion
      && massKg !== null && Number.isFinite(massKg) && massKg > 0
      && modelDay.dynamicRmrKcalPerDay !== null && Number.isFinite(modelDay.dynamicRmrKcalPerDay)
      && Number.isFinite(durationMinutes) && durationMinutes > 0
    ? calculateStrengthActivity({ weightKg: massKg, rmrKcalPerDay: modelDay.dynamicRmrKcalPerDay, durationMinutes })
    : null;
  const fingerprintInputs = {
    workout: [workout.id, workout.type, workout.sourceIdentity, workout.startAt.toISOString(),
      workout.endAt.toISOString(), workout.durationMinutes, workout.activeEnergyKcal,
      workout.manualActiveEnergyKcal, workout.updatedAt.toISOString()],
    episode: episode ? [episode.id, episode.modelVersion, episode.startDate, episode.timezone] : null,
    modelDate: context.date,
    modelDay: modelDay ? [modelDay.id, modelDay.status, modelDay.modelVersion,
      canonicalFallbackNumber(modelDay.dynamicRmrKcalPerDay), canonicalFallbackNumber(massKg)] : null,
  };
  const inputFingerprint = stableSha256(JSON.stringify(fingerprintInputs));
  const candidates: ActiveEnergyCandidateV1[] = [
    ...(metKcal !== null && Number.isFinite(metKcal) && metKcal >= 0
      ? [{ source: "bodycast-strength-met-fallback" as const, sourceIdentity: `strength-met:${workout.id}:${context.date}`, sourceFingerprint: inputFingerprint, valueKcal: canonicalFallbackNumber(metKcal), provenance: { modelEpisodeId: episode?.id ?? null, modelVersion: modelDay?.modelVersion ?? null, modelDate: context.date, modelTimeZone: context.timeZone, dynamicRmrKcalPerDay: canonicalFallbackNumber(modelDay?.dynamicRmrKcalPerDay ?? null), massKg: canonicalFallbackNumber(massKg) } }]
      : []),
    ...(workout.manualActiveEnergyKcal === null ? [] : [{ source: "manual-kcal" as const, sourceIdentity: `workout:${workout.id}:manual`, sourceFingerprint: stableSha256(`manual|${workout.id}|${workout.manualActiveEnergyKcal}|${workout.updatedAt.toISOString()}`), valueKcal: workout.manualActiveEnergyKcal, provenance: { source: "user-entered-workout", workoutId: workout.id } }]),
    ...(workout.activeEnergyKcal === null ? [] : [{ source: "device-kcal" as const, sourceIdentity: `workout:${workout.id}:device`, sourceFingerprint: stableSha256(`device|${workout.id}|${workout.activeEnergyKcal}|${workout.updatedAt.toISOString()}`), valueKcal: workout.activeEnergyKcal, provenance: { source: "wearable-device", workoutId: workout.id } }]),
  ];
  const occurrenceAt = workout.startAt;
  const validateSource = async (tx: Prisma.TransactionClient) => {
    const [currentWorkout, currentEpisodes, currentLifecycle] = await Promise.all([
      tx.workout.findUnique({ where: { profileId_id: { profileId: input.profileId, id: workout.id } }, select: { type: true, sourceIdentity: true, startAt: true, endAt: true, durationMinutes: true, activeEnergyKcal: true, manualActiveEnergyKcal: true, updatedAt: true, hiddenFromHistory: true, matchedDiarySession: { select: { id: true } } } }),
      tx.modelEpisode.findMany({ where: { profileId: input.profileId }, select: { id: true, startDate: true, timezone: true, modelVersion: true, active: true, latestModeledDate: true }, orderBy: [{ startDate: "asc" }, { id: "asc" }] }),
      tx.physiologyV7Lifecycle.findUnique({ where: { profileId: input.profileId }, select: { invalidationGeneration: true, productionPublishedGeneration: true, productionStaleFromDate: true } }),
    ]);
    if (!currentWorkout || currentWorkout.hiddenFromHistory || currentWorkout.matchedDiarySession !== null
        || currentWorkout.type !== workout.type || currentWorkout.sourceIdentity !== workout.sourceIdentity
        || currentWorkout.startAt.toISOString() !== workout.startAt.toISOString()
        || currentWorkout.endAt.toISOString() !== workout.endAt.toISOString()
        || currentWorkout.durationMinutes !== workout.durationMinutes
        || currentWorkout.activeEnergyKcal !== workout.activeEnergyKcal
        || currentWorkout.manualActiveEnergyKcal !== workout.manualActiveEnergyKcal
        || currentWorkout.updatedAt.toISOString() !== workout.updatedAt.toISOString()) return false;
    const currentContext = episodeTimeContextForInstantV1(currentEpisodes, occurrenceAt);
    if (currentContext.episode?.id !== episode?.id || currentContext.date !== context.date
        || currentContext.timeZone !== context.timeZone) return false;
    const currentGeneration = isProductionGenerationCurrentV1(currentLifecycle)
      ? currentLifecycle?.invalidationGeneration ?? null
      : null;
    if (currentGeneration !== (productionCurrent ? lifecycle?.invalidationGeneration ?? null : null)) return false;
    if (modelDay !== null) {
      const currentModelDay = await tx.dailyModelState.findUnique({
        where: { episodeId_date: { episodeId: episode!.id, date: context.date } },
        select: { id: true, status: true, updatedAt: true, dynamicRmrKcalPerDay: true, filteredWeightKg: true, endWeightKg: true, modelVersion: true },
      });
      if (currentModelDay?.id !== modelDay.id || currentModelDay.updatedAt.toISOString() !== modelDay.updatedAt.toISOString()
          || currentModelDay.status !== modelDay.status
          || currentModelDay.dynamicRmrKcalPerDay !== modelDay.dynamicRmrKcalPerDay
          || currentModelDay.filteredWeightKg !== modelDay.filteredWeightKg
          || currentModelDay.endWeightKg !== modelDay.endWeightKg
          || currentModelDay.modelVersion !== modelDay.modelVersion) return false;
    }
    return true;
  };
  await prisma.$transaction(async (tx) => {
    const persistence = new PhysiologyV7PersistenceRepository(tx);
    await persistence.lockProfile(input.profileId);
    if (input.activeEnergyConvergenceOwner) {
      await persistence.assertActiveEnergyConvergenceOwner(input.profileId, input.activeEnergyConvergenceOwner);
    }
    await persistActiveEnergyCanonicalResolutionV1(tx, {
      profileId: input.profileId,
      logicalEventKey: `workout:${workout.id}`,
      eventKind: "strength",
      occurrenceAt,
      modelDate: context.date,
      modelTimeZone: context.timeZone,
      inputFingerprint,
      aliases: [{ sourceType: "workout", sourceId: String(workout.id), workoutId: workout.id }],
      candidates,
      validateSource,
    });
  });
}

export async function refreshStepperCandidatesV1(profileId: number, workoutIds: readonly number[]): Promise<string[]> {
  if (workoutIds.length === 0) return [];
  const before = await readResolutionSnapshot(profileId);
  for (const workoutId of workoutIds) {
    await recordExperimentalStepperActiveEnergyShadow({ workoutId, profileId });
  }
  return changedResolutionDatesV1(before, await readResolutionSnapshot(profileId));
}

/** Refresh only active-energy candidates whose values can depend on replayed days. */
export async function refreshCandidatesAfterProductionV1(
  profileId: number,
  replayFromDate: string,
  options: {
    activeEnergyConvergenceOwner?: ActiveEnergyConvergenceOwnerToken;
    /** Exact V7 days whose energy-relevant outputs changed; omitted means conservative full suffix recovery. */
    modelChangedDays?: readonly ActiveEnergyModelChangedDayV1[];
    /** Latest-modeled-date is part of matched Strength source binding. */
    strengthHorizonChangedEpisodeId?: number;
    /** True only when the replay consumed a dirty source generation, which can change as-of mass fallbacks. */
    sourceReplayChanged?: boolean;
    onLifecycleFenceChanged?: (fence: { invalidationGeneration: number; updatedAt: string }) => void | Promise<void>;
    onCandidateProcessed?: () => void | Promise<void>;
  } = {},
): Promise<string[]> {
  const before = await readResolutionSnapshot(profileId);
  const [episodes, sessions, workouts] = await Promise.all([
    prisma.modelEpisode.findMany({
      where: { profileId },
      select: { id: true, startDate: true, timezone: true, active: true },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
    }),
    prisma.strengthDiarySession.findMany({
      // Manual retrospective entries are not Active Energy inputs (see
      // materializeActiveEnergyForProfile); they have no accounting instant.
      where: { profileId, status: "COMPLETED", entryMode: { not: "MANUAL_RETROSPECTIVE" } },
      select: {
        id: true,
        effectiveAccountingAt: true,
        webStartedAt: true,
        createdAt: true,
        matchedWorkout: { select: { startAt: true } },
        currentAccountingSnapshot: { select: { payload: true } },
      },
      orderBy: { id: "asc" },
    }),
    prisma.workout.findMany({
      where: { profileId, hiddenFromHistory: false },
      select: {
        id: true,
        type: true,
        startAt: true,
        matchedDiarySession: { select: { id: true } },
        experimentalStepperActiveEnergyShadow: { select: { result: true } },
      },
      orderBy: { id: "asc" },
    }),
  ]);
  const exactChangedDays = options.modelChangedDays === undefined
    ? null
    : new Map(options.modelChangedDays.map((day) => [`${day.episodeId}:${day.date}`, day]));
  const changedDatesByEpisode = new Map<number, string[]>();
  for (const changedDay of options.modelChangedDays ?? []) {
    if (!changedDay.modelMassChanged) continue;
    const dates = changedDatesByEpisode.get(changedDay.episodeId) ?? [];
    dates.push(changedDay.date);
    changedDatesByEpisode.set(changedDay.episodeId, dates);
  }
  const trainingRepository = new TrainingRepository(prisma);
  for (const session of sessions) {
    const eventInstant = session.matchedWorkout?.startAt
      ?? session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
    const eventContext = episodeTimeContextForInstantV1(episodes, eventInstant);
    const modelDate = eventContext.date;
    if (exactChangedDays === null) {
      if (modelDate < replayFromDate) continue;
    } else {
      const episode = eventContext.episode;
      if (episode === null) continue;
      const exactModelDayChanged = exactChangedDays.get(`${episode.id}:${modelDate}`)?.strengthRmrChanged === true;
      const episodeHorizonChanged = options.strengthHorizonChangedEpisodeId === episode.id;
      const snapshot = objectValue(session.currentAccountingSnapshot?.payload);
      const massReference = objectValue(snapshot?.massReference);
      const hasIndependentMass = massReference?.status === "observed" || massReference?.status === "nearest-observed";
      const historicalMassChanged = !hasIndependentMass
        && [...new Set([...(options.sourceReplayChanged ? [replayFromDate] : []), ...(changedDatesByEpisode.get(episode.id) ?? [])])].some((changedDate) => (
          historicalBodyweightSourceChangeMayAffectSessionV1({
            weightDate: changedDate,
            sessionLocalDate: modelDate,
            episodeStartDate: episode.startDate,
          })
        ));
      if (!episodeHorizonChanged && !exactModelDayChanged && !historicalMassChanged) continue;
    }
    const sessionInput = await trainingRepository.getSession(session.id, profileId);
    if (sessionInput === null) continue;
    await recordExperimentalStrengthEnergyShadow({
      session: sessionInput,
      profileId,
      ...(options.activeEnergyConvergenceOwner === undefined ? {} : { activeEnergyConvergenceOwner: options.activeEnergyConvergenceOwner }),
      ...(options.onLifecycleFenceChanged === undefined ? {} : { onLifecycleFenceChanged: options.onLifecycleFenceChanged }),
    });
    await options.onCandidateProcessed?.();
  }
  for (const workout of workouts) {
    const classification = canonicalizeWorkoutType(workout.type).classification;
    const eventContext = episodeTimeContextForInstantV1(episodes, workout.startAt);
    const modelDate = eventContext.date;
    if (classification === "traditional-strength-training" && workout.matchedDiarySession === null) {
      if (exactChangedDays === null) {
        if (modelDate < replayFromDate) continue;
      } else {
        const episode = eventContext.episode;
        const changedModelDay = episode === null ? undefined : exactChangedDays.get(`${episode.id}:${modelDate}`);
        if (episode === null
            || (changedModelDay?.strengthRmrChanged !== true && changedModelDay?.modelMassChanged !== true)) continue;
      }
      // Rebind only when this workout's model day changed. Global generation
      // and row timestamps remain transactional CAS checks, not value inputs.
      await recordUnmatchedStrengthWorkoutV1({ workoutId: workout.id, profileId, activeEnergyConvergenceOwner: options.activeEnergyConvergenceOwner });
      await options.onCandidateProcessed?.();
      continue;
    }
    if (classification !== "stair-climbing") continue;
    const shadow = objectValue(workout.experimentalStepperActiveEnergyShadow?.result);
    const massReference = objectValue(shadow?.massReference);
    const massStatus = massReference?.status === "observed" || massReference?.status === "model-estimated"
      ? massReference.status
      : "unavailable";
    if (exactChangedDays === null) {
      if (!stepperMassCandidateDependsOnReplayV1({ workoutDate: modelDate, replayFromDate, massStatus })) continue;
    } else {
      const episode = eventContext.episode;
      if (episode === null || massStatus === "observed") continue;
      const sourceModelDate = massReference?.modelSourceKind === "episode-initial"
        ? modelDate
        : addCalendarDays(modelDate, -1);
      if (exactChangedDays.get(`${episode.id}:${sourceModelDate}`)?.modelMassChanged !== true) continue;
    }
    await recordExperimentalStepperActiveEnergyShadow({
      workoutId: workout.id,
      profileId,
      ...(options.activeEnergyConvergenceOwner === undefined ? {} : { activeEnergyConvergenceOwner: options.activeEnergyConvergenceOwner }),
      ...(options.onLifecycleFenceChanged === undefined ? {} : { onLifecycleFenceChanged: options.onLifecycleFenceChanged }),
    });
    await options.onCandidateProcessed?.();
  }
  return changedResolutionDatesV1(before, await readResolutionSnapshot(profileId));
}
