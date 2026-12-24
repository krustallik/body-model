/** A write that changes a finished workout marks what was calculated from it as outdated, in the same transaction. */

import { Prisma } from "@prisma/client";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { ENTRY_MODE, SESSION_STATUS } from "./training.constants";
import { invalidateActiveEnergySourcesInTransactionV1 } from "@/modules/activity/active-energy-invalidation";
import { blockUnifiedPublication } from "@/modules/model-episodes/profile-lifecycle";
import { resolveTransientWaterV2CanonicalEventInstant } from "@/model/physiology-v7/experimental-transient-exercise-water-v2";
import { enqueueTrainingSourceChangeInTransaction, type TrainingSourceChangeEvidence } from "./training-refresh-queue";

export async function bumpAccountingInputRevision(
  tx: Prisma.TransactionClient,
  sessionId: number,
  publicationBlockSourceKey?: string,
): Promise<number> {
  const updated = await tx.strengthDiarySession.update({
    where: { id: sessionId },
    data: {
      revision: { increment: 1 },
      accountingInputRevision: { increment: 1 },
      currentSnapshotRevision: null,
    },
    select: { accountingInputRevision: true },
  });
  await invalidateStrengthSessionActiveEnergyInTransaction(tx, sessionId, publicationBlockSourceKey);
  return updated.accountingInputRevision;
}

export async function blockCompletedStrengthUnifiedInTransaction(
  tx: Prisma.TransactionClient,
  sessionId: number,
  sourceKey?: string,
  evidence: {
    recordSourceChange?: boolean;
    operationKind?: string;
    affectedExerciseIds?: readonly number[];
    affectedSetIds?: readonly number[];
    publicationBlockSourceKeys?: readonly string[];
    affectedWorkoutIds?: readonly number[];
    oldSourceIdentity?: Prisma.InputJsonValue;
    newSourceIdentity?: Prisma.InputJsonValue;
    oldEventInstants?: Prisma.InputJsonValue;
    newEventInstants?: Prisma.InputJsonValue;
    oldModelDates?: readonly string[];
    newModelDates?: readonly string[];
    evidenceComplete?: boolean;
    deadlineMode?: TrainingSourceChangeEvidence["deadlineMode"];
  } = {},
): Promise<TrainingSourceChangeEvidence | null> {
  const session = await tx.strengthDiarySession.findUnique({
    where: { id: sessionId },
    select: {
      id: true, profileId: true, status: true, effectiveAccountingAt: true,
      webStartedAt: true, createdAt: true,
      matchedWorkoutId: true,
      matchStatus: true,
      matchMethod: true,
      matchedAt: true,
      matchedWorkout: { select: { id: true, sourceIdentity: true, startAt: true, endAt: true } },
    },
  });
  if (!session || session.status !== SESSION_STATUS.COMPLETED) return null;
  const eventAt = session.matchedWorkout?.startAt
    ?? session.effectiveAccountingAt
    ?? session.webStartedAt
    ?? session.createdAt;
  // Unified and its stateful physiology shadows are partitioned by the model
  // episode timezone, not by the diary's accounting-display timezone. The
  // durable block must include the old model date so a later event move cannot
  // skip the removed event's earlier glycogen suffix.
  const episodes = await tx.modelEpisode.findMany({
    where: { profileId: session.profileId },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: { id: true, startDate: true, timezone: true, active: true },
  });
  const fromDate = episodeTimeContextForInstantV1(episodes, eventAt).date;
  await blockUnifiedPublication(tx, {
    profileId: session.profileId,
    fromDate,
    source: "training",
    sourceKey: sourceKey ?? String(session.id),
  });

  const children = await tx.strengthSessionExercise.findMany({
    where: { sessionId: session.id },
    select: { id: true, sets: { select: { id: true } } },
  });
  const affectedExerciseIds = new Set(children.map(({ id }) => id));
  const affectedSetIds = new Set(children.flatMap(({ sets }) => sets.map(({ id }) => id)));
  for (const id of evidence.affectedExerciseIds ?? []) affectedExerciseIds.add(id);
  for (const id of evidence.affectedSetIds ?? []) affectedSetIds.add(id);
  const deletedChild = sourceKey?.match(/^training-delete-(set|exercise):(\d+):(\d+)$/);
  if (deletedChild) {
    const childId = Number(deletedChild[3]);
    if (deletedChild[1] === "set") affectedSetIds.add(childId);
    else affectedExerciseIds.add(childId);
  }
  const sourceIdentity = {
    sessionId: session.id,
    matchedWorkoutId: session.matchedWorkoutId,
    workoutSourceIdentity: session.matchedWorkout?.sourceIdentity ?? null,
    matchStatus: session.matchStatus,
    matchMethod: session.matchMethod,
    matchedAt: session.matchedAt?.toISOString() ?? null,
  } satisfies Prisma.InputJsonObject;
  const sourceWasRemoved = evidence.operationKind === "training_session_deleted";
  const sourceChange: TrainingSourceChangeEvidence = {
      profileId: session.profileId,
      operationKind: evidence.operationKind
        ?? (sourceKey ? "training_child_delete" : "training_source_change"),
      affectedSessionIds: [session.id],
      affectedWorkoutIds: [...new Set([
        ...(session.matchedWorkoutId === null ? [] : [session.matchedWorkoutId]),
        ...(evidence.affectedWorkoutIds ?? []),
      ])],
      affectedExerciseIds: [...affectedExerciseIds],
      affectedSetIds: [...affectedSetIds],
      publicationBlockSourceKeys: [sourceKey ?? String(session.id)],
      ...(evidence.oldSourceIdentity !== undefined
        ? { oldSourceIdentity: evidence.oldSourceIdentity }
        : sourceWasRemoved ? { oldSourceIdentity: sourceIdentity } : {}),
      ...(sourceWasRemoved && evidence.newSourceIdentity === undefined
        ? {}
        : { newSourceIdentity: evidence.newSourceIdentity ?? sourceIdentity }),
      oldEventInstants: evidence.oldEventInstants ?? (sourceWasRemoved ? [eventAt.toISOString()] : []),
      newEventInstants: evidence.newEventInstants ?? (sourceWasRemoved ? [] : [eventAt.toISOString()]),
      oldModelDates: evidence.oldModelDates ?? (sourceWasRemoved ? [fromDate] : []),
      newModelDates: evidence.newModelDates ?? (sourceWasRemoved ? [] : [fromDate]),
      evidenceComplete: evidence.evidenceComplete,
      deadlineMode: evidence.deadlineMode,
  };
  if (evidence.recordSourceChange !== false) {
    await enqueueTrainingSourceChangeInTransaction(tx, sourceChange);
  }
  return sourceChange;
}

export function trainingChildDeletionPublicationSourceKey(
  kind: "set" | "exercise",
  sessionId: number,
  childId: number,
): string {
  return `training-delete-${kind}:${sessionId}:${childId}`;
}

export async function invalidateStrengthSessionActiveEnergyInTransaction(
  tx: Prisma.TransactionClient,
  sessionId: number,
  publicationBlockSourceKey?: string,
  evidence?: Parameters<typeof blockCompletedStrengthUnifiedInTransaction>[3],
): Promise<void> {
  const session = await tx.strengthDiarySession.findUnique({
    where: { id: sessionId },
    select: {
      id: true, profileId: true, matchedWorkoutId: true, effectiveAccountingAt: true,
      accountingTimeZone: true, webStartedAt: true, createdAt: true, status: true, entryMode: true,
      matchedWorkout: { select: { id: true, startAt: true, endAt: true } },
    },
  });
  if (!session || session.status !== SESSION_STATUS.COMPLETED) return;
  // Manual retrospective entries are calendar-dated without an accounting
  // instant. They never feed Active Energy or the Unified publication block,
  // so a set write must not enqueue a refresh that cannot be materialized.
  if (session.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE) return;
  const sourceChange = await blockCompletedStrengthUnifiedInTransaction(tx, sessionId, publicationBlockSourceKey, {
    ...evidence,
    recordSourceChange: false,
  });
  const eventInstant = resolveTransientWaterV2CanonicalEventInstant(session);
  await invalidateActiveEnergySourcesInTransactionV1({
    tx,
    profileId: session.profileId,
    aliases: [
      { sourceType: "strength-session", sourceId: String(session.id) },
      ...(session.matchedWorkoutId === null ? [] : [{ sourceType: "workout", sourceId: String(session.matchedWorkoutId) }]),
    ],
    affectedInstants: [eventInstant, session.matchedWorkout?.endAt],
    staleMatchingAliasesOnly: true,
  });
  if (sourceChange && evidence?.recordSourceChange !== false) {
    await enqueueTrainingSourceChangeInTransaction(tx, sourceChange);
  }
}

export async function invalidateCompletedStrengthUnifiedInTransaction(
  tx: Prisma.TransactionClient,
  sessionId: number,
): Promise<void> {
  const session = await tx.strengthDiarySession.findUnique({
    where: { id: sessionId },
    select: { profileId: true, status: true },
  });
  if (session?.status === SESSION_STATUS.COMPLETED) {
    await blockCompletedStrengthUnifiedInTransaction(tx, sessionId);
  }
}
