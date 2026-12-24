/** A stored session with what is derived from other sources: the body weight of its day and the chosen active energy. */

import type { PrismaClient } from "@prisma/client";
import { RESISTANCE, recommendedResistanceTypeForCatalogStableKey } from "./training.constants";
import { historicalExerciseStableKey } from "./exercise-mapping-snapshot";
import type { BodyweightReferenceV1 } from "./load-accounting-v1";
import { resolveSessionHistoricalMassReferenceV1, resolveStrengthEnergyMassReferenceV1 } from "./session-mass-reference";
import {
  activeEnergyConvergenceFenceChanged,
  isTrainingRefreshRunning,
  readActiveEnergyConvergenceVisibilityFence,
  readTrainingRefreshVisibilityFence,
  trainingRefreshFenceChanged,
  trainingRefreshWorkerOwnsGeneration,
} from "./training-refresh-queue";
import type { StrengthSessionDto } from "./training.types";
import { sessionDetailSelect, type SessionDetailRecord, currentSnapshotForRecord, toSessionDto } from "./session-records";

export async function resolveSessionBodyweightReference(
  profileId: number,
  db: PrismaClient,
  record: SessionDetailRecord,
  localDate: string,
  timeZone: string,
): Promise<BodyweightReferenceV1> {
  const unavailable: BodyweightReferenceV1 = {
    status: "unavailable", valueKg: null, localDate, source: null, sourceId: null,
  };
  if (!record.exercises.some((exercise) => {
    const stableKey = historicalExerciseStableKey(exercise.muscleMappingSnapshot, exercise.sourceExerciseCatalog?.stableKey);
    const catalogCategory = recommendedResistanceTypeForCatalogStableKey(stableKey);
    return (catalogCategory === RESISTANCE.BODYWEIGHT || catalogCategory === RESISTANCE.ASSISTANCE
      || exercise.resistanceType === RESISTANCE.BODYWEIGHT || exercise.resistanceType === RESISTANCE.ASSISTANCE)
      && exercise.sets.length > 0;
  })) return unavailable;
  return resolveSessionHistoricalMassReferenceV1(profileId, db, localDate, timeZone);
}

export async function toSessionDtoWithHistoricalMass(
  db: PrismaClient,
  record: SessionDetailRecord,
): Promise<StrengthSessionDto> {
  const aliases = await db.activeEnergyEventAlias.findMany({
    where: {
      profileId: record.profileId,
      OR: [
        { sourceType: "strength-session", sourceId: String(record.id) },
        ...(record.matchedWorkoutId === null ? [] : [{ sourceType: "workout", sourceId: String(record.matchedWorkoutId) }]),
      ],
    },
    select: {
      sourceType: true,
      event: { select: { currentKcal: true, currentSource: true, resolutionRevision: true, isStale: true } },
    },
  });
  const canonicalAlias = aliases.find((alias) => alias.sourceType === "strength-session") ?? aliases[0] ?? null;
  const snapshot = currentSnapshotForRecord(record);
  const payload = snapshot.state === "current" ? snapshot.payload : null;
  const breakdown = payload && "breakdown" in payload
    ? { status: "available" as const, value: payload.breakdown }
    : payload
      ? { status: "unavailable" as const, reason: "legacy-snapshot-no-breakdown" as const }
      : undefined;
  return toSessionDto(
    record,
    payload?.result,
    snapshot.state,
    breakdown,
    payload ? {
      reference: payload.massReference,
      snapshotRevision: payload.snapshotRevision,
      inputFingerprint: payload.inputFingerprint,
      massResolutionIdentity: payload.massResolutionIdentity,
    } : null,
    canonicalAlias?.event ?? null,
  );
}

export async function hideSessionDerivedResultsWhileTrainingRefreshIsPending(
  db: PrismaClient,
  profileId: number,
  trainingFence: Awaited<ReturnType<typeof readTrainingRefreshVisibilityFence>>,
  session: StrengthSessionDto,
): Promise<StrengthSessionDto> {
  const convergenceFence = await readActiveEnergyConvergenceVisibilityFence(db, profileId);
  const workerOwnsGeneration = await trainingRefreshWorkerOwnsGeneration(
    db, profileId, trainingFence?.requestedGeneration,
  );
  if (convergenceFence?.active === true
      || (isTrainingRefreshRunning(trainingFence) && !workerOwnsGeneration)
      || await trainingRefreshFenceChanged(db, profileId, trainingFence)
      || await activeEnergyConvergenceFenceChanged(db, profileId, convergenceFence)) {
    return {
      ...session,
      // Session accounting has its own source revision and fingerprint. Keep
      // that independently current Training view available while the shared
      // physiology generation is pending; only hide the model-derived energy
      // selection until its generation is published.
      selectedActiveEnergy: {
        status: "pending",
        kcal: null,
        source: "unavailable",
        fullCoverage: false,
        resolutionRevision: null,
      },
    };
  }
  return session;
}

export async function readActiveEnergyMassReferencesV1(
  db: PrismaClient,
  input: { sessionIds: readonly number[]; profileId: number },
): Promise<Map<number, NonNullable<StrengthSessionDto["activeEnergyMassReference"]>>> {
  const sessionIds = [...new Set(input.sessionIds)];
  if (sessionIds.length === 0) return new Map();
  const rows = await db.strengthDiarySession.findMany({
    where: { profileId: input.profileId, id: { in: sessionIds } },
    select: sessionDetailSelect,
  });
  const references = new Map<number, NonNullable<StrengthSessionDto["activeEnergyMassReference"]>>();
  for (const row of rows) {
    const snapshot = currentSnapshotForRecord(row);
    const payload = snapshot.state === "current" ? snapshot.payload : null;
    if (payload === null) continue;
    const reference = await resolveStrengthEnergyMassReferenceV1(db, {
      profileId: input.profileId,
      stage02Mass: {
        reference: payload.massReference,
        snapshotRevision: payload.snapshotRevision,
        inputFingerprint: payload.inputFingerprint,
        massResolutionIdentity: payload.massResolutionIdentity,
      },
      localDate: payload.effectiveLocalDate,
      timeZone: payload.timeZone,
    });
    if (reference !== null) references.set(row.id, reference);
  }
  return references;
}
