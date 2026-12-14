import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { readHeartRateEnabled } from "@/modules/profile/heart-rate-enabled";
import { buildStepperWorkoutDiagnosticV7, type StepperWorkoutDiagnosticV7 } from "./stepper-workout-diagnostic";

export class StepperWorkoutDiagnosticRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async get(workoutId: number, profileId: number): Promise<StepperWorkoutDiagnosticV7 | null | undefined> {
    const workout = await this.client.workout.findFirst({
      where: { id: workoutId, profileId, hiddenFromHistory: false },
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
    if (workout === null) return undefined;
    const [snapshots, stepIntervals, heartRateSamples] = await Promise.all([
      this.client.healthSyncSnapshot.findMany({
        where: { profileId },
        select: { id: true, receivedAt: true, syncedAt: true, steps: true },
      }),
      this.client.healthActivityInterval.findMany({
        where: {
          profileId,
          metric: "steps",
          startAt: { lt: workout.endAt },
          endAt: { gt: workout.startAt },
        },
        select: { id: true, startAt: true, endAt: true, value: true },
        orderBy: [{ startAt: "asc" }, { id: "asc" }],
      }),
      readHeartRateEnabled(this.client, profileId).then((enabled) => enabled
        ? this.client.heartRateSample.findMany({
          where: { profileId, timestamp: { gte: workout.startAt, lte: workout.endAt } },
          select: { timestamp: true, bpm: true, source: true }, orderBy: { timestamp: "asc" },
        })
        : []),
    ]);
    return buildStepperWorkoutDiagnosticV7({
      workout: {
        ...workout,
        startAt: workout.startAt.toISOString(), endAt: workout.endAt.toISOString(),
      },
      bodyMassKg: workout.dailyHealthData.weightKg,
      snapshots: snapshots.map((snapshot) => ({
        id: snapshot.id, receivedAt: snapshot.receivedAt.toISOString(), syncedAt: snapshot.syncedAt?.toISOString() ?? null, steps: snapshot.steps,
      })),
      stepIntervals: stepIntervals.map((sample) => ({
        id: sample.id,
        startAt: sample.startAt.toISOString(),
        endAt: sample.endAt.toISOString(),
        stepCount: sample.value.toNumber(),
      })),
      heartRateSamples: heartRateSamples.map((sample) => ({
        timestamp: sample.timestamp.toISOString(), bpm: sample.bpm, provenance: { provider: sample.source, device: null },
      })),
    });
  }
}

export const stepperWorkoutDiagnosticRepository = new StepperWorkoutDiagnosticRepository();
