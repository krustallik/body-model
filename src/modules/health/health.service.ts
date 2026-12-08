import { healthRetentionCutoffDate } from "./health-retention";
import { PrismaHealthSyncRepository, type HealthSyncRepository } from "./health.repository";
import type { HealthSyncRequest, HealthSyncResult } from "./health.types";
import type { TimestampedHealthMetricSample } from "./normalize-shortcut-range-payload";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { errorDiagnosticFields, errorKind, logEvent } from "@/lib/logger";
import { trainingService } from "@/modules/training/training.service";
import {
  recordExperimentalStepperActiveEnergyShadowsForMassWindow,
  recordExperimentalStepperActiveEnergyShadowsForWorkouts,
} from "@/modules/profile/experimental-stepper-active-energy-shadow.service";
import {
  enqueueHealthStrengthRefreshForTraining,
  recordExperimentalStrengthShadowsForChangedInputs,
} from "@/modules/training/training.service";
import { recordExperimentalStepperGlycogenDemandShadowsForLocalDate } from "@/modules/profile/experimental-stepper-glycogen-demand-shadow.service";
import { recordExperimentalGlycogenStateShadow } from "@/modules/model-episodes/experimental-glycogen-state-shadow.service";
import { recordExperimentalLocalHypertrophyResponseShadow } from "@/modules/model-episodes/experimental-local-hypertrophy-response-shadow.service";
import { rebuildAuthoritativeRelativeMuscleTrajectory } from "@/modules/model-episodes/experimental-cessation-detraining-shadow.service";
import { recordExperimentalFfmRetentionShadow } from "@/modules/model-episodes/experimental-ffm-retention-shadow.service";
import { publishActiveEnergyChangesV1 } from "@/modules/activity/active-energy-publication";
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
      ...(previous?.weightSourceChanged || result.weightSourceChanged ? { weightSourceChanged: true } : {}),
      ...(affectedWorkoutIds.length > 0 ? { affectedWorkoutIds } : {}),
      ...(affectedStrengthSessionIds.length > 0 ? { affectedStrengthSessionIds } : {}),
      ...(affectedStrengthSessionEventInstants.length > 0 ? { affectedStrengthSessionEventInstants } : {}),
    });
  }
  const chronologicalDates = [...datesByCalendarDay.values()]
    .sort((left, right) => left.date.localeCompare(right.date));
  const referenceDate = chronologicalDates[chronologicalDates.length - 1]!;
  const created = dates.filter((result) => result.action === "created").length;
  // Unified consumes persisted production and child-shadow rows.  If any
  // refresh in this publication chain fails, leave the already-invalidated
  // generation stale instead of publishing a candidate over old child state.
  let requiredPublicationRefreshFailed = false;
  const failedPublicationDates = new Set<string>();
  let modelPublicationStatus: HealthSyncResult["modelPublicationStatus"] = "not-run";
  if (options.deferDependentRefresh) {
    return {
      status: "ok",
      modelPublicationStatus: chronologicalDates.length > 0 ? "stale" : "not-run",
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
  const activeEnergySessionIds = new Set<number>();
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

  try {
    // Source reconciliation already returns exact changed Workout IDs. Health
    // sync adds only steppers whose selected snapshot bracket or overlapping
    // step intervals changed, including candidates on neighboring dates.
    await stageTimer.run("stepper-active-energy-shadow", () =>
      recordExperimentalStepperActiveEnergyShadowsForWorkouts({
        workoutIds: [...dateActiveEnergyWorkoutIds], profileId,
      }));
  } catch (error) {
    markRequiredFailure(date.date);
    logEvent("warn", "experimental_stepper_active_energy_shadow_failed", {
      stage: "stepper-active-energy-shadow",
      ...errorDiagnosticFields(error),
    });
  }

  }

  if (isPersistentRepository && trainingRefreshPending) {
    // Training's durable generation owns strength Active Energy and the full
    // downstream suffix rebuild. Letting Health write this shared candidate
    // while the Training lease is pending would either violate that fence or
    // keep Health retrying on the Training worker guard. Its generation gate
    // keeps readers stale until the Training worker republishes the suffix.
    logEvent("info", "health_strength_active_energy_refresh_deferred", {
      stage: "strength-active-energy-shadow-refresh",
      reason: "training-refresh-pending",
    });
    const weightChangedDates = chronologicalDates.filter(({ weightSourceChanged }) => weightSourceChanged === true);
    const affectedStrengthSessionIds = [...new Set(chronologicalDates.flatMap(({ affectedStrengthSessionIds }) => affectedStrengthSessionIds ?? []))];
    const affectedStrengthSessionEventInstants = [...new Set(chronologicalDates.flatMap(({ affectedStrengthSessionEventInstants }) => affectedStrengthSessionEventInstants ?? []))];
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
  } else if (isPersistentRepository) {
    const weightChangedDates = chronologicalDates.filter(({ weightSourceChanged }) => weightSourceChanged === true);
    const affectedStrengthSessionIds = [...new Set(chronologicalDates.flatMap(({ affectedStrengthSessionIds }) => affectedStrengthSessionIds ?? []))];
    try {
      const refreshedSessionIds = weightChangedDates.length === 0 && affectedStrengthSessionIds.length === 0 ? [] : await stageTimer.run("strength-active-energy-shadow", () =>
        recordExperimentalStrengthShadowsForChangedInputs({ dates: weightChangedDates, sessionIds: affectedStrengthSessionIds, profileId }));
      for (const sessionId of refreshedSessionIds) activeEnergySessionIds.add(sessionId);
    } catch (error) {
      for (const date of chronologicalDates) markRequiredFailure(date.date);
      logEvent("warn", "experimental_strength_active_energy_refresh_failed", {
        stage: "strength-active-energy-shadow-refresh",
        ...errorDiagnosticFields(error),
      });
    }
  }

  for (const date of chronologicalDates) {
  if (!isPersistentRepository) continue;

  try {
    // Shadow-only MS100 stepper glycogen demand; never feeds TDEE/forecast.
    await stageTimer.run("stepper-glycogen-demand-shadow", () =>
      recordExperimentalStepperGlycogenDemandShadowsForLocalDate({ date: date.date, profileId }));
  } catch (error) {
    markRequiredFailure(date.date);
    logEvent("warn", "experimental_stepper_glycogen_demand_shadow_failed", {
      stage: "stepper-glycogen-demand-shadow",
      ...errorDiagnosticFields(error),
    });
  }

  try {
    // Shadow-only FFM/slow-nonfat retention; never feeds TDEE/forecast/Hall mean.
    await stageTimer.run("ffm-retention-shadow", () => recordExperimentalFfmRetentionShadow({ date: date.date, profileId }));
  } catch (error) {
    logEvent("warn", "experimental_ffm_retention_shadow_failed", {
      stage: "ffm-retention-shadow",
      ...errorDiagnosticFields(error),
    });
  }

  try {
    // Shadow-only weekly local hypertrophy response; never feeds TDEE/forecast.
    await stageTimer.run("local-hypertrophy-response-shadow", () =>
      recordExperimentalLocalHypertrophyResponseShadow({ date: date.date, profileId }));
  } catch (error) {
    logEvent("warn", "experimental_local_hypertrophy_response_shadow_failed", {
      stage: "local-hypertrophy-response-shadow",
      ...errorDiagnosticFields(error),
    });
  }
  }

  // Glycogen is a stateful suffix. All same-batch source shadows above must be
  // written before one chronological replay; replaying after each day would be
  // redundant and makes a 30-day historical batch quadratic.
  if (healthPublicationLifecycle !== null && chronologicalDates.length > 0) {
    try {
      await stageTimer.run("glycogen-state-suffix-rebuild", () =>
        recordExperimentalGlycogenStateShadow({ date: chronologicalDates[0]!.date, profileId }));
    } catch (error) {
      markRequiredFailure(chronologicalDates[0]!.date);
      logEvent("warn", "experimental_glycogen_state_shadow_failed", {
        stage: "glycogen-state-shadow-rebuild",
        ...errorDiagnosticFields(error),
      });
    }
  }

  // A health backfill can change exposure/coverage on an earlier date. Replay
  // the episode-local Relative Muscle trajectory once after the full batch.
  if (healthPublicationLifecycle !== null && chronologicalDates.length > 0) {
    try {
      await stageTimer.run("relative-muscle-suffix-rebuild", () =>
        rebuildAuthoritativeRelativeMuscleTrajectory({ fromDate: chronologicalDates[0]!.date, profileId }));
    } catch (error) {
      markRequiredFailure(chronologicalDates[0]!.date);
      logEvent("warn", "experimental_authoritative_muscle_suffix_rebuild_failed", {
        stage: "relative-muscle-suffix-rebuild",
        ...errorDiagnosticFields(error),
      });
    }
  }

  if (healthPublicationLifecycle !== null && chronologicalDates.length > 0) {
    let healthBlocksClearedForPublication = false;
    let healthBlockRestoreAttempted = false;
    let healthPublicationFence: { invalidationGeneration: number; updatedAt: string } | null = null;
    try {
      const weightChangedDates = chronologicalDates.filter(({ weightSourceChanged }) => weightSourceChanged === true);
      const measurementDates = options.measurementDates ?? weightChangedDates.map(({ date }) => date);
      const changedWeightDateSet = new Set(weightChangedDates.map(({ date }) => date));
      const measurementInstants = options.measurementInstants ?? [...changedWeightDateSet]
        .flatMap((date) => metricSamplesByDate?.get(date) ?? [])
        .filter((sample) => sample.metric === "weight-kg")
        .map((sample) => new Date(sample.timestamp))
        .filter((instant) => Number.isFinite(instant.getTime()));
      const refreshedWorkoutIds = measurementDates.length === 0 && measurementInstants.length === 0 ? [] : await stageTimer.run("stepper-mass-window-refresh", () =>
        recordExperimentalStepperActiveEnergyShadowsForMassWindow({ measurementDates, measurementInstants, profileId }));
      for (const workoutId of refreshedWorkoutIds) activeEnergyWorkoutIds.add(workoutId);
    } catch (error) {
      markRequiredFailure(chronologicalDates[0]!.date);
      logEvent("warn", "experimental_stepper_mass_window_refresh_failed", {
        stage: "stepper-mass-window-refresh",
        ...errorDiagnosticFields(error),
      });
    }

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
          // Publish only after all batch mutations, reconciliation, and
          // candidate refreshes; source transactions left the old generation
          // stale before this attempt.
          healthPublicationFence = await healthPublicationLifecycle.readUnifiedPublicationFence(profileId);
          if (healthPublicationFence === null) throw new Error("Health publication lifecycle is unavailable.");
          // The deferred Health queue persists dates, not affected candidate
          // IDs. Keep its conservative recovery materialization until that
          // evidence exists; ordinary sync requests carry exact IDs above.
          const activeEnergyCandidateScope = options.persistedDates === undefined
            ? {
              strengthSessionIds: [...activeEnergySessionIds].sort((left, right) => left - right),
              workoutIds: [...activeEnergyWorkoutIds].sort((left, right) => left - right),
            }
            : undefined;
          const published = await stageTimer.run("active-energy-publication", () => publishActiveEnergyChangesV1({
            profileId,
            reuseCurrentProduction: true,
            ...(activeEnergyCandidateScope === undefined ? {} : { activeEnergyCandidateScope }),
            ...(options.publicationNow === undefined ? {} : { now: options.publicationNow }),
            onLifecycleFenceChanged: (fence) => { healthPublicationFence = fence; },
          }));
          modelPublicationStatus = published ? "current" : "stale";
          if (!published && !await healthPublicationLifecycle.hasUnifiedPublicationBlocks(profileId)) {
            healthBlockRestoreAttempted = true;
            await restoreHealthUnifiedPublicationBlocksV1({
              profileId,
              dates: chronologicalDates.map(({ date }) => date),
              tokens: healthBlockTokens,
              expectedFence: healthPublicationFence,
              lifecycle: healthPublicationLifecycle,
            });
          }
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
