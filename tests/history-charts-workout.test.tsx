/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HistoryCharts } from "@/app/history/history-charts";
import type { DailyMetricDto } from "@/modules/days/day.types";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div data-testid="chart">{children}</div>,
  LineChart: ({ children, data, onClick }: { children: React.ReactNode; data: unknown; onClick?: (state: { activeLabel?: string }) => void }) => (
    <div
      data-chart={JSON.stringify(data)}
      onClick={() => {
        const rows = Array.isArray(data) ? data as Array<{ date?: string }> : [];
        const firstDate = rows[0]?.date;
        if (firstDate && onClick) onClick({ activeLabel: firstDate });
      }}
    >
      {children}
    </div>
  ),
  Line: (props: Record<string, unknown>) => (
    <div
      data-line={String(props.dataKey)}
      data-connect-nulls={String(props.connectNulls ?? false)}
      data-name={String(props.name)}
      data-stroke={String(props.stroke ?? "")}
      data-stroke-dasharray={String(props.strokeDasharray ?? "")}
      data-y-axis-id={String(props.yAxisId ?? "")}
    />
  ),
  BarChart: ({ children, data, onClick }: { children: React.ReactNode; data: unknown; onClick?: (state: { activeLabel?: string }) => void }) => (
    <div
      data-bar-chart="true"
      data-chart={JSON.stringify(data)}
      onClick={() => {
        const rows = Array.isArray(data) ? data as Array<{ date?: string; workHours?: number | null }> : [];
        const firstWorked = rows.find((row) => typeof row.workHours === "number") ?? rows[0];
        if (firstWorked?.date && onClick) onClick({ activeLabel: firstWorked.date });
      }}
    >
      {children}
    </div>
  ),
  Bar: ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) => (
    <div data-bar={String(props.dataKey)} data-name={String(props.name)}>
      {children}
    </div>
  ),
  LabelList: () => null,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  Legend: () => null,
}));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA" }),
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

describe("HistoryCharts workout series", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });
  it("renders a resting-heart-rate trend from each day's latest sample", () => {
    const html = renderToStaticMarkup(<HistoryCharts days={[
      day("2026-09-01", { restingHeartRate: { sampleCount: 1, minBpm: 58, maxBpm: 58, avgBpm: 58, latestBpm: 58, latestTimestamp: "2026-09-01T00:00:00.000Z", samples: [] } }),
      day("2026-09-02", { restingHeartRate: { sampleCount: 1, minBpm: 56, maxBpm: 56, avgBpm: 56, latestBpm: 56, latestTimestamp: "2026-09-02T00:00:00.000Z", samples: [] } }),
    ]} />);
    expect(html).toContain("Пульс у спокої");
    expect(html).toContain('data-line="restingHeartRateLatest"');
  });

  it("merges calories into nutrition and body fat into weight with dual axes", () => {
    const html = renderToStaticMarkup(
      <HistoryCharts
        days={[
          day("2026-09-01", { weightKg: 80, bodyFatPercent: 18, caloriesKcal: 2100, proteinG: 140, fatG: 70, carbsG: 200 }),
          day("2026-09-02", { weightKg: 79.8, bodyFatPercent: 17.9, caloriesKcal: 2000, proteinG: 135, fatG: 65, carbsG: 190 }),
        ]}
      />,
    );

    expect(html).toContain("Вага і жир");
    // Before any InBody report the card shows weight and the raw scale body fat only; no model line.
    expect(html).toContain('data-line="weightKg"');
    expect(html).toContain('data-line="scaleBodyFatPercent"');
    expect(html).not.toContain('data-line="modelBodyFat');
    expect(html).toContain("Харчування");
    expect(html).not.toContain(">Калорії</h3>");
    expect(html).not.toContain(">Макронутрієнти</h3>");
    expect(html).toContain('data-line="caloriesKcal"');
    expect(html).toContain('data-stroke="#e07a2f"');
    expect(html).toContain('data-stroke-dasharray="7 4"');
    expect(html).toContain('data-stroke="#d4a017"');
    expect(html).toContain('data-stroke="#b45f9b"');
    expect(html).toContain('data-stroke="#1aabb8"');

    const chartPayloads = [...html.matchAll(/data-chart="([^"]*)"/g)].map((match) => (
      JSON.parse(match[1].replace(/&quot;/g, '"')) as Array<Record<string, unknown>>
    ));
    const weightRows = chartPayloads.find((rows) => rows.some((row) => (
      Object.prototype.hasOwnProperty.call(row, "weightKg")
    )));
    expect(weightRows).toEqual([
      { date: "2026-09-01", weightKg: 80, scaleBodyFatPercent: 18, inbodyBodyFatPercent: null },
      { date: "2026-09-02", weightKg: 79.8, scaleBodyFatPercent: 17.9, inbodyBodyFatPercent: null },
    ]);
  });

  it("plots sleep duration in hours rounded to hundredths", () => {
    const html = renderToStaticMarkup(
      <HistoryCharts
        days={[
          day("2026-09-01", { sleepMinutes: 467 }),
          day("2026-09-02", { sleepMinutes: 480 }),
        ]}
      />,
    );
    expect(html).toContain("Тривалість сну");
    expect(html).toContain("години");
    expect(html).toContain('data-line="sleepHours"');
    expect(html).not.toContain('data-line="sleepMinutes"');

    const chartPayloads = [...html.matchAll(/data-chart="([^"]*)"/g)].map((match) => (
      JSON.parse(match[1].replace(/&quot;/g, '"')) as Array<Record<string, unknown>>
    ));
    const sleepRows = chartPayloads.find((rows) => rows.some((row) => (
      Object.prototype.hasOwnProperty.call(row, "sleepHours")
    )));
    expect(sleepRows?.map(({ date, sleepHours }) => ({ date, sleepHours }))).toEqual([
      { date: "2026-09-01", sleepHours: 7.78 },
      { date: "2026-09-02", sleepHours: 8 },
    ]);
    // The period average line is an additional series; every row carries the same mean.
    expect(sleepRows?.every((row) => typeof row.sleepAverageHours === "number")).toBe(true);
  });
  it("shows zero event days and keeps event duration unknown when an event has no duration", () => {
    // Keep the fixed September fixture inside HistoryCharts' default 30-day range.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-03T12:00:00.000Z"));
    try {
      const html = renderToStaticMarkup(
        <HistoryCharts
          days={[
            day("2026-09-01", { walkingDistanceKm: 4, totalWorkoutMinutes: 60, workoutSource: "workouts" }),
            day("2026-09-02", { walkingDistanceKm: 3, totalWorkoutMinutes: null, workoutSource: "workouts" }),
            day("2026-09-03", { walkingDistanceKm: 5, totalWorkoutMinutes: 70, workoutSource: "workouts" }),
          ]}
        />,
      );
      expect(html).toContain("Рух і тренування");
      expect(html).toContain('data-line="totalWorkoutMinutes"');
      expect(html).toContain('data-name="Тренування"');
      expect(html).toContain('data-connect-nulls="true"');
      expect(html).toContain('data-line="walkingDistanceKm"');
      expect(html).not.toContain('data-connect-nulls="false"');
      expect(html).not.toContain("Рух і силові");
      expect(html).not.toContain("Силове");

      const chartPayloads = [...html.matchAll(/data-chart="([^"]*)"/g)].map((match) => (
        JSON.parse(match[1].replace(/&quot;/g, '"')) as Array<{
          date: string;
          totalWorkoutMinutes: number | null;
        }>
      ));
      expect(chartPayloads.length).toBeGreaterThan(0);
      const movementRows = chartPayloads.find((rows) => rows.some((row) => (
        Object.prototype.hasOwnProperty.call(row, "totalWorkoutMinutes")
      )));
      expect(movementRows).toBeDefined();
      expect(movementRows!.some((row) => row.totalWorkoutMinutes === null)).toBe(true);
      expect(movementRows!.some((row) => row.totalWorkoutMinutes === 60)).toBe(true);
      expect(movementRows!.some((row) => row.totalWorkoutMinutes === 0)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("plots a zero workout line when the selected period has no recorded events", () => {
    const html = renderToStaticMarkup(
      <HistoryCharts
        days={[
          day("2026-09-01", { caloriesKcal: 2_100 }),
          day("2026-09-02", { caloriesKcal: 2_000 }),
        ]}
      />,
    );
    expect(html).toContain('data-line="totalWorkoutMinutes"');
  });

  it("hides disabled charts according to profile preferences and renders interactive series toggle chips", () => {
    const sampleDays = [
      day("2026-09-01", {
        weightKg: 80,
        bodyFatPercent: 18,
        caloriesKcal: 2100,
        proteinG: 140,
        steps: 9000,
        walkingDistanceKm: 6.5,
        sleepMinutes: 460,
        restingHeartRate: { sampleCount: 1, minBpm: 56, maxBpm: 56, avgBpm: 56, latestBpm: 56, latestTimestamp: "2026-09-01T00:00:00.000Z", samples: [] },
      }),
      day("2026-09-02", {
        weightKg: 79.8,
        bodyFatPercent: 17.9,
        caloriesKcal: 2050,
        proteinG: 135,
        steps: 8500,
        walkingDistanceKm: 6.1,
        sleepMinutes: 470,
        restingHeartRate: { sampleCount: 1, minBpm: 55, maxBpm: 55, avgBpm: 55, latestBpm: 55, latestTimestamp: "2026-09-02T00:00:00.000Z", samples: [] },
      }),
    ];

    const fullHtml = renderToStaticMarkup(<HistoryCharts days={sampleDays} />);
    expect(fullHtml).toContain('aria-pressed="true"');
    expect(fullHtml).toContain("Вага і жир");
    expect(fullHtml).toContain("Харчування");
    expect(fullHtml).toContain("Кроки");

    const filteredHtml = renderToStaticMarkup(
      <HistoryCharts
        days={sampleDays}
        preferences={{
          weightTracking: false,
          bodyFatTracking: false,
          nutritionTracking: false,
          stepsTracking: false,
          walkingDistance: false,
          trainingTracking: false,
          sleepDuration: false,
          restingHeartRate: false,
        }}
      />,
    );
    expect(filteredHtml).not.toContain("Вага і жир");
    expect(filteredHtml).not.toContain("Харчування");
    expect(filteredHtml).not.toContain("Кроки");
    expect(filteredHtml).not.toContain("Рух і тренування");
    expect(filteredHtml).not.toContain("Тривалість сну");
    expect(filteredHtml).not.toContain("Пульс у спокої");
  });

  it("persists hidden series toggles in localStorage across remounts", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ measurements: [], days: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })));
    const sampleDays = [
      day("2026-09-01", { weightKg: 80, bodyFatPercent: 18, caloriesKcal: 2100, proteinG: 140, fatG: 70, carbsG: 200 }),
      day("2026-09-02", { weightKg: 79.8, bodyFatPercent: 17.9, caloriesKcal: 2000, proteinG: 135, fatG: 65, carbsG: 190 }),
    ];

    const user = userEvent.setup();
    const { unmount } = render(<HistoryCharts days={sampleDays} />);

    const scaleFatBtn = screen.getByRole("button", { name: "Жир з ваги" });
    const caloriesBtn = screen.getByRole("button", { name: "Калорії" });
    expect(scaleFatBtn.getAttribute("aria-pressed")).toBe("true");
    expect(caloriesBtn.getAttribute("aria-pressed")).toBe("true");

    await user.click(scaleFatBtn);
    await user.click(caloriesBtn);

    expect(scaleFatBtn.getAttribute("aria-pressed")).toBe("false");
    expect(caloriesBtn.getAttribute("aria-pressed")).toBe("false");
    const saved = JSON.parse(window.localStorage.getItem("bodycast:history-hidden-series:v1") ?? "{}") as Record<string, string[]>;
    expect(saved["weight-body-fat"]).toContain("scaleBodyFatPercent");
    expect(saved.nutrition).toContain("caloriesKcal");

    unmount();

    // Remount simulates page reload / returning weeks later
    render(<HistoryCharts days={sampleDays} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Жир з ваги" }).getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByRole("button", { name: "Калорії" }).getAttribute("aria-pressed")).toBe("false");
    });
    expect(document.querySelector('[data-line="scaleBodyFatPercent"]')).toBeNull();
    expect(document.querySelector('[data-line="caloriesKcal"]')).toBeNull();
    expect(document.querySelector('[data-line="weightKg"]')).not.toBeNull();
  });

  it("renders walking speed alongside steps when enabled and hides it when walkingSpeedSync is off", () => {
    const sampleDays = [
      day("2026-09-01", { steps: 9500, averageWalkingSpeedKmh: 4.8 }),
      day("2026-09-02", { steps: 11200, averageWalkingSpeedKmh: 5.1 }),
    ];

    const withSpeed = renderToStaticMarkup(<HistoryCharts days={sampleDays} />);
    expect(withSpeed).toContain("Кроки і швидкість ходьби");
    expect(withSpeed).toContain('data-line="steps"');
    expect(withSpeed).toContain('data-line="averageWalkingSpeedKmh"');

    const withoutSpeed = renderToStaticMarkup(
      <HistoryCharts days={sampleDays} preferences={{ restingHeartRate: true, sleepDuration: true, walkingSpeedSync: false }} />,
    );
    expect(withoutSpeed).toContain(">Кроки</h3>");
    expect(withoutSpeed).toContain('data-line="steps"');
    expect(withoutSpeed).not.toContain('data-line="averageWalkingSpeedKmh"');
  });

  it("renders net work hours as a discrete bar chart with summary and opens Work modal from button or bar click", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    try {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ measurements: [], days: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })));
      const onOpenWork = vi.fn();
      const sampleDays = [
        { ...day("2026-09-01"), workMinutes: 450 },
        { ...day("2026-09-04"), workMinutes: 330 },
      ];

      const user = userEvent.setup();
      render(<HistoryCharts days={sampleDays} range={7} onOpenWork={onOpenWork} />);

      expect(screen.getByRole("heading", { name: "Робота" })).toBeTruthy();
      expect(document.querySelector('[data-bar="workHours"]')).not.toBeNull();
      expect(document.querySelector('[data-line="workHours"]')).toBeNull();
      // Summary shows worked days, total hours, and shift average.
      expect(screen.getByText(/Робочих днів: 2 · Усього 13 год/)).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "+ Робота" }));
      expect(onOpenWork).toHaveBeenCalledWith();

      const workCard = document.getElementById("history-chart-work")!;
      const workChart = workCard.querySelector("[data-chart]") as HTMLElement;
      const chartRows = JSON.parse(workChart.getAttribute("data-chart") ?? "[]") as Array<{ date: string; workHours: number | null }>;
      // Off-days stay null (empty slots) instead of connecting bars across days
      expect(chartRows.find((row) => row.date === "2026-09-02")?.workHours).toBeNull();
      expect(chartRows.find((row) => row.date === "2026-09-01")?.workHours).toBe(7.5);
      expect(chartRows.find((row) => row.date === "2026-09-04")?.workHours).toBe(5.5);

      await user.click(workChart);
      expect(onOpenWork).toHaveBeenCalledWith("2026-09-01");

      cleanup();
      const hiddenHtml = renderToStaticMarkup(
        <HistoryCharts
          days={sampleDays}
          preferences={{ restingHeartRate: true, sleepDuration: true, workTracking: false }}
          onOpenWork={onOpenWork}
        />,
      );
      expect(hiddenHtml).not.toContain('id="history-chart-work"');
    } finally {
      vi.useRealTimers();
    }
  });
});
