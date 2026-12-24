/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "en", intlLocale: "en-US", setLocale: () => undefined }),
}));

import { HistoryCharts } from "@/app/history/history-charts";
import type { DailyMetricDto } from "@/modules/days/day.types";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  LineChart: ({ children, data }: { children: React.ReactNode; data: unknown }) => (
    <div data-chart={JSON.stringify(data)}>{children}</div>
  ),
  Line: (props: Record<string, unknown>) => (
    <div
      data-line={String(props.dataKey)}
      data-connect-nulls={String(props.connectNulls ?? false)}
      data-name={String(props.name)}
    />
  ),
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  Legend: () => null,
}));

function day(date: string, overrides: Partial<DailyMetricDto> = {}): DailyMetricDto {
  const result: DailyMetricDto = {
    date,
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
    updatedAt: `${date}T10:00:00.000Z`,
    ...overrides,
  };
  return {
    ...result,
    trainingDayFact: result.trainingDayFact ?? {
      date,
      eventCount: result.workoutSource === "workouts" ? Math.max(1, result.workouts.length) : 0,
      durationMinutes: result.workoutSource === "workouts" ? result.totalWorkoutMinutes : 0,
      hiddenEventCount: 0,
      events: [],
    },
  };
}

describe("HistoryCharts workout gaps", () => {
  it("shows zero training on days with no event and preserves unknown duration for events", () => {
    // Keep the fixed September fixture inside HistoryCharts' default 30-day range.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-03T12:00:00.000Z"));
    try {
      const html = renderToStaticMarkup(
        <HistoryCharts
          days={[
            day("2026-09-01", {
              walkingDistanceKm: 4,
              totalWorkoutMinutes: 60,
              workoutSource: "workouts",
            }),
            day("2026-09-02", {
              walkingDistanceKm: 3,
              totalWorkoutMinutes: null,
              workoutSource: "workouts",
            }),
            day("2026-09-03", {
              walkingDistanceKm: 5,
              totalWorkoutMinutes: 70,
              workoutSource: "workouts",
            }),
          ]}
        />,
      );
      expect(html).toContain('data-line="totalWorkoutMinutes"');
      expect(html).toContain('data-connect-nulls="true"');
      const charts = [...html.matchAll(/data-chart="([^"]*)"/g)].map((match) => (
        JSON.parse(match[1]!.replace(/&quot;/g, '"')) as Array<{ totalWorkoutMinutes: number | null }>
      ));
      const movement = charts.find((rows) => rows.some((row) => (
        Object.prototype.hasOwnProperty.call(row, "totalWorkoutMinutes")
      )));
      expect(movement?.some((row) => row.totalWorkoutMinutes === null)).toBe(true);
      expect(movement?.some((row) => row.totalWorkoutMinutes === 0)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
