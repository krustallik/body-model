import { prisma } from "@/lib/db/prisma";
import { listExperimentalStrengthEnergySessionsForWeightDate } from "./experimental-strength-energy-shadow.service";
import { lockProfileLifecycle } from "@/modules/model-episodes/profile-lifecycle";
import { enqueueTrainingSourceChangeInTransaction } from "./training-refresh-queue";

/** Hand Health-derived strength candidates to the existing durable Training owner while its generation is pending. */
export async function enqueueHealthStrengthRefreshForTraining(input: {
  dates: readonly { date: string; weightSourceChanged?: boolean }[];
  sessionIds: readonly number[];
  eventInstants: readonly string[];
  profileId: number;
  sourceRefreshGeneration?: number;
}): Promise<number[]> {
  const sessionIds = new Set(input.sessionIds);
  const weightDates = input.dates.filter(({ weightSourceChanged }) => weightSourceChanged === true);
  const sessionsByWeightDate = new Map<string, number[]>();
  for (const { date } of weightDates) {
    const ids = await listExperimentalStrengthEnergySessionsForWeightDate({
      date, profileId: input.profileId, refreshHistoricalAsOfFallback: true,
    });
    sessionsByWeightDate.set(date, ids);
    for (const id of ids) sessionIds.add(id);
  }
  const affectedSessionIds = [...sessionIds].sort((left, right) => left - right);
  if (affectedSessionIds.length === 0) return [];
  const eventInstants = [...new Set(input.eventInstants)].sort();
  await prisma.$transaction(async (tx) => {
    let existingHealthRefreshEvidence: Array<{
      affectedSessionIds: number[];
      oldEventInstants: unknown;
      newEventInstants: unknown;
      oldModelDates: string[];
      newModelDates: string[];
    }> = [];
    if (Number.isSafeInteger(input.sourceRefreshGeneration) && (input.sourceRefreshGeneration ?? 0) > 0) {
      // The same Health queue generation can be retried while Training is
      // replaying. Serialize the evidence check with source writers so that
      // an identical handoff does not increment Training's generation and
      // revoke its in-flight lease on every Health retry.
      await lockProfileLifecycle(tx, input.profileId);
      existingHealthRefreshEvidence = await tx.$queryRaw<typeof existingHealthRefreshEvidence>`
        SELECT "affectedSessionIds", "oldEventInstants", "newEventInstants", "oldModelDates", "newModelDates"
        FROM "TrainingSourceChange"
        WHERE "profileId" = ${input.profileId}
          AND "operationKind" = 'health-strength-input-refresh'
          AND "newSourceIdentity"->>'healthSyncRefreshGeneration' = ${String(input.sourceRefreshGeneration)}
      `;
    }
    const alreadyEnqueued = (evidence: {
      affectedSessionIds: readonly number[];
      oldEventInstants?: readonly string[];
      newEventInstants?: readonly string[];
      oldModelDates: readonly string[];
      newModelDates: readonly string[];
    }) => existingHealthRefreshEvidence.some((existing) => {
      const sortedNumbers = (values: readonly number[]) => [...values].sort((left, right) => left - right);
      const sortedStrings = (values: readonly string[]) => [...values].sort();
      return JSON.stringify(sortedNumbers(existing.affectedSessionIds))
          === JSON.stringify(sortedNumbers(evidence.affectedSessionIds))
        && JSON.stringify(existing.oldEventInstants ?? null) === JSON.stringify(evidence.oldEventInstants ?? null)
        && JSON.stringify(existing.newEventInstants ?? null) === JSON.stringify(evidence.newEventInstants ?? null)
        && JSON.stringify(sortedStrings(existing.oldModelDates)) === JSON.stringify(sortedStrings(evidence.oldModelDates))
        && JSON.stringify(sortedStrings(existing.newModelDates)) === JSON.stringify(sortedStrings(evidence.newModelDates));
    });
    const rememberEvidence = (evidence: {
      affectedSessionIds: readonly number[];
      oldEventInstants?: readonly string[];
      newEventInstants?: readonly string[];
      oldModelDates: readonly string[];
      newModelDates?: readonly string[];
    }) => existingHealthRefreshEvidence.push({
      affectedSessionIds: [...evidence.affectedSessionIds],
      oldEventInstants: evidence.oldEventInstants ?? null,
      newEventInstants: evidence.newEventInstants ?? null,
      oldModelDates: [...evidence.oldModelDates],
      newModelDates: [...(evidence.newModelDates ?? [])],
    });
    const healthSourceIdentity = Number.isSafeInteger(input.sourceRefreshGeneration)
      && (input.sourceRefreshGeneration ?? 0) > 0
      ? { healthSyncRefreshGeneration: input.sourceRefreshGeneration! }
      : undefined;
    if (input.sessionIds.length > 0) {
      const evidence = {
        profileId: input.profileId,
        operationKind: "health-strength-input-refresh",
        affectedSessionIds: input.sessionIds,
        publicationBlockSourceKeys: input.sessionIds.map(String),
        oldEventInstants: eventInstants,
        newEventInstants: eventInstants,
        oldModelDates: [],
        newModelDates: [],
        deadlineMode: "health-fast",
        ...(healthSourceIdentity === undefined ? {} : { newSourceIdentity: healthSourceIdentity }),
      } as const;
      if (healthSourceIdentity === undefined || !alreadyEnqueued(evidence)) {
        await enqueueTrainingSourceChangeInTransaction(tx, evidence);
        rememberEvidence(evidence);
      }
    }
    // Keep each changed weight date paired with only the sessions whose
    // accounting can depend on that observation. The worker consumes these
    // durable rows within the same coalesced generation range.
    for (const [date, ids] of [...sessionsByWeightDate].sort(([left], [right]) => left.localeCompare(right))) {
      if (ids.length === 0) continue;
      const evidence = {
        profileId: input.profileId,
        operationKind: "health-strength-input-refresh",
        affectedSessionIds: ids,
        publicationBlockSourceKeys: ids.map(String),
        oldModelDates: [date],
        newModelDates: [date],
        deadlineMode: "health-fast",
        ...(healthSourceIdentity === undefined ? {} : { newSourceIdentity: healthSourceIdentity }),
      } as const;
      if (healthSourceIdentity === undefined || !alreadyEnqueued(evidence)) {
        await enqueueTrainingSourceChangeInTransaction(tx, evidence);
        rememberEvidence(evidence);
      }
    }
  });
  return affectedSessionIds;
}
