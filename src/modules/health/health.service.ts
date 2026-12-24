import { healthRetentionCutoffDate } from "./health-retention";
import { PrismaHealthSyncRepository, type HealthSyncRepository } from "./health.repository";
import type { HealthSyncRequest, HealthSyncResult } from "./health.types";
import type { TimestampedHealthMetricSample } from "./normalize-shortcut-range-payload";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { errorDiagnosticFields, errorKind, logEvent } from "@/lib/logger";
import { trainingService } from "@/modules/training/training.service";
import { enqueueHealthStrengthRefreshForTraining } from "@/modules/training/training.service";
import { persistStepperReconciliationV1 } from "@/modules/training/stepper-reconciliation.service";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { prisma } from "@/lib/db/prisma";
import { isTrainingRefreshPending, readTrainingRefreshVisibilityFence } from "@/modules/training/training-refresh-queue";

export async function reconcileHealthUnifiedPublicationBlocksV1(input: {
  profileId: number;
  dates: readonly string[];
  tokens: ReadonlyMap<string, { revision: number; fromDate: string } | null>;
  failedDates: ReadonlySet<string>;
  lifecycle: Pick<PhysiologyV7PersistenceRepository, "blockUnifiedPublication" | "clearUnifiedPublicationBlock">;
}): Promise<boolean> {
  let readyToPublish = input.failedDates.size === 0;
  for (const date of input.dates) {
    const token = input.tokens.get(date);
    if (input.failedDates.has(date)) {
      // The source transaction already armed its durable fence. Do not
      // re-create it here: an older refresh may finish after a newer sync has
      // successfully cleared the exact fence it originally observed.
      readyToPublish = false;
      continue;
    }
    if (token === null || token === undefined) {
      await input.lifecycle.blockUnifiedPublication({ profileId: input.profileId, fromDate: date, source: "health", sourceKey: date });
      readyToPublish = false;
      continue;
    }
    if (!await input.lifecycle.clearUnifiedPublicationBlock({
      profileId: input.profileId,
      source: "health",
      sourceKey: date,
      expectedRevision: token.revision,
      expectedFromDate: token.fromDate,
    })) readyToPublish = false;
  }
  return readyToPublish;
}

type HealthSyncStageTiming = { durationMs: number; calls: number; failures: number };

function createHealthSyncStageTimer(beforeStage?: () => Promise<void>) {
  const timings = new Map<string, HealthSyncStageTiming>();
  return {
    async run<T>(stage: string, action: () => Promise<T>): Promise<T> {
      if (!timings.has(stage)) logEvent("info", "health_sync_stage_started", { stage });
      const startedAt = performance.now();
      let failed = false;
      try {
        await beforeStage?.();
        return await action();
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        const timing = timings.get(stage) ?? { durationMs: 0, calls: 0, failures: 0 };
        timing.durationMs += performance.now() - startedAt;
        timing.calls += 1;
        if (failed) timing.failures += 1;
        timings.set(stage, timing);
      }
    },
    report(): void {
      for (const [stage, timing] of timings) {
        logEvent("info", "health_sync_stage_timing", {
          stage,
          durationMs: Math.round(timing.durationMs),
          calls: timing.calls,
          failures: timing.failures,
        });
      }
    },
  };
}

async function restoreHealthUnifiedPublicationBlocksV1(input: {
  profileId: number;
  dates: readonly string[];
  tokens: ReadonlyMap<string, { revision: number; fromDate: string } | null>;
  expectedFence: { invalidationGeneration: number; updatedAt: string };
  lifecycle: Pick<PhysiologyV7PersistenceRepository, "restoreUnifiedPublicationBlocksIfCurrent">;
}): Promise<boolean> {
  const blocks = input.dates.flatMap((date) => {
    const token = input.tokens.get(date);
    return token === null || token === undefined ? [] : [{ fromDate: token.fromDate, source: "health" as const, sourceKey: date }];
  });
  return input.lifecycle.restoreUnifiedPublicationBlocksIfCurrent({
    profileId: input.profileId,
    expectedGeneration: input.expectedFence.invalidationGeneration,
    expectedUpdatedAt: input.expectedFence.updatedAt,
    blocks,
  });
}

export async function syncHealthData(
  request: HealthSyncRequest,
  repository: HealthSyncRepository,
  rawDays?: unknown[],
  receivedAt: Date = new Date(),
  metricSamplesByDate?: ReadonlyMap<string, readonly TimestampedHealthMetricSample[]>,
  options: {
    publicationNow?: Date;
    /** Return after durable source writes and their refresh queue entries commit. */
    deferDependentRefresh?: boolean;
    /** Worker-only path: refresh already persisted dates without replaying raw input. */
    persistedDates?: readonly import("./health.types").SyncDateResult[];
    timezoneByDate?: ReadonlyMap<string, string>;
    measurementDates?: readonly string[];
    measurementInstants?: readonly Date[];
    skipRetention?: boolean;
    /** Worker lease fencing before each dependent stage and publication. */
    assertRefreshLease?: () => Promise<void>;
    /** Internal worker signal when Health dependencies complete but another source may still block publication. */
    onHealthDependenciesComplete?: () => void;
    /** Stable retry identity for durable Health refresh handoffs to Training. */
    sourceRefreshGeneration?: number;
    publicationLifecycle?: Pick<
      PhysiologyV7PersistenceRepository,
      | "readUnifiedPublicationBlockToken"
      | "blockUnifiedPublication"
      | "clearUnifiedPublicationBlock"
      | "hasUnifiedPublicationBlocks"
      | "readUnifiedPublicationFence"
      | "restoreUnifiedPublicationBlocksIfCurrent"
    >;
  } = {},
): Promise<HealthSyncResult> {
  const profileId = repository.profileId;
  const isPersistentRepository = repository instanceof PrismaHealthSyncRepository;
  const timezone = request.timezone ?? DEFAULT_TIME_ZONE;
  const persistenceStartedAt = performance.now();
  const dates = options.persistedDates === undefined ? [] : [...options.persistedDates];
  if (options.persistedDates === undefined) {
    for (const [index, day] of request.days.entries()) {
      const dateStartedAt = performance.now();
      dates.push(await repository.syncDay(day, rawDays?.[index] ?? day, {
        timezone,
        receivedAt,
        syncedAt: request.syncedAt ?? null,
        ...(options.deferDependentRefresh ? { deferDependentRefresh: true } : {}),
      }, metricSamplesByDate?.get(day.date)));
      logEvent("info", "health_sync_stage_timing", {
        stage: "persistence-date",
        durationMs: Math.round(performance.now() - dateStartedAt),
        calls: 1,
      });
    }
  }
  if (options.persistedDates === undefined) {
    logEvent("info", "health_sync_stage_timing", {
      stage: "persistence-total",
      durationMs: Math.round(performance.now() - persistenceStartedAt),
      calls: dates.length,
    });
  }
  // Sync providers may return a historical batch in either direction.  Shadow
  // predecessors are calendar-state, not transport-order state.
  // Multiple raw observations for one calendar date are applied in request
  // order above, but that date owns exactly one durable publication fence.
  // Reconcile the final persisted state once so a duplicate cannot CAS-clear
  // the same block twice and falsely leave a successful batch stale.
  const datesByCalendarDay = new Map<string, (typeof dates)[number]>();
  for (const result of dates) {
    const previous = datesByCalendarDay.get(result.date);
    const affectedWorkoutIds = [...new Set([
      ...(previous?.affectedWorkoutIds ?? []),
      ...(result.affectedWorkoutIds ?? []),
    ])].sort((left, right) => left - right);
    const affectedStrengthSessionIds = [...new Set([
      ...(previous?.affectedStrengthSessionIds ?? []),
      ...(result.affectedStrengthSessionIds ?? []),
    ])].sort((left, right) => left - right);
    const affectedStrengthSessionEventInstants = [...new Set([
      ...(previous?.affectedStrengthSessionEventInstants ?? []),
      ...(result.affectedStrengthSessionEventInstants ?? []),
    ])].sort();
    datesByCalendarDay.set(result.date, {
      ...result,
      ...(previous === undefined ? {} : {
        sourceChanged: previous.sourceChanged !== false || result.sourceChanged !== false,
      }),
      ...(previous?.weightSourceChanged || result.weightSourceChanged ? { weightSourceChanged: true } : {}),
      ...(affectedWorkoutIds.length > 0 ? { affectedWorkoutIds } : {}),
      ...(affectedStrengthSessionIds.length > 0 ? { affectedStrengthSessionIds } : {}),
      ...(affectedStrengthSessionEventInstants.length > 0 ? { affectedStrengthSessionEventInstants } : {}),
    });
  }
  const storedDates = [...datesByCalendarDay.values()]
    .sort((left, right) => left.date.localeCompare(right.date));
  const referenceDate = storedDates[storedDates.length - 1]!;
  // A day that only repeated stored data armed no publication fence and has no
  // dependent work. The saved model keeps its status.
  const chronologicalDates = storedDates.filter(({ sourceChanged }) => sourceChanged !== false);
  const created = dates.filter((result) => result.action === "created").length;
  // Unified consumes persisted production and child-shadow rows.  If any
  // refresh in this publication chain fails, leave the already-invalidated
  // generation stale instead of publishing a candidate over old child state.
  let requiredPublicationRefreshFailed = false;
  const failedPublicationDates = new Set<string>();
  let modelPublicationStatus: HealthSyncResult["modelPublicationStatus"] = "not-run";
  if (isPersistentRepository && chronologicalDates.length === 0) {
    const sharedProduction = await prisma.physiologyV7Lifecycle.findUnique({
      where: { profileId }, select: { productionStaleFromDate: true },
    });
    modelPublicationStatus = sharedProduction?.productionStaleFromDate == null ? "current" : "stale";
  }
  if (options.deferDependentRefresh) {
    return {
      status: "ok",
      modelPublicationStatus: chronologicalDates.length > 0 ? "stale" : modelPublicationStatus,
      received: dates.length,
      created,
      updated: dates.length - created,
      dates: dates.map(({ date, action }) => ({ date, action })),
      retentionCutoffDate: healthRetentionCutoffDate(referenceDate.date),
      prunedDays: 0,
      prunedSnapshots: 0,
    };
  }
  const markRequiredFailure = (date: string) => {
    requiredPublicationRefreshFailed = true;
    failedPublicationDates.add(date);
  };
  const stageTimer = createHealthSyncStageTimer(options.assertRefreshLease);
  const activeEnergyWorkoutIds = new Set(chronologicalDates.flatMap(({ affectedWorkoutIds }) => affectedWorkoutIds ?? []));
  const healthBlockTokens = new Map<string, { revision: number; fromDate: string } | null>();
  const healthPublicationLifecycle = isPersistentRepository
    ? options.publicationLifecycle ?? new PhysiologyV7PersistenceRepository(prisma)
    : null;
  if (healthPublicationLifecycle !== null) {
    for (const date of chronologicalDates) {
      const token = await stageTimer.run("health-publication-block-read", () => healthPublicationLifecycle.readUnifiedPublicationBlockToken({
        profileId, source: "health", sourceKey: date.date,
      }));
      healthBlockTokens.set(date.date, token);
      if (token === null) markRequiredFailure(date.date);
    }
  }

  // A request can carry up to one calendar month; each day deserves the same
  // post-sync reconciliation instead of only processing the final array item.
  let trainingRefreshPending = false;
  for (const date of chronologicalDates) {
  const dateTimezone = options.timezoneByDate?.get(date.date) ?? timezone;
  const dateActiveEnergyWorkoutIds = new Set(date.affectedWorkoutIds ?? []);
  try {
    const matchPublicationReady = await stageTimer.run("training-match", () =>
      trainingService.afterHealthSyncMatch(date.date, { profileId, timezone: dateTimezone }));
    if (!matchPublicationReady) markRequiredFailure(date.date);
  } catch (error) {
    markRequiredFailure(date.date);
    logEvent("warn", "training_match_after_sync_failed", {
      stage: "training-match-after-health-sync",
      ...errorDiagnosticFields(error),
    });
  }

  // A delayed match can create a Training generation above. Health must still
  // finish its own durable child dependencies so the two workers cannot
  // deadlock on each other's publication blocks. The Training generation gate
  // prevents serving an intermediate result until its owner completes.
  if (healthPublicationLifecycle !== null && !trainingRefreshPending) {
    const trainingJob = await prisma.trainingRefreshJob.findUnique({
      where: { profileId },
      select: { requestedGeneration: true, completedGeneration: true },
    });
    trainingRefreshPending = trainingJob !== null && trainingJob !== undefined
      && trainingJob.requestedGeneration > trainingJob.completedGeneration;
  }
  // Unit callers inject an isolated health repository.  Shadow writers use
  // the production Prisma client, so running them there leaks outside the
  // harness and can neither validate nor affect the injected sync result.
  if (!isPersistentRepository) continue;

  try {
    const reconciliation = await stageTimer.run("stepper-reconciliation", () =>
      persistStepperReconciliationV1(prisma, { profileId, from: date.date, to: date.date, timezone: dateTimezone }));
    for (const workoutId of reconciliation.affectedWorkoutIds) {
      activeEnergyWorkoutIds.add(workoutId);
      dateActiveEnergyWorkoutIds.add(workoutId);
    }
  } catch (error) {
    markRequiredFailure(date.date);
    logEvent("warn", "stepper_reconciliation_after_sync_failed", {
      stage: "stepper-reconciliation-after-health-sync",
      ...errorDiagnosticFields(error),
    });
  }


  }

  if (isPersistentRepository) {
    // Health writes never replay model or strength Active Energy inline. The
    // weight/session change is recorded as durable Training refresh evidence
    // (idempotent per Health queue generation); the Training worker applies it
    // on the staggered daily slot or on a manual recalculation. Until then the
    // readers report the model as stale rather than recalculating on write.
    const weightChangedDates = chronologicalDates.filter(({ weightSourceChanged }) => weightSourceChanged === true);
    const affectedStrengthSessionIds = [...new Set(chronologicalDates.flatMap(({ affectedStrengthSessionIds }) => affectedStrengthSessionIds ?? []))];
    const affectedStrengthSessionEventInstants = [...new Set(chronologicalDates.flatMap(({ affectedStrengthSessionEventInstants }) => affectedStrengthSessionEventInstants ?? []))];
    if (weightChangedDates.length > 0 || affectedStrengthSessionIds.length > 0) {
      try {
        await stageTimer.run("strength-active-energy-shadow-handoff", () => enqueueHealthStrengthRefreshForTraining({
          profileId,
          dates: weightChangedDates,
          sessionIds: affectedStrengthSessionIds,
          eventInstants: affectedStrengthSessionEventInstants,
          ...(options.sourceRefreshGeneration === undefined ? {} : { sourceRefreshGeneration: options.sourceRefreshGeneration }),
        }));
      } catch (error) {
        for (const date of chronologicalDates) markRequiredFailure(date.date);
        logEvent("warn", "experimental_strength_active_energy_handoff_failed", {
          stage: "strength-active-energy-shadow-handoff",
          ...errorDiagnosticFields(error),
        });
      }
    }
  }

  if (healthPublicationLifecycle !== null && chronologicalDates.length > 0) {
    let healthBlocksClearedForPublication = false;
    let healthBlockRestoreAttempted = false;
    const healthPublicationFence: { invalidationGeneration: number; updatedAt: string } | null = null;
    // Stepper mass-window Active Energy is not replayed here. Weight changes
    // are carried as durable Training refresh evidence (see the strength
    // handoff above) and applied by the worker, never inline on the write.
    try {
      // Reconcile successful dates even when another date failed. Otherwise a
      // successful child refresh can leave a permanent blocker after the
      // failed date is retried on its own.
      const blocksReady = await stageTimer.run("health-publication-block-reconcile", () => reconcileHealthUnifiedPublicationBlocksV1({
        profileId,
        dates: chronologicalDates.map(({ date }) => date),
        tokens: healthBlockTokens,
        failedDates: failedPublicationDates,
        lifecycle: healthPublicationLifecycle,
      }));
      if (!requiredPublicationRefreshFailed && blocksReady) options.onHealthDependenciesComplete?.();
      if (requiredPublicationRefreshFailed || !blocksReady) {
        const reason = requiredPublicationRefreshFailed
          ? "required-source-shadow-refresh-failed"
          : "source-changed-during-dependent-refresh";
        requiredPublicationRefreshFailed = true;
        modelPublicationStatus = "stale";
        logEvent("warn", "active_energy_publication_blocked_by_dependency_refresh", {
          reason,
        });
      } else {
        healthBlocksClearedForPublication = true;
        // Another source may still have an unresolved durable fence. The
        // Health dependencies are now refreshed and its exact fence is safe
        // to clear; let the remaining source retry the shared candidate.
        if (await healthPublicationLifecycle.hasUnifiedPublicationBlocks(profileId)
            || isTrainingRefreshPending(await readTrainingRefreshVisibilityFence(prisma, profileId))) {
          modelPublicationStatus = "stale";
        } else {
          // Health never publishes Active Energy inline. Its dependency
          // evidence is already queued in Training's durable refresh (above),
          // and the Training worker republishes on the daily slot or a manual
          // recalculation. Until then the shared candidate stays stale.
          // A sync that changed no weight, strength, or workout input leaves
          // the shared model as it was; any changed input is stale until the
          // Training worker applies its durable evidence.
          const anyEnergyInputChanged = chronologicalDates.some((day) => day.weightSourceChanged === true
            || (day.affectedWorkoutIds?.length ?? 0) > 0
            || (day.affectedStrengthSessionIds?.length ?? 0) > 0);
          // A prior write may have left the shared production candidate stale and
          // unpublished; an unchanged sync cannot report it current in that case.
          const sharedProductionStale = await prisma.physiologyV7Lifecycle.findUnique({
            where: { profileId }, select: { productionStaleFromDate: true },
          });
          modelPublicationStatus = anyEnergyInputChanged || (sharedProductionStale !== null && sharedProductionStale.productionStaleFromDate !== null)
            ? "stale" : "current";
          logEvent("info", "active_energy_publication_deferred_to_refresh_worker", {
            stage: "health-active-energy-publication",
          });
        }
      }
    } catch (error) {
      modelPublicationStatus = "stale";
      logEvent("warn", "active_energy_publication_failed", {
        stage: "health-active-energy-publication",
        ...errorDiagnosticFields(error),
      });
      let anotherBlockRemains: boolean | null = null;
      try {
        anotherBlockRemains = await healthPublicationLifecycle.hasUnifiedPublicationBlocks(profileId);
      } catch {
        // An unreadable aggregate state does not prove another source owns a
        // retry handle. Restore this batch's exact date fences conservatively.
      }
      if (healthBlocksClearedForPublication && healthPublicationFence !== null
          && !healthBlockRestoreAttempted && anotherBlockRemains !== true) {
        try {
          healthBlockRestoreAttempted = true;
          await restoreHealthUnifiedPublicationBlocksV1({
            profileId,
            dates: chronologicalDates.map(({ date }) => date),
            tokens: healthBlockTokens,
            expectedFence: healthPublicationFence,
            lifecycle: healthPublicationLifecycle,
          });
        } catch (restoreError) {
          logEvent("error", "health_publication_retry_fence_restore_failed", {
            stage: "health-publication-retry-fence-restore",
            ...errorDiagnosticFields(restoreError),
          });
        }
      }
    }
  }

  const retentionCutoffDate = healthRetentionCutoffDate(referenceDate.date);
  let prunedDays = 0;
  let prunedSnapshots = 0;
  try {
    // Retention is a no-op for durable canonical sources (including snapshots).
    const pruned = options.skipRetention
      ? { cutoffDate: retentionCutoffDate, deletedDays: 0, deletedSnapshots: 0 }
      : await stageTimer.run("retention", () => repository.pruneOlderThan(retentionCutoffDate));
    prunedDays = pruned.deletedDays;
    prunedSnapshots = pruned.deletedSnapshots;
    if (prunedDays > 0 || prunedSnapshots > 0) {
      logEvent("info", "health_sync_retention_pruned", {
        retentionCutoffDate,
        prunedDays,
        prunedSnapshots,
        referenceDate: referenceDate.date,
      });
    }
  } catch (error) {
    logEvent("warn", "health_sync_retention_prune_failed", {
      retentionCutoffDate,
      referenceDate: referenceDate.date,
      errorType: errorKind(error),
    });
  }

  stageTimer.report();

  return {
    status: "ok",
    modelPublicationStatus,
    received: dates.length,
    created,
    updated: dates.length - created,
    dates: dates.map(({ date, action }) => ({ date, action })),
    retentionCutoffDate,
    prunedDays,
    prunedSnapshots,
  };
}
