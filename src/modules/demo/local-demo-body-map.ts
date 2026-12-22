import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import {
  buildBodyMapStatsV2,
  type BodyMapPeriodV2,
  type BodyMapStatsResponseV2,
  type BodyMapStatsSessionInputV2,
} from "@/modules/training/body-map-stats-v2";

/**
 * Deterministic synthetic training history for local visual QA (`BODYCAST_DEMO_MODE=1`).
 * Covers external dumbbell/barbell, cable/band, bodyweight + additional load, and
 * band-assisted pull-ups across ~16 weeks; never reads or exposes database records.
 */
export function localDemoBodyMapStatsV2(
  period: BodyMapPeriodV2,
  now = new Date(),
): BodyMapStatsResponseV2 {
  const anchorDate = now.toISOString().slice(0, 10);
  const sessions: BodyMapStatsSessionInputV2[] = [];
  const totalWeeks = 16;

  for (let week = 0; week < totalWeeks; week += 1) {
    const progress = week / (totalWeeks - 1);
    const weekOffset = -(totalWeeks - 1 - week) * 7;

    // Upper push + arms (Monday-like)
    const pushDate = addCalendarDays(anchorDate, weekOffset - 4);
    const pushAt = new Date(`${pushDate}T17:30:00.000Z`);
    const benchKg = Math.round((24 + progress * 8) * 2) / 2;
    const inclineKg = Math.round((18 + progress * 6) * 2) / 2;
    const pressKg = Math.round((14 + progress * 4) * 2) / 2;
    const cableTricepsKg = Math.round(12 + progress * 6);
    sessions.push({
      id: week * 3 + 1,
      entryMode: "LIVE",
      trainingLocalDate: null,
      effectiveAccountingAt: pushAt,
      matchedWorkout: null,
      webStartedAt: pushAt,
      createdAt: pushAt,
      accountingTimeZone: "UTC",
      sessionIntent: "regular",
      sessionLoadAssessment: "NOT_LIGHTER",
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [
        {
          id: week * 30 + 1,
          snapshotExerciseName: "Жим гантелей лежачи на горизонтальній лаві (0°)",
          sortOrder: 1,
          plannedSets: 3,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("flat_dumbbell_bench_press"),
          sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
          sets: [
            { id: week * 300 + 1, setNumber: 1, reps: 10, weightKg: benchKg - 2, bandNominalResistanceKg: null, rir: 3, restBeforeSeconds: null, completedAt: pushAt },
            { id: week * 300 + 2, setNumber: 2, reps: 9, weightKg: benchKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pushAt },
            { id: week * 300 + 3, setNumber: 3, reps: 8, weightKg: benchKg, bandNominalResistanceKg: null, rir: 1, restBeforeSeconds: null, completedAt: pushAt },
          ],
        },
        {
          id: week * 30 + 2,
          snapshotExerciseName: "Жим гантелей на похилій лаві вгору (30°)",
          sortOrder: 2,
          plannedSets: 3,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("incline_dumbbell_press_30deg"),
          sourceExerciseCatalog: { stableKey: "incline_dumbbell_press_30deg" },
          sets: [
            { id: week * 300 + 4, setNumber: 1, reps: 10, weightKg: inclineKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pushAt },
            { id: week * 300 + 5, setNumber: 2, reps: 10, weightKg: inclineKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pushAt },
          ],
        },
        {
          id: week * 30 + 3,
          snapshotExerciseName: "Жим гантелей сидячи",
          sortOrder: 3,
          plannedSets: 2,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("seated_dumbbell_press"),
          sourceExerciseCatalog: { stableKey: "seated_dumbbell_press" },
          sets: [
            { id: week * 300 + 6, setNumber: 1, reps: 10, weightKg: pressKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pushAt },
            { id: week * 300 + 7, setNumber: 2, reps: 9, weightKg: pressKg, bandNominalResistanceKg: null, rir: 1, restBeforeSeconds: null, completedAt: pushAt },
          ],
        },
        {
          id: week * 30 + 4,
          snapshotExerciseName: "Розгинання однієї руки в блоці",
          sortOrder: 4,
          plannedSets: 2,
          plannedRepsMin: 10,
          plannedRepsMax: 15,
          plannedRir: 2,
          resistanceType: "RESISTANCE_BAND",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("one_arm_cable_triceps_extension"),
          sourceExerciseCatalog: { stableKey: "one_arm_cable_triceps_extension" },
          sets: [
            { id: week * 300 + 8, setNumber: 1, reps: 12, weightKg: null, bandNominalResistanceKg: cableTricepsKg, rir: 2, restBeforeSeconds: null, completedAt: pushAt },
            { id: week * 300 + 9, setNumber: 2, reps: 12, weightKg: null, bandNominalResistanceKg: cableTricepsKg, rir: 1, restBeforeSeconds: null, completedAt: pushAt },
          ],
        },
      ],
    });

    // Pull + biceps (Wednesday-like)
    const pullDate = addCalendarDays(anchorDate, weekOffset - 2);
    const pullAt = new Date(`${pullDate}T18:00:00.000Z`);
    const assistanceSigned = -Math.max(5, Math.round(20 - progress * 12));
    const rowKg = Math.round(22 + progress * 8);
    const curlKg = Math.round((12 + progress * 4) * 2) / 2;
    sessions.push({
      id: week * 3 + 2,
      entryMode: "LIVE",
      trainingLocalDate: null,
      effectiveAccountingAt: pullAt,
      matchedWorkout: null,
      webStartedAt: pullAt,
      createdAt: pullAt,
      accountingTimeZone: "UTC",
      sessionIntent: "regular",
      sessionLoadAssessment: "NOT_LIGHTER",
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [
        {
          id: week * 30 + 11,
          snapshotExerciseName: "Підтягування з допомогою гумової стрічки",
          sortOrder: 1,
          plannedSets: 3,
          plannedRepsMin: 6,
          plannedRepsMax: 10,
          plannedRir: 2,
          resistanceType: "ASSISTANCE",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("band_assisted_pull_up"),
          sourceExerciseCatalog: { stableKey: "band_assisted_pull_up" },
          sets: [
            { id: week * 300 + 21, setNumber: 1, reps: 8, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: assistanceSigned }, rir: 2, restBeforeSeconds: null, completedAt: pullAt },
            { id: week * 300 + 22, setNumber: 2, reps: 8, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: assistanceSigned }, rir: 1, restBeforeSeconds: null, completedAt: pullAt },
            { id: week * 300 + 23, setNumber: 3, reps: 7, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: assistanceSigned }, rir: 0, restBeforeSeconds: null, completedAt: pullAt },
          ],
        },
        {
          id: week * 30 + 12,
          snapshotExerciseName: "Тяга гантелі однією рукою з упором на лаву",
          sortOrder: 2,
          plannedSets: 3,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("one_arm_dumbbell_row_bench_supported"),
          sourceExerciseCatalog: { stableKey: "one_arm_dumbbell_row_bench_supported" },
          sets: [
            { id: week * 300 + 24, setNumber: 1, reps: 10, weightKg: rowKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pullAt },
            { id: week * 300 + 25, setNumber: 2, reps: 10, weightKg: rowKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pullAt },
          ],
        },
        {
          id: week * 30 + 13,
          snapshotExerciseName: "Згинання гантелей із супінацією (обидві руки)",
          sortOrder: 3,
          plannedSets: 2,
          plannedRepsMin: 10,
          plannedRepsMax: 14,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("dumbbell_supinated_curl_bilateral"),
          sourceExerciseCatalog: { stableKey: "dumbbell_supinated_curl_bilateral" },
          sets: [
            { id: week * 300 + 26, setNumber: 1, reps: 12, weightKg: curlKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: pullAt },
            { id: week * 300 + 27, setNumber: 2, reps: 11, weightKg: curlKg, bandNominalResistanceKg: null, rir: 1, restBeforeSeconds: null, completedAt: pullAt },
          ],
        },
      ],
    });

    // Legs + abs (Friday-like)
    const legsDate = addCalendarDays(anchorDate, weekOffset);
    const legsAt = new Date(`${legsDate}T18:15:00.000Z`);
    const bssAddKg = Math.round((8 + progress * 16) / 2) * 2;
    const rdlKg = Math.round((60 + progress * 20) / 2.5) * 2.5;
    sessions.push({
      id: week * 3 + 3,
      entryMode: "LIVE",
      trainingLocalDate: null,
      effectiveAccountingAt: legsAt,
      matchedWorkout: null,
      webStartedAt: legsAt,
      createdAt: legsAt,
      accountingTimeZone: "UTC",
      sessionIntent: "regular",
      sessionLoadAssessment: "NOT_LIGHTER",
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [
        {
          id: week * 30 + 21,
          snapshotExerciseName: "Болгарські присідання з упором задньої ноги на лаву",
          sortOrder: 1,
          plannedSets: 3,
          plannedRepsMin: 8,
          plannedRepsMax: 12,
          plannedRir: 2,
          resistanceType: "BODYWEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("bulgarian_split_squat"),
          sourceExerciseCatalog: { stableKey: "bulgarian_split_squat" },
          sets: [
            { id: week * 300 + 41, setNumber: 1, reps: 10, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: bssAddKg }, rir: 2, restBeforeSeconds: null, completedAt: legsAt },
            { id: week * 300 + 42, setNumber: 2, reps: 10, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: bssAddKg }, rir: 1, restBeforeSeconds: null, completedAt: legsAt },
            { id: week * 300 + 43, setNumber: 3, reps: 9, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: bssAddKg }, rir: 1, restBeforeSeconds: null, completedAt: legsAt },
          ],
        },
        {
          id: week * 30 + 22,
          snapshotExerciseName: "Румунська тяга (Romanian Deadlift)",
          sortOrder: 2,
          plannedSets: 3,
          plannedRepsMin: 8,
          plannedRepsMax: 10,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("romanian_deadlift"),
          sourceExerciseCatalog: { stableKey: "romanian_deadlift" },
          sets: [
            { id: week * 300 + 44, setNumber: 1, reps: 10, weightKg: rdlKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: legsAt },
            { id: week * 300 + 45, setNumber: 2, reps: 10, weightKg: rdlKg, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: legsAt },
          ],
        },
        {
          id: week * 30 + 23,
          snapshotExerciseName: "Прямі скручування з гантеллю на прес",
          sortOrder: 3,
          plannedSets: 2,
          plannedRepsMin: 12,
          plannedRepsMax: 15,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT",
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("dumbbell_crunch"),
          sourceExerciseCatalog: { stableKey: "dumbbell_crunch" },
          sets: [
            { id: week * 300 + 46, setNumber: 1, reps: 15, weightKg: 10, bandNominalResistanceKg: null, rir: 3, restBeforeSeconds: null, completedAt: legsAt },
            { id: week * 300 + 47, setNumber: 2, reps: 15, weightKg: 10, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: legsAt },
          ],
        },
      ],
    });
  }

  return buildBodyMapStatsV2({
    period,
    now,
    sessions,
    bodyweightByDate: [{ date: addCalendarDays(anchorDate, -120), weightKg: 80 }],
  });
}
