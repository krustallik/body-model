import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { canonicalizeWorkoutType } from "@/model/activity/workout-energy";
import { canonicalizeWorkoutHeartRateEvidenceV7 } from "@/model/activity/workout-heart-rate-v7";
import { canonicalizeWorkoutStepperEvidenceV7 } from "@/model/activity/workout-stepper-v7";
import { instantToLocalDateTime, localDateTimeToInstant } from "@/model/time-zone";
import { replayWeightFilterAsOf } from "@/model/weight-observation-filter";
import { buildQualifiedResistanceTrainingDoseV7 } from "@/model/physiology-v7/qualified-resistance-training-dose-v7";
import type {
  ResistanceTrainingExposureHistorySourceSessionV7,
  ResistanceTrainingExposureHistorySourceWorkoutV7,
} from "@/model/physiology-v7/resistance-training-exposure-history-sources-v7";
import type { PhysiologyDaySourceV7 } from "@/model/physiology-v7/daily-runtime-v7";
import type { PhysiologyRangeSourceBundleV7 } from "@/model/physiology-v7/rebuild-v7";
import { bridgeNutritionGaps, type NutritionGapPolicy } from "./nutrition-gap-bridge";
import { addCalendarDays, enumerateCalendarDates } from "./model-calendar";
import { buildCanonicalStrengthTrainingInputV7 } from "./strength-training-input-v7";
import { TrainingRepository } from "@/modules/training/training.repository";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import { bodyCompositionReferencesAsOf } from "@/modules/body-composition/reference-measurement.adapter";
import { BodyCompositionReferenceMeasurementRepository } from "@/modules/body-composition/reference-measurement.repository";
import { aggregateDiaryNutritionV1, selectNutritionSourceV1 } from "@/modules/nutrition-source/source-selection-v1";
import { readModelWalkingDistanceSettings } from "./health-sync-model-inputs";
import { deviceWornStepperStepsByDate, modelWalkingDistanceKm } from "./walking-distance-model-inputs";

export type LoadPhysiologyV7SourcesInput = {
  profileId: number;
  fromDate: string;
  toDate: string;
  historyFromDate: string;
  timeZone: string;
  nutritionGapPolicy?: NutritionGapPolicy;
};

export interface PhysiologyV7RangeSourceLoader {
  loadRangeSources(input: LoadPhysiologyV7SourcesInput): Promise<PhysiologyRangeSourceBundleV7>;
}

function decimal(value: { toNumber(): number } | null): number | null {
  return value?.toNumber() ?? null;
}

export class PhysiologyV7RuntimeRepository implements PhysiologyV7RangeSourceLoader {
  constructor(private readonly client: PrismaClient = prisma) {}

  async loadRangeSources(input: LoadPhysiologyV7SourcesInput): Promise<PhysiologyRangeSourceBundleV7> {
    const dates = enumerateCalendarDates(input.fromDate, input.toDate);
    if (dates.length === 0) throw new RangeError("v7 rebuild date range must be nonempty");
    if (input.historyFromDate > input.fromDate) {
      throw new RangeError("historyFromDate must not follow fromDate");
    }
    const historyDates = enumerateCalendarDates(input.historyFromDate, input.toDate);
    const rangeStart = localDateTimeToInstant(input.historyFromDate, "00:00", input.timeZone);
    const rangeEnd = localDateTimeToInstant(addCalendarDays(input.toDate, 1), "00:00", input.timeZone);
    const distanceSettings = await readModelWalkingDistanceSettings(this.client, input.profileId);
    const syncPreferences = distanceSettings.preferences;
    const [dailyRows, snapshotRows, activityIntervalRows, workoutRows, heartRateRows, restingRows, sleepRows, sessionIds,
      bodyCompositionReferenceRows, nutritionProfile, diaryNutritionRows] = await Promise.all([
      this.client.dailyHealthData.findMany({
        where: { profileId: input.profileId, date: { gte: input.historyFromDate, lte: input.toDate } },
        orderBy: { date: "asc" },
        select: {
          id: true,
          date: true,
          weightKg: true,
          bodyFatPercent: true,
          caloriesKcal: true,
          proteinG: true,
          fatG: true,
          carbsG: true,
          steps: true,
          walkingDistanceKm: true,
          workoutFeedObserved: true,
        },
      }),
      this.client.healthSyncSnapshot.findMany({
        where: { profileId: input.profileId, date: { gte: input.historyFromDate, lte: input.toDate } },
        orderBy: [{ date: "asc" }, { receivedAt: "asc" }, { id: "asc" }],
        select: { id: true, date: true, receivedAt: true, syncedAt: true, steps: true, weightKg: true },
      }),
      this.client.healthActivityInterval.findMany({
        where: {
          profileId: input.profileId,
          metric: "steps",
          startAt: { lt: rangeEnd },
          endAt: { gt: rangeStart },
        },
        orderBy: [{ startAt: "asc" }, { id: "asc" }],
        select: { id: true, startAt: true, endAt: true, value: true },
      }),
      this.client.workout.findMany({
        where: { profileId: input.profileId, hiddenFromHistory: false, dailyHealthData: { date: { gte: input.historyFromDate, lte: input.toDate } } },
        orderBy: [{ dailyHealthData: { date: "asc" } }, { startAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          externalId: true,
          type: true,
          startAt: true,
          endAt: true,
          durationMinutes: true,
          activeEnergyKcal: true,
          manualStepCount: true,
          manualDeviceWorn: true,
          dailyHealthData: { select: { date: true } },
          matchedDiarySession: { select: { id: true } },
        },
      }),
      this.client.heartRateSample.findMany({
        where: { profileId: input.profileId, timestamp: { gte: rangeStart, lt: rangeEnd } },
        orderBy: [{ timestamp: "asc" }, { id: "asc" }],
        select: { date: true, timestamp: true, bpm: true, source: true },
      }),
      syncPreferences.restingHeartRate ? this.client.restingHeartRateSample.findMany({
        where: { profileId: input.profileId, timestamp: { gte: rangeStart, lt: rangeEnd } },
        orderBy: [{ timestamp: "asc" }, { id: "asc" }],
        select: { date: true },
      }) : Promise.resolve([] as Array<{ date: string }>),
      syncPreferences.sleepDuration ? this.client.sleepSegment.findMany({
        where: { profileId: input.profileId, endAt: { gt: rangeStart, lte: rangeEnd } },
        orderBy: [{ endAt: "asc" }, { id: "asc" }],
        select: { endAt: true },
      }) : Promise.resolve([] as Array<{ endAt: Date }>),
      this.client.strengthDiarySession.findMany({
        where: {
          profileId: input.profileId,
          status: "COMPLETED",
          OR: [
            { matchedWorkout: { dailyHealthData: { date: { gte: input.historyFromDate, lte: input.toDate } } } },
            {
              matchedWorkoutId: null,
              webStartedAt: { gte: rangeStart, lt: rangeEnd },
            },
          ],
        },
        orderBy: [{ id: "asc" }],
        select: { id: true },
      }),
      new BodyCompositionReferenceMeasurementRepository(this.client).list(input.profileId, {
        measuredOnThrough: input.toDate,
        enteredBefore: rangeEnd.toISOString(),
      }),
      (this.client as unknown as { profile?: { findUnique?: (args: unknown) => Promise<{ calorieSourcePriority: string } | null> } }).profile?.findUnique?.({
        where: { id: input.profileId }, select: { calorieSourcePriority: true },
      }) ?? Promise.resolve(null),
      (this.client as unknown as { calorieDiaryEntry?: { findMany?: (args: unknown) => Promise<Array<{ date: string; amount: number; caloriesKcalPer100: number | null; proteinGPer100: number | null; fatGPer100: number | null; carbsGPer100: number | null }>> } }).calorieDiaryEntry?.findMany?.({
        where: { profileId: input.profileId, date: { gte: input.historyFromDate, lte: input.toDate } },
        select: { date: true, amount: true, caloriesKcalPer100: true, proteinGPer100: true, fatGPer100: true, carbsGPer100: true },
      }) ?? Promise.resolve([]),
    ]);

    const dailyByDate = new Map(dailyRows.map((row) => [row.date, row] as const));
    const diaryNutritionByDate = aggregateDiaryNutritionV1(diaryNutritionRows);
    const calorieSourcePriority = nutritionProfile?.calorieSourcePriority === "diary" ? "diary" : "phone";
    const wornStepperSteps = deviceWornStepperStepsByDate(workoutRows);
    const weightSnapshotInputs = snapshotRows.map((row) => ({
      id: row.id,
      date: row.date,
      weightKg: row.weightKg,
      receivedAt: row.receivedAt,
    }));
    const snapshotsByDate = new Map<string, typeof snapshotRows>();
    for (const row of snapshotRows) {
      const values = snapshotsByDate.get(row.date) ?? [];
      values.push(row);
      snapshotsByDate.set(row.date, values);
    }
    const workoutsByDate = new Map<string, typeof workoutRows>();
    const workoutLocalDate = new Map<number, string>();
    for (const row of workoutRows) {
      const date = row.dailyHealthData.date;
      workoutLocalDate.set(row.id, date);
      const values = workoutsByDate.get(date) ?? [];
      values.push(row);
      workoutsByDate.set(date, values);
    }
    const hrByDate = new Map<string, typeof heartRateRows>();
    for (const row of heartRateRows) {
      const values = hrByDate.get(row.date) ?? [];
      values.push(row);
      hrByDate.set(row.date, values);
    }
    const restingCount = new Map<string, number>();
    for (const row of restingRows) restingCount.set(row.date, (restingCount.get(row.date) ?? 0) + 1);
    const sleepCount = new Map<string, number>();
    for (const row of sleepRows) {
      const date = instantToLocalDateTime(row.endAt, input.timeZone).date;
      sleepCount.set(date, (sleepCount.get(date) ?? 0) + 1);
    }

    const selectedNutritionByDate = new Map(dates.map((date) => {
      const phone = dailyByDate.get(date);
      return [date, selectNutritionSourceV1({
        phone: { caloriesKcal: phone?.caloriesKcal ?? null, proteinG: phone?.proteinG ?? null, fatG: phone?.fatG ?? null, carbsG: phone?.carbsG ?? null },
        diary: diaryNutritionByDate.get(date) ?? null,
        priority: calorieSourcePriority,
      })] as const;
    }));
    const nutrition = bridgeNutritionGaps({
      days: dates.map((date) => {
        const selected = selectedNutritionByDate.get(date)!.values;
        return {
          date,
          caloriesKcal: selected.caloriesKcal,
          proteinG: selected.proteinG,
          fatG: selected.fatG,
          carbsG: selected.carbsG,
        };
      }),
      policy: input.nutritionGapPolicy,
    });
    const nutritionByDate = new Map(nutrition.map((day) => [day.date, day] as const));

    const daySources: PhysiologyDaySourceV7[] = dates.map((date) => {
      const daily = dailyByDate.get(date);
      const inputAsOf = localDateTimeToInstant(addCalendarDays(date, 1), "00:00", input.timeZone);
      const bodyCompositionReferences = bodyCompositionReferencesAsOf(bodyCompositionReferenceRows, {
        measuredOnThrough: date,
        enteredBefore: inputAsOf.toISOString(),
      });
      const weightReplay = replayWeightFilterAsOf({
        rows: weightSnapshotInputs,
        originDate: date,
        inputAsOf,
      });
      const weightSnapshot = weightReplay.observations.find((row) => row.date === date);
      const weightFilterAsOf = weightReplay.stateAtOriginDate === null
        ? null
        : {
          state: weightReplay.stateAtOriginDate,
          inputAsOf: inputAsOf.toISOString(),
          observationCount: weightReplay.observationCount,
          latestObservationDate: weightReplay.latestObservationDate!,
          sourceFingerprint: stableSha256(weightReplay.observations.map(({ id, date: observedDate, weightKg, receivedAt }) => ({
            id: id ?? null,
            date: observedDate,
            weightKg,
            receivedAt,
          }))),
        };
      const dayWorkouts = workoutsByDate.get(date) ?? [];
      const dayHr = hrByDate.get(date) ?? [];
      const stepSnapshots = (snapshotsByDate.get(date) ?? []).map((snapshot) => ({
        id: snapshot.id,
        receivedAt: snapshot.receivedAt.toISOString(),
        syncedAt: snapshot.syncedAt?.toISOString() ?? null,
        steps: snapshot.steps,
      }));
      const canonicalWorkouts = dayWorkouts.map((workout) => {
        const canonical = canonicalizeWorkoutType(workout.type);
        const heartRate = canonicalizeWorkoutHeartRateEvidenceV7({
          workoutInterval: {
            startAt: workout.startAt.toISOString(),
            endAt: workout.endAt.toISOString(),
          },
          heartRate: {
            availability: "loaded" as const,
            samples: dayHr.map((sample) => ({
              timestamp: sample.timestamp.toISOString(),
              bpm: sample.bpm,
              provenance: { provider: sample.source, device: null },
            })),
          },
        });
        const workoutEnergy = {
          workoutId: workout.id,
          canonicalWorkoutType: canonical.canonicalType,
          startAt: workout.startAt.toISOString(),
          endAt: workout.endAt.toISOString(),
          durationMinutes: workout.durationMinutes,
          deviceEnergy: workout.activeEnergyKcal === null
            ? { availability: "unavailable" as const, availabilityReason: "no-device-active-energy" as const }
            : {
              availability: "available" as const,
              sourceValueStatus: "observed" as const,
              valueKcal: workout.activeEnergyKcal,
              semantics: "active" as const,
              provenance: "device-estimate" as const,
            },
          heartRate,
        };
        return {
          raw: workout,
          stepper: canonicalizeWorkoutStepperEvidenceV7({
            workoutEnergy,
            snapshots: stepSnapshots,
            stepIntervals: activityIntervalRows
              .filter((sample) => sample.startAt < workout.endAt && sample.endAt > workout.startAt)
              .map((sample) => ({
                id: sample.id,
                startAt: sample.startAt.toISOString(),
                endAt: sample.endAt.toISOString(),
                stepCount: sample.value.toNumber(),
              })),
          }),
        };
      });
      const bridged = nutritionByDate.get(date)!;
      return {
        date,
        observedWeightKg: daily?.weightKg ?? null,
        weightFilterObservation: weightSnapshot === undefined ? null : {
          snapshotId: weightSnapshot.id!,
          weightKg: weightSnapshot.weightKg,
          receivedAt: new Date(weightSnapshot.receivedAt).toISOString(),
        },
        weightFilterAsOf,
        observedBodyFatPercent: decimal(daily?.bodyFatPercent ?? null),
        ...(bodyCompositionReferences.length === 0 ? {} : { bodyCompositionReferences }),
        nutrition: {
          caloriesKcal: bridged.caloriesKcal,
          proteinG: bridged.proteinG,
          fatG: bridged.fatG,
          carbsG: bridged.carbsG,
          provenance: bridged.provenance,
          sourceSelection: {
            source: selectedNutritionByDate.get(date)!.source,
            revision: selectedNutritionByDate.get(date)!.revision,
          },
        },
        workoutFeedObserved: daily?.workoutFeedObserved ?? null,
        steps: daily?.steps ?? null,
        walkingRunningDistanceKm: modelWalkingDistanceKm({
          measuredKm: decimal(daily?.walkingDistanceKm ?? null),
          steps: daily?.steps ?? null,
          deviceWornStepperSteps: wornStepperSteps.get(date) ?? 0,
          settings: distanceSettings,
        }),
        workouts: canonicalWorkouts.map(({ raw }) => ({
          workoutId: raw.id,
          type: raw.type,
          startAt: raw.startAt.toISOString(),
          endAt: raw.endAt.toISOString(),
          durationMinutes: raw.durationMinutes,
          activeEnergyKcal: raw.activeEnergyKcal,
        })),
        stepperWorkouts: canonicalWorkouts
          .map(({ stepper }) => stepper)
          .filter(({ workoutEnergy }) => workoutEnergy.canonicalWorkoutType === "Stair Climbing"),
        context: {
          heartRateSampleCount: dayHr.length,
          restingHeartRateSampleCount: restingCount.get(date) ?? 0,
          sleepSegmentCount: sleepCount.get(date) ?? 0,
        },
      };
    });

    const trainingRepository = new TrainingRepository(this.client);
    const sessions: ResistanceTrainingExposureHistorySourceSessionV7[] = [];
    for (const { id } of sessionIds) {
      const session = await trainingRepository.getSession(id, input.profileId);
      if (!session) continue;
      const localDate = session.matchedWorkout === null
        ? session.webStartedAt === null
          ? null
          : instantToLocalDateTime(new Date(session.webStartedAt), input.timeZone).date
        : workoutLocalDate.get(session.matchedWorkout.id) ?? null;
      if (localDate === null || localDate < input.historyFromDate || localDate > input.toDate) continue;
      const intervalHr = session.matchedWorkout === null
        ? null
        : heartRateRows.filter((sample) => (
          sample.timestamp >= new Date(session.matchedWorkout!.startAt)
          && sample.timestamp <= new Date(session.matchedWorkout!.endAt)
        )).map((sample) => ({
          timestamp: sample.timestamp.toISOString(),
          bpm: sample.bpm,
          source: sample.source,
        }));
      const canonical = buildCanonicalStrengthTrainingInputV7({
        session,
        heartRateSamples: intervalHr,
      });
      sessions.push({
        localDate,
        strengthDiarySessionId: session.id,
        sessionRevision: session.revision,
        occurrenceStartAt: session.matchedWorkout?.startAt ?? session.webStartedAt,
        matchedWorkoutId: session.matchedWorkout?.id ?? null,
        program: canonical.program,
        dose: buildQualifiedResistanceTrainingDoseV7(canonical),
      });
    }

    const strengthWorkouts: ResistanceTrainingExposureHistorySourceWorkoutV7[] = workoutRows.map((workout) => ({
      workoutId: workout.id,
      localDate: workout.dailyHealthData.date,
      type: workout.type,
      matchedStrengthDiarySessionId: workout.matchedDiarySession?.id ?? null,
    }));
    return {
      days: daySources,
      exposure: {
        historyFromDate: input.historyFromDate,
        days: historyDates.map((date) => ({
          date,
          workoutFeedObserved: dailyByDate.get(date)?.workoutFeedObserved ?? null,
        })),
        strengthWorkouts,
        sessions,
      },
    };
  }
}

export const physiologyV7RuntimeRepository = new PhysiologyV7RuntimeRepository();
