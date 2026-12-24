import { requireProfileId } from "@/modules/profile/profile-scope";
import { prisma } from "@/lib/db/prisma";
import { UnifiedExperimentalPhysiologySourceLoaderV1, type UnifiedDurableDayEvidenceV1 } from "@/model/unified-experimental-physiology-v1/source-loader";
import {
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
  type UnifiedExperimentalPhysiologyDayResultV1,
  type UnifiedExperimentalPhysiologyStateV1,
  type UnifiedUncertaintyV1,
} from "@/model/unified-experimental-physiology-v1/contracts";
import { Prisma, type PrismaClient } from "@prisma/client";
import { PhysiologyV7ConcurrentSourceChangeError, PhysiologyV7PersistenceRepository } from "./physiology-v7-persistence.repository";
import { isProductionGenerationCurrentV1 } from "./publication-generation-v1";
import { transientWaterV2ContributionKg, type ActiveTransientExerciseWaterImpulseV2, type TransientWaterV2Branch } from "@/model/physiology-v7/experimental-transient-exercise-water-v2";
import { rebuildExperimentalTransientExerciseWaterV2 } from "@/modules/training/experimental-transient-exercise-water-shadow.service";
import { readTransientExerciseWaterSourceTokenV2 } from "@/modules/training/experimental-transient-exercise-water-shadow.service";
import { addCalendarDays } from "./model-calendar";
import {
  buildTransientEpisodePartitionsV2,
  latestCompletedSessionModelDateV2,
  transientEpisodeTimeForInstantV2,
} from "@/modules/model-episodes/transient-exercise-water-episode-time-v2";
import { localDateTimeToInstant } from "@/model/time-zone";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import { buildUnifiedRangeCandidatesV1, sourceLineage } from "./unified-experimental-physiology-candidate-builder";

export { childTransitions, buildUnifiedRangeCandidatesV1, sourceLineage } from "./unified-experimental-physiology-candidate-builder";

export class ProductionPublicationUnavailableError extends Error {
  constructor() {
    super("Unified physiology requires a current production model generation");
  }
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};

function toPersisted(result: UnifiedExperimentalPhysiologyDayResultV1) {
  const json = (value: unknown) => value as Prisma.InputJsonValue;
  const modelRevision = result.contractVersion;
  return { profileId: result.profileId, modelEpisodeId: result.modelEpisodeId, date: result.date, boundaryAt: new Date(result.boundaryAt), modelRevision, sourceFingerprint: result.sourceFingerprint, priorStateFingerprint: result.priorStateFingerprint, resultFingerprint: result.resultFingerprint, qualityStatus: result.quality.availability, gapSeverity: result.quality.gapSeverity, state: json(result.state), deltas: json(result.deltas), uncertainty: json(result.uncertainty), reconciliation: json(result.reconciliation), energyLedger: json(result.energyLedger), sourceLineage: json(result.sourceLineage), diagnostics: json(result.diagnostics) };
}

const UNIFIED_CANDIDATE_UPSERT_BATCH_SIZE = 500;

function unifiedCandidateInsertValues(row: ReturnType<typeof toPersisted>): Prisma.Sql {
  return Prisma.sql`(
    ${row.profileId}, ${row.modelEpisodeId}, ${row.date}, ${row.boundaryAt},
    ${row.modelRevision}, ${row.sourceFingerprint}, ${row.priorStateFingerprint}, ${row.resultFingerprint},
    ${row.qualityStatus}, ${row.gapSeverity}, ${JSON.stringify(row.state)}::jsonb,
    ${JSON.stringify(row.deltas)}::jsonb, ${JSON.stringify(row.uncertainty)}::jsonb,
    ${JSON.stringify(row.reconciliation)}::jsonb, ${JSON.stringify(row.energyLedger)}::jsonb,
    ${JSON.stringify(row.sourceLineage)}::jsonb, ${JSON.stringify(row.diagnostics)}::jsonb,
    clock_timestamp()
  )`;
}

async function upsertUnifiedCandidateBatch(
  tx: Prisma.TransactionClient,
  rows: readonly ReturnType<typeof toPersisted>[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "UnifiedExperimentalPhysiologyStateV2" (
      "profileId", "modelEpisodeId", "date", "boundaryAt", "modelRevision",
      "sourceFingerprint", "priorStateFingerprint", "resultFingerprint", "qualityStatus",
      "gapSeverity", "state", "deltas", "uncertainty", "reconciliation", "energyLedger",
      "sourceLineage", "diagnostics", "updatedAt"
    ) VALUES ${Prisma.join(rows.map(unifiedCandidateInsertValues))}
    ON CONFLICT ("profileId", "modelEpisodeId", "date") DO UPDATE SET
      "boundaryAt" = EXCLUDED."boundaryAt",
      "modelRevision" = EXCLUDED."modelRevision",
      "sourceFingerprint" = EXCLUDED."sourceFingerprint",
      "priorStateFingerprint" = EXCLUDED."priorStateFingerprint",
      "resultFingerprint" = EXCLUDED."resultFingerprint",
      "qualityStatus" = EXCLUDED."qualityStatus",
      "gapSeverity" = EXCLUDED."gapSeverity",
      "state" = EXCLUDED."state",
      "deltas" = EXCLUDED."deltas",
      "uncertainty" = EXCLUDED."uncertainty",
      "reconciliation" = EXCLUDED."reconciliation",
      "energyLedger" = EXCLUDED."energyLedger",
      "sourceLineage" = EXCLUDED."sourceLineage",
      "diagnostics" = EXCLUDED."diagnostics",
      "updatedAt" = EXCLUDED."updatedAt"
  `);
}

function compatiblePredecessorLedger(value: unknown): ActiveTransientExerciseWaterImpulseV2[] | null {
  try {
    const state = object(value);
    const transient = object(state.transientWater);
    const level = object(transient.levelKg);
    if (transient.availability !== "available"
        || transient.provenance !== "experimental-transient-exercise-water-v2-impulse-ledger"
        || !finite(level.point)
        || typeof transient.boundaryInstant !== "string"
        || !Number.isFinite(Date.parse(transient.boundaryInstant))
        || !Array.isArray(transient.activeImpulses)) return null;
    const ledger = transient.activeImpulses as ActiveTransientExerciseWaterImpulseV2[];
    if (ledger.some((entry) => !entry || !Number.isInteger(entry.ageModelDays) || entry.ageModelDays < 0
        || entry.impulse?.contractVersion !== "experimental-transient-exercise-water-v2-impulse-ledger"
        || entry.impulse?.replayRevision !== "transient-water-v2-model-day-impulse-age-coherent-branches"
        || !Number.isInteger(entry.impulse?.strengthDiarySessionId))) return null;
    const branches: TransientWaterV2Branch[] = ["point", "lower", "upper"];
    for (const branch of branches) {
      const expected = ledger.reduce((sum, entry) =>
        sum + transientWaterV2ContributionKg(entry.impulse, branch, entry.ageModelDays), 0);
      const actual = level[branch];
      if (!finite(actual) || Math.abs(actual - expected) > 1e-9) return null;
    }
    return ledger;
  } catch {
    return null;
  }
}

export function unifiedRangeToken(profileId: number, fromInstant: string, throughInstant: string, days: UnifiedDurableDayEvidenceV1[]): string {
  return stableSha256({ profileId, fromInstant, throughInstant, days });
}

export async function rebuildUnifiedExperimentalPhysiologyStateV1(input: {
  profileId: number;
  client?: PrismaClient;
  fromDate?: string;
  toDate?: string;
  targetRevision?: typeof UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION | typeof UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION;
  rolloutEpoch?: number;
  onCandidateComputed?: () => Promise<void>;
  onProgress?: () => Promise<void>;
}): Promise<void> {
  if (input.fromDate && input.toDate && input.toDate < input.fromDate) {
    throw new RangeError("toDate must not precede fromDate");
  }
  const profileId = requireProfileId(input.profileId);
  const client = input.client ?? prisma;
  const episodeRows = await client.modelEpisode.findMany({
    where: { profileId },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: { id: true, startDate: true, timezone: true, active: true, deactivatedAt: true },
  });
  const episodePartitions = buildTransientEpisodePartitionsV2(episodeRows);
  const earliestPartition = episodePartitions[0];
  if (!earliestPartition) throw new ProductionPublicationUnavailableError();
  const latestPartition = episodePartitions.at(-1)!;
  const initialPublicationState = await client.physiologyV7Lifecycle.findUnique({
    where: { profileId },
    select: { invalidationGeneration: true, productionStaleFromDate: true, productionPublishedGeneration: true, unifiedTargetRevision: true, unifiedRolloutEpoch: true, unifiedPublicationBlockedFromDate: true },
  });
  if (!isProductionGenerationCurrentV1(initialPublicationState)
      || initialPublicationState.unifiedPublicationBlockedFromDate !== null) {
    throw new ProductionPublicationUnavailableError();
  }
  // Ordinary rebuilds follow the lifecycle's active target. V3 remains the
  // pre-activation behavior, while an activated V4 rollout must never be
  // silently downgraded by a caller that omits targetRevision.
  const lifecycleTargetRevision = initialPublicationState.unifiedTargetRevision;
  const targetRevision = input.targetRevision ?? lifecycleTargetRevision;
  if (targetRevision !== UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION
      && targetRevision !== UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION) {
    throw new ProductionPublicationUnavailableError();
  }
  const expectedGeneration = initialPublicationState.invalidationGeneration;
  const expectedRolloutEpoch = initialPublicationState.unifiedRolloutEpoch;
  if (initialPublicationState.unifiedTargetRevision !== targetRevision
      || (input.rolloutEpoch !== undefined && input.rolloutEpoch !== expectedRolloutEpoch)
      || (targetRevision === UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION && expectedRolloutEpoch !== 0)
      || (targetRevision === UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION && expectedRolloutEpoch < 1)) {
    throw new ProductionPublicationUnavailableError();
  }
  const transientRebuild = await rebuildExperimentalTransientExerciseWaterV2({
    profileId,
    client,
    onProgress: input.onProgress,
  });
  const publicationState = await client.physiologyV7Lifecycle.findUnique({
    where: { profileId },
    select: { invalidationGeneration: true, productionStaleFromDate: true, productionPublishedGeneration: true, updatedAt: true },
  });
  if (!isProductionGenerationCurrentV1(publicationState)
      || publicationState.invalidationGeneration !== expectedGeneration) {
    throw new PhysiologyV7ConcurrentSourceChangeError();
  }
  const expectedLifecycleUpdatedAt = publicationState.updatedAt.toISOString();
  const [latestDurable, completedSessions] = await Promise.all([
    client.dailyHealthData.findFirst({ where: { profileId }, orderBy: { date: "desc" }, select: { date: true } }),
    client.strengthDiarySession.findMany({
      where: { profileId, status: "COMPLETED" },
      select: {
        effectiveAccountingAt: true, webStartedAt: true, trainingLocalDate: true, createdAt: true,
        matchedWorkout: { select: { startAt: true } },
      },
    }),
  ]);
  const latestSessionModelDate = latestCompletedSessionModelDateV2(episodePartitions, completedSessions);
  // A deleted or relocated transient shadow can dirty an older day while its
  // former model date lies after every current source. Replay must cover that
  // whole affected interval, not stop at the earliest dirty date.
  const requestedToDate = [input.toDate, latestDurable?.date, latestSessionModelDate, transientRebuild.latestModelDate]
    .filter((date): date is string => date !== null && date !== undefined)
    .sort()
    .at(-1) ?? earliestPartition.episode.startDate;
  const effectiveToDate = [requestedToDate, earliestPartition.episode.startDate, latestPartition.episode.startDate]
    .sort()
    .at(-1)!;
  const dirtyCandidates = [input.fromDate, transientRebuild.earliestModelDate]
    .filter((date): date is string => date !== null && date !== undefined);
  const earliestDirtyDate = dirtyCandidates.sort()[0];
  const requestedFromDate = earliestDirtyDate && earliestDirtyDate > earliestPartition.episode.startDate
    ? earliestDirtyDate
    : earliestPartition.episode.startDate;
  const replayFromInstant = earliestPartition.startInstant;
  const replayThroughInstant = localDateTimeToInstant(
    addCalendarDays(effectiveToDate, 1),
    "00:00",
    latestPartition.episode.timezone,
  );
  if (replayThroughInstant.getTime() <= replayFromInstant.getTime()) {
    throw new RangeError("Unified absolute replay interval does not include an episode model day");
  }

  const sourceLoader = new UnifiedExperimentalPhysiologySourceLoaderV1(client);
  const fullRange = await sourceLoader.loadRange({ profileId, fromInstant: replayFromInstant, throughInstant: replayThroughInstant });
  if (fullRange.days.length === 0) throw new ProductionPublicationUnavailableError();
  for (let index = 1; index < fullRange.days.length; index += 1) {
    const prior = fullRange.days[index - 1]!;
    const current = fullRange.days[index]!;
    if (!Number.isFinite(Date.parse(current.boundaryAt))
        || Date.parse(current.boundaryAt) <= Date.parse(prior.boundaryAt)) {
      throw new Error("Unified V2 model-day boundaries must be strictly chronological");
    }
  }
  const hasNonIncreasingTextualDates = fullRange.days.some((day, index) => index > 0 && day.date <= fullRange.days[index - 1]!.date);
  const matchedStartIndex = fullRange.days.findIndex((day) => day.date >= requestedFromDate);
  // Date-only dirty markers cannot identify an exact suffix through a local
  // date reversal or repeated label, so fall back to absolute full replay.
  const requestedStartIndex = hasNonIncreasingTextualDates || matchedStartIndex < 0 ? 0 : matchedStartIndex;

  let predecessor: {
    modelEpisodeId: number;
    date: string;
    boundaryAt: Date;
    modelRevision: string;
    resultFingerprint: string;
    sourceFingerprint: string;
    state: unknown;
    uncertainty: unknown;
    sourceLineage: unknown;
  } | null = null;
  let priorLedger: ActiveTransientExerciseWaterImpulseV2[] | null = null;
  if (requestedStartIndex > 0) {
    const previousDay = fullRange.days[requestedStartIndex - 1]!;
    const persistedPrefix = await client.unifiedExperimentalPhysiologyStateV2.findMany({
      where: { profileId, boundaryAt: { lte: new Date(previousDay.boundaryAt) } },
      orderBy: { boundaryAt: "asc" },
      select: { modelEpisodeId: true, date: true, boundaryAt: true, modelRevision: true, sourceLineage: true },
    });
    const prefixCoverageMatches = persistedPrefix.length === requestedStartIndex
      && persistedPrefix.every((row, index) => {
        const expected = fullRange.days[index];
        return expected !== undefined
          && row.modelRevision === targetRevision
          && row.modelEpisodeId === expected.modelEpisodeId
          && row.date === expected.date
          && row.boundaryAt.toISOString() === new Date(expected.boundaryAt).toISOString()
          && stableSha256(row.sourceLineage) === stableSha256(sourceLineage(expected));
      });
    const candidate = await client.unifiedExperimentalPhysiologyStateV2.findUnique({
      where: {
        profileId_modelEpisodeId_date: {
          profileId,
          modelEpisodeId: previousDay.modelEpisodeId,
          date: previousDay.date,
        },
      },
      select: {
        modelEpisodeId: true, date: true, boundaryAt: true, modelRevision: true,
        resultFingerprint: true, sourceFingerprint: true, state: true, uncertainty: true,
        sourceLineage: true,
      },
    });
    const candidateLedger = candidate?.modelRevision === targetRevision
      ? compatiblePredecessorLedger(candidate.state)
      : null;
    const lineage = object(candidate?.sourceLineage);
    const exactPredecessor = candidate !== null
      && candidate.modelEpisodeId === previousDay.modelEpisodeId
      && candidate.date === previousDay.date
      && candidate.boundaryAt.toISOString() === new Date(previousDay.boundaryAt).toISOString()
      && lineage.modelEpisodeId === previousDay.modelEpisodeId
      && lineage.modelDate === previousDay.date
      && lineage.boundaryAt === previousDay.boundaryAt
      && stableSha256(candidate.sourceLineage) === stableSha256(sourceLineage(previousDay));
    if (candidate && exactPredecessor && prefixCoverageMatches && candidateLedger !== null) {
      const ids = candidateLedger.map((entry) => entry.impulse.strengthDiarySessionId);
      const impulseRows = ids.length === 0 ? [] : await client.experimentalTransientExerciseWaterShadow.findMany({
        where: {
          profileId,
          modelRevision: "experimental-transient-exercise-water-v2-impulse-ledger",
          sessionId: { in: ids },
        },
        select: { sessionId: true, sourceFingerprint: true },
      });
      const fingerprints = new Map(impulseRows.map((row) => [row.sessionId, row.sourceFingerprint]));
      const ledgerMatchesCurrentRows = candidateLedger.every((entry) =>
        fingerprints.get(entry.impulse.strengthDiarySessionId) === entry.impulse.sourceFingerprint);
      if (ledgerMatchesCurrentRows) {
        predecessor = candidate;
        priorLedger = candidateLedger;
      }
    }
  }

  // The predecessor is the exact prior absolute boundary, not a lexical date
  // lookup. Any missing, stale, or boundary-incompatible row triggers full replay.
  const replayStartIndex = predecessor ? requestedStartIndex : 0;
  const replayDays = fullRange.days.slice(replayStartIndex);
  const prefixDays = fullRange.days.slice(0, replayStartIndex);
  const expectedRangeToken = unifiedRangeToken(profileId, fullRange.fromInstant, fullRange.throughInstant, fullRange.days);
  let priorState = predecessor?.state as UnifiedExperimentalPhysiologyStateV1 | null ?? null;
  if (priorLedger !== null && priorState !== null) {
    priorState = {
      ...priorState,
      transientWater: { ...priorState.transientWater, activeImpulses: priorLedger },
    };
  }
  const priorFingerprint = predecessor?.resultFingerprint ?? null;
  const priorUncertainty = predecessor?.uncertainty as UnifiedUncertaintyV1 | null ?? null;
  const previousDate: string | null = predecessor?.date ?? null;
  const previousObservedWeight: number | null = [...prefixDays]
    .reverse()
    .find((day) => day.dailyHealthData?.weightKg !== null && day.dailyHealthData?.weightKg !== undefined)
    ?.dailyHealthData?.weightKg ?? null;
  let gapRun = 0;
  for (const day of prefixDays) gapRun = day.dailyHealthData === null ? gapRun + 1 : 0;
  const serializedDays = await buildUnifiedRangeCandidatesV1({
    profileId,
    days: replayDays,
    targetRevision,
    priorState,
    priorFingerprint,
    priorUncertainty,
    previousDate,
    previousObservedWeightKg: previousObservedWeight,
    initialGapRun: gapRun,
    onProgress: input.onProgress,
  });
  await input.onCandidateComputed?.();
  // Candidate computation is complete outside the transaction. Keep the
  // candidate upserts plus the final source/pointer CAS atomic, with a bounded
  // budget sized for large historical batches (the rebuild itself is never
  // held inside this transaction).
  await client.$transaction(async (tx) => {
    const lifecycle = new PhysiologyV7PersistenceRepository(tx);
    // Candidate upserts remain transaction-private; the lifecycle pointer is
    // not advanced until the source and generation checks pass. Stage them
    // before taking the shared source lock so a large suffix cannot delay
    // Training CRUD during the batch writes. Re-read every
    // publication input under the lock immediately before pointer promotion.
    const persistedDays = serializedDays.map(toPersisted);
    for (let offset = 0; offset < persistedDays.length; offset += UNIFIED_CANDIDATE_UPSERT_BATCH_SIZE) {
      await upsertUnifiedCandidateBatch(
        tx,
        persistedDays.slice(offset, offset + UNIFIED_CANDIDATE_UPSERT_BATCH_SIZE),
      );
    }
    await lifecycle.lockProfile(profileId);
    const current = await tx.physiologyV7Lifecycle.findUnique({
      where: { profileId },
      select: {
        invalidationGeneration: true, productionStaleFromDate: true,
        productionPublishedGeneration: true, updatedAt: true,
        unifiedTargetRevision: true, unifiedRolloutEpoch: true,
        unifiedPublicationBlockedFromDate: true,
      },
    });
    if (!isProductionGenerationCurrentV1(current) || current.invalidationGeneration !== expectedGeneration
        || current.productionPublishedGeneration !== expectedGeneration
        || current.unifiedTargetRevision !== targetRevision
        || current.unifiedRolloutEpoch !== expectedRolloutEpoch
        || current.unifiedPublicationBlockedFromDate !== null
        || current.updatedAt.toISOString() !== expectedLifecycleUpdatedAt) {
      throw new PhysiologyV7ConcurrentSourceChangeError();
    }
    if (await readTransientExerciseWaterSourceTokenV2(tx, profileId) !== transientRebuild.sourceToken) {
      throw new PhysiologyV7ConcurrentSourceChangeError();
    }
    const currentRange = await new UnifiedExperimentalPhysiologySourceLoaderV1(tx).loadRange({
      profileId, fromInstant: replayFromInstant, throughInstant: replayThroughInstant,
    });
    if (unifiedRangeToken(profileId, currentRange.fromInstant, currentRange.throughInstant, currentRange.days) !== expectedRangeToken) {
      throw new PhysiologyV7ConcurrentSourceChangeError();
    }
    const published = await tx.physiologyV7Lifecycle.updateMany({
      where: {
        profileId,
        invalidationGeneration: expectedGeneration,
        productionPublishedGeneration: expectedGeneration,
        productionStaleFromDate: null,
        unifiedTargetRevision: targetRevision,
        unifiedRolloutEpoch: expectedRolloutEpoch,
        unifiedPublicationBlockedFromDate: null,
      },
      data: {
        unifiedPublishedGeneration: expectedGeneration,
        unifiedPublishedRolloutEpoch: expectedRolloutEpoch,
      },
    });
    if (published.count !== 1) throw new PhysiologyV7ConcurrentSourceChangeError();
  }, { maxWait: 10_000, timeout: 120_000 });
}

/** Invalidate the published Unified snapshot for a Relative Muscle source edit. */
export async function invalidateUnifiedRelativeMuscleSuffixV1(input: {
  profileId: number;
  fromInstant: Date;
}): Promise<{ modelEpisodeId: number; modelDate: string } | null> {
  if (!Number.isFinite(input.fromInstant.getTime())) throw new RangeError("Relative Muscle invalidation instant is invalid");
  const episodes = await prisma.modelEpisode.findMany({
    where: { profileId: input.profileId },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: { id: true, startDate: true, timezone: true, active: true, deactivatedAt: true },
  });
  const event = transientEpisodeTimeForInstantV2(
    buildTransientEpisodePartitionsV2(episodes),
    input.fromInstant,
  );
  if (event === null) return null;
  await prisma.$transaction(async (tx) => {
    await new PhysiologyV7PersistenceRepository(tx).invalidateUnifiedPublication(input.profileId);
  });
  return { modelEpisodeId: event.episode.id, modelDate: event.modelDate };
}

export const rebuildUnifiedExperimentalPhysiologyState = rebuildUnifiedExperimentalPhysiologyStateV1;
