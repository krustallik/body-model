import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkoutDetailsDialog } from "@/app/history/workout-details-dialog";
import type { DailyMetricDto } from "@/modules/days/day.types";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA" }),
}));

function baseDay(overrides: Partial<DailyMetricDto> = {}): DailyMetricDto {
  return {
    date: "2026-09-16",
    weightKg: null,
    bodyFatPercent: null,
    caloriesKcal: null,
    proteinG: null,
    fatG: null,
    carbsG: null,
    steps: null,
    activeEnergyKcal: null,
    averageWalkingSpeedKmh: null,
    walkingDistanceKm: null,
    strengthTrainingMinutes: null,
    workouts: [],
    totalWorkoutMinutes: null,
    workoutSource: "none",
    workoutFeedObserved: null,
    updatedAt: "2026-09-16T10:00:00.000Z",
    ...overrides,
  };
}

describe("WorkoutDetailsDialog", () => {
  it("keeps primary heart-rate samples and chart while omitting the resting summary", () => {
    const html = renderToStaticMarkup(<WorkoutDetailsDialog day={baseDay({
      heartRate: { sampleCount: 2, minBpm: 61, maxBpm: 63, avgBpm: 62, latestBpm: 63, latestTimestamp: "2026-09-16T08:02:00.000Z", samples: [{ timestamp: "2026-09-16T08:00:00.000Z", bpm: 61 }, { timestamp: "2026-09-16T08:02:00.000Z", bpm: 63 }] },
      restingHeartRate: { sampleCount: 1, minBpm: 57, maxBpm: 57, avgBpm: 57, latestBpm: 57, latestTimestamp: "2026-09-16T00:00:00.000Z", samples: [{ timestamp: "2026-09-16T00:00:00.000Z", bpm: 57 }] },
    })} onClose={() => undefined} />);
    expect(html).toContain("Середній");
    expect(html).toContain("62");
    expect(html).not.toContain("57");
    expect(html).not.toContain("Зразків:");
  });
  it("omits feed states and the redundant day event/duration summary while keeping workout details", () => {
    for (const workoutFeedObserved of [true, false, null, undefined]) {
      const html = renderToStaticMarkup(<WorkoutDetailsDialog day={baseDay({
        workoutFeedObserved,
        trainingDayFact: { date: "2026-09-16", eventCount: 1, durationMinutes: 45, hiddenEventCount: 0, events: [] },
        workoutSource: "workouts",
        totalWorkoutMinutes: 45,
        workouts: [{
          type: "Traditional Strength Training",
          canonicalType: "Traditional Strength Training",
          classification: "traditional-strength-training",
          startAt: "2026-09-16T08:00:00.000Z",
          endAt: "2026-09-16T08:45:00.000Z",
          durationMinutes: 45,
          activeEnergyKcal: null,
          linkedTrainingSessionId: null,
          linkedTrainingProgramName: null,
        }],
        heartRate: { sampleCount: 2, minBpm: 61, maxBpm: 63, avgBpm: 62, latestBpm: 63, latestTimestamp: "2026-09-16T08:02:00.000Z", samples: [{ timestamp: "2026-09-16T08:00:00.000Z", bpm: 61 }, { timestamp: "2026-09-16T08:02:00.000Z", bpm: 63 }] },
        restingHeartRate: { sampleCount: 1, minBpm: 57, maxBpm: 57, avgBpm: 57, latestBpm: 57, latestTimestamp: "2026-09-16T00:00:00.000Z", samples: [{ timestamp: "2026-09-16T00:00:00.000Z", bpm: 57 }] },
      })} onClose={() => undefined} />);
      expect(html).not.toContain("Стрічка тренувань є");
      expect(html).not.toContain("Стрічка тренувань відсутня");
      expect(html).not.toContain("Стрічка невідома");
      expect(html).not.toContain("Подій тренування:");
      expect(html).not.toContain("Training events:");
      expect(html).not.toContain("57");
      expect(html).toContain("Тривалість");
      expect(html).toContain("45 хв");
      expect(html).toContain("Середній");
      expect(html).toContain("62");
    }
  });
  it("renders a single workout with active calories", () => {
    const html = renderToStaticMarkup(
      <WorkoutDetailsDialog
        day={baseDay({
          workoutSource: "workouts",
          totalWorkoutMinutes: 62,
          workouts: [{
            id: 61,
            type: "Stair Climbing",
            canonicalType: "Stair Climbing",
            classification: "stair-climbing",
            startAt: "2026-09-16T08:44:00.000Z",
            endAt: "2026-09-16T09:46:00.000Z",
            durationMinutes: 62,
            activeEnergyKcal: 154,
            linkedTrainingSessionId: null,
            linkedTrainingProgramName: null,
          }],
        })}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Тренування за");
    expect(html).toContain("Stair Climbing");
    expect(html).toContain("активних ккал");
    expect(html).toContain("/training/workouts/61/stepper-diagnostic");
    expect(html).toContain("Закрити");
  });

  it("renders mixed workout types without calling everything strength", () => {
    const html = renderToStaticMarkup(
      <WorkoutDetailsDialog
        day={baseDay({
          workoutSource: "workouts",
          totalWorkoutMinutes: 107,
          workouts: [
            {
              type: "Stair Climbing",
              canonicalType: "Stair Climbing",
              classification: "stair-climbing",
              startAt: "2026-09-16T08:44:00.000Z",
              endAt: "2026-09-16T09:46:00.000Z",
              durationMinutes: 62,
              activeEnergyKcal: 154,
              linkedTrainingSessionId: null,
              linkedTrainingProgramName: null,
            },
            {
              type: "Traditional Strength Training",
              canonicalType: "Traditional Strength Training",
              classification: "traditional-strength-training",
              startAt: "2026-09-16T17:00:00.000Z",
              endAt: "2026-09-16T17:45:00.000Z",
              durationMinutes: 45,
              activeEnergyKcal: null,
              linkedTrainingSessionId: 7,
              linkedTrainingProgramName: "Push",
            },
          ],
        })}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Stair Climbing");
    expect(html).toContain("Traditional Strength Training");
    expect(html).toContain("/training/sessions/7\"");
    expect(html).toMatch(/aria-label="Traditional Strength Training"/);
    expect(html).toContain("Редагувати запис тренування");
    expect(html).toContain("/training/sessions/7/edit");
    expect(html.match(/Силове тренування/g) ?? []).toHaveLength(0);
  });

  it("does not use legacy strength minutes as evidence of a workout event", () => {
    const html = renderToStaticMarkup(
      <WorkoutDetailsDialog
        day={baseDay({
          workoutSource: "legacy-strength",
          totalWorkoutMinutes: 62,
          strengthTrainingMinutes: 62,
        })}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Події тренування відсутні.");
    expect(html).not.toContain("legacy day field");
    expect(html).not.toContain("–");
  });

  it("labels a cancelled session with saved sets as partially completed", () => {
    const html = renderToStaticMarkup(
      <WorkoutDetailsDialog
        day={baseDay({
          workoutSource: "workouts",
          totalWorkoutMinutes: null,
          workouts: [{
            type: "Traditional Strength Training",
            canonicalType: "Traditional Strength Training",
            classification: "traditional-strength-training",
            startAt: "2026-09-16T17:00:00.000Z",
            endAt: "2026-09-16T17:20:00.000Z",
            durationMinutes: 20,
            activeEnergyKcal: null,
            linkedTrainingSessionId: 7,
            linkedTrainingProgramName: "Push",
            executionStatus: "partial",
          }],
        })}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Частково виконано");
    expect(html).toContain("Збережені підходи до скасування тренування.");
  });

  it("still lists workout timing when active energy is missing", () => {
    const html = renderToStaticMarkup(
      <WorkoutDetailsDialog
        day={baseDay({
          workoutSource: "workouts",
          totalWorkoutMinutes: 40,
          workouts: [{
            type: "Yoga",
            canonicalType: "Yoga",
            classification: "other",
            startAt: "2026-09-16T07:00:00.000Z",
            endAt: "2026-09-16T07:40:00.000Z",
            durationMinutes: 40,
            activeEnergyKcal: null,
            linkedTrainingSessionId: null,
            linkedTrainingProgramName: null,
          }],
        })}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Yoga");
    expect(html).toContain("40");
    expect(html).toContain("Активні ккал");
    expect(html).not.toContain("активних ккал");
    expect(html).toMatch(/<dd>—<\/dd>/);
  });
});
