import { prisma } from "@/lib/db/prisma";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { readHeartRateEnabled } from "@/modules/profile/heart-rate-enabled";
import {
  estimateExperimentalStepperGlycogenDemandV1,
  EXPERIMENTAL_STEPPER_GLYCOGEN_DEMAND_V1_REVISION,
  experimentalStepperGlycogenDemandV1Fingerprint,
} from "@/model/physiology-v7/experimental-stepper-glycogen-demand-v1";
import { estimateExperimentalStepperActiveEnergyV1 } from "@/model/activity/experimental-stepper-active-energy-v1";
import { canonicalizeWorkoutType } from "@/model/activity/workout-energy";
import type { WorkoutEnergyEvidenceV7 } from "@/model/activity/workout-energy-v7";
import { canonicalizeWorkoutHeartRateEvidenceV7 } from "@/model/activity/workout-heart-rate-v7";
import {
  FIXED_STEPPER_EQUIPMENT_V7,
} from "@/model/activity/personal-stepper-reference-v7";
import { canonicalizeWorkoutStepperEvidenceV7 } from "@/model/activity/workout-stepper-v7";
import { persistUnifiedShadowCandidateV1, readUnifiedSourceFenceV1 } from "@/modules/model-episodes/physiology-v7-persistence.repository";

/**
 * Isolated experimental/shadow output for MS100 stepper glycogen demand.
 * Never an input to TDEE, production physiology, forecast, or GREEN contracts.
 */
export async function recordExperimentalStepperGlycogenDemandShadow(input: {
  workoutId: number;
  profileId: number;
}): Promise<void> {
  const profileId = requireProfileId(input.profileId);
  const sourceFence = await readUnifiedSourceFenceV1(prisma, profileId);
  const workout = await prisma.workout.findUnique({
    where: { profileId_id: { profileId, id: input.workoutId }, hiddenFromHistory: false },
    select: {
      id: true,
      type: true,
      startAt: true,
      endAt: true,
      durationMinutes: true,
      activeEnergyKcal: true,
      dailyHealthData: { select: { weightKg: true } },
    },
  });
  if (workout === null) return;

  const canonical = canonicalizeWorkoutType(workout.type);
  if (canonical.classification !== "stair-climbing" || canonical.canonicalType === null) return;

  const [snapshots, stepIntervals, heartRateSamples] = await Promise.all([
    prisma.healthSyncSnapshot.findMany({
      where: { profileId },
      select: { id: true, receivedAt: true, syncedAt: true, steps: true },
    }),
    prisma.healthActivityInterval.findMany({
      where: {
        profileId,
        metric: "steps",
        startAt: { lt: workout.endAt },
        endAt: { gt: workout.startAt },
      },
      select: { id: true, startAt: true, endAt: true, value: true },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
    }),
    readHeartRateEnabled(prisma, profileId).then((enabled) => enabled
      ? prisma.heartRateSample.findMany({
      where: {
        profileId,
        timestamp: { gte: workout.startAt, lte: workout.endAt },
      },
      select: { timestamp: true, bpm: true, source: true },
      orderBy: { timestamp: "asc" },
    })
      : []),
  ]);

  const startAt = workout.startAt.toISOString();
  const endAt = workout.endAt.toISOString();
  const heartRate = canonicalizeWorkoutHeartRateEvidenceV7({
    workoutInterval: { startAt, endAt },
    heartRate: heartRateSamples.length === 0
      ? { availability: "unavailable" }
      : {
        availability: "loaded",
        samples: heartRateSamples.map((sample) => ({
          timestamp: sample.timestamp.toISOString(),
          bpm: sample.bpm,
          provenance: { provider: sample.source, device: null },
        })),
      },
  });
  const workoutEnergy: WorkoutEnergyEvidenceV7 = {
    workoutId: workout.id,
    canonicalWorkoutType: canonical.canonicalType,
    startAt,
    endAt,
    durationMinutes: workout.durationMinutes,
    deviceEnergy: workout.activeEnergyKcal === null
      ? { availability: "unavailable", availabilityReason: "no-device-active-energy" }
      : {
        availability: "available",
        sourceValueStatus: "observed",
        valueKcal: workout.activeEnergyKcal,
        semantics: "active",
        provenance: "device-estimate",
      },
    heartRate,
  };
  const evidence = canonicalizeWorkoutStepperEvidenceV7({
    workoutEnergy,
    snapshots: snapshots.map((snapshot) => ({
      id: snapshot.id,
      receivedAt: snapshot.receivedAt.toISOString(),
      syncedAt: snapshot.syncedAt?.toISOString() ?? null,
      steps: snapshot.steps,
    })),
    stepIntervals: stepIntervals.map((interval) => ({
      id: interval.id,
      startAt: interval.startAt.toISOString(),
      endAt: interval.endAt.toISOString(),
      stepCount: interval.value.toNumber(),
    })),
  });
  const equipment = FIXED_STEPPER_EQUIPMENT_V7;
  const bodyMassKg = workout.dailyHealthData.weightKg ?? null;
  const energyEstimate = estimateExperimentalStepperActiveEnergyV1({
    workout: evidence,
    bodyMassKg,
    equipment,
  });
  const ignoredActiveEnergyKcal = energyEstimate.availability === "available"
    ? energyEstimate.estimatedActiveKcal
    : workout.activeEnergyKcal;
  const result = estimateExperimentalStepperGlycogenDemandV1({
    workout: evidence,
    bodyMassKg,
    equipment,
    // The authoritative daily relative-debt trajectory applies the one shared
    // cap. A workout-level shadow must not read a newer production glycogen
    // row or independently consume the same headroom.
    availableGlycogenKg: null,
    activeEnergyKcal: ignoredActiveEnergyKcal,
  });
  const sourceFingerprint = experimentalStepperGlycogenDemandV1Fingerprint(result);
  await persistUnifiedShadowCandidateV1({
    client: prisma,
    profileId,
    expectedFence: sourceFence,
    persist: async (tx) => {
      const current = await tx.workout.findFirst({
        where: { id: workout.id, profileId, hiddenFromHistory: false },
        select: { id: true, type: true, startAt: true, endAt: true, durationMinutes: true, activeEnergyKcal: true, dailyHealthData: { select: { weightKg: true } } },
      });
      if (!current || current.startAt.toISOString() !== startAt || current.endAt.toISOString() !== endAt
          || current.type !== workout.type || current.durationMinutes !== workout.durationMinutes
          || current.activeEnergyKcal !== workout.activeEnergyKcal) {
        throw new Error("stepper glycogen candidate sources changed before persistence");
      }
      const existing = await tx.experimentalStepperGlycogenDemandShadow.findFirst({
        where: { profileId, workoutId: workout.id }, select: { sourceFingerprint: true, modelRevision: true },
      });
      if (existing?.sourceFingerprint === sourceFingerprint
          && existing.modelRevision === EXPERIMENTAL_STEPPER_GLYCOGEN_DEMAND_V1_REVISION) return false;
      await tx.experimentalStepperGlycogenDemandShadow.upsert({
        where: { workoutId: workout.id },
        create: { workoutId: workout.id, profileId, sourceFingerprint, modelRevision: EXPERIMENTAL_STEPPER_GLYCOGEN_DEMAND_V1_REVISION, features: result.features, result },
        update: { sourceFingerprint, modelRevision: EXPERIMENTAL_STEPPER_GLYCOGEN_DEMAND_V1_REVISION, features: result.features, result },
      });
      return true;
    },
  });
}

export async function recordExperimentalStepperGlycogenDemandShadowsForLocalDate(input: {
  date: string;
  profileId: number;
}): Promise<void> {
  const profileId = requireProfileId(input.profileId);
  const workouts = await prisma.workout.findMany({
    where: { profileId, hiddenFromHistory: false, dailyHealthData: { date: input.date } },
    select: { id: true, type: true },
  });
  const stairWorkoutIds = new Set<number>();
  for (const workout of workouts) {
    if (canonicalizeWorkoutType(workout.type).classification !== "stair-climbing") continue;
    stairWorkoutIds.add(workout.id);
    await recordExperimentalStepperGlycogenDemandShadow({ workoutId: workout.id, profileId });
  }

  // A Health correction can keep the same Workout identity while changing its
  // type. Remove the now-inapplicable derived child under the same lifecycle
  // source fence used for shadow writes, so a later glycogen replay cannot
  // treat old stair depletion as current. Hidden workouts are also excluded
  // because the glycogen source loader intentionally ignores them.
  const existingShadows = await prisma.experimentalStepperGlycogenDemandShadow.findMany({
    where: { profileId, workout: { dailyHealthData: { date: input.date } } },
    select: { workoutId: true },
    orderBy: { workoutId: "asc" },
  });
  for (const { workoutId } of existingShadows) {
    if (stairWorkoutIds.has(workoutId)) continue;
    const expectedFence = await readUnifiedSourceFenceV1(prisma, profileId);
    await persistUnifiedShadowCandidateV1({
      client: prisma,
      profileId,
      expectedFence,
      persist: async (tx) => {
        const current = await tx.workout.findFirst({
          where: { profileId, id: workoutId, dailyHealthData: { date: input.date } },
          select: { type: true, hiddenFromHistory: true },
        });
        if (current && !current.hiddenFromHistory
            && canonicalizeWorkoutType(current.type).classification === "stair-climbing") return false;
        const deleted = await tx.experimentalStepperGlycogenDemandShadow.deleteMany({
          where: { workoutId, profileId },
        });
        return deleted.count > 0;
      },
    });
  }
}
