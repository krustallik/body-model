/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { buildBodyMapStatsV2, type BodyMapStatsSessionInputV2 } from "@/modules/training/body-map-stats-v2";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import { BodyMapStatsPanelV2 } from "@/components/body-map/body-map-stats-panel-v2";
import {
  ExerciseTopSetChart,
  ExerciseVolumeChart,
  MuscleDistributionBars,
  OverviewTonnageChart,
  RirDistributionCard,
  WeeklyRhythmChart,
} from "@/components/body-map/body-map-charts-v2";

const i18nState = vi.hoisted(() => ({ locale: "uk" as "uk" | "en" }));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({
    locale: i18nState.locale,
    intlLocale: i18nState.locale === "uk" ? "uk-UA" : "en-US",
  }),
}));

vi.mock("recharts", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const Box = ({ children, dataKey }: { children?: React.ReactNode; dataKey?: string }) =>
    React.createElement("div", { "data-recharts-part": dataKey ?? "box" }, children);
  const Tooltip = ({ formatter, labelFormatter, data }: {
    formatter?: (v: unknown, n: unknown, item?: unknown) => unknown;
    labelFormatter?: (l: unknown, payload?: unknown[]) => unknown;
    data?: unknown[];
  }) => {
    const sample = { date: "2026-12-01", label: "1 груд.", tonnageKg: 1000, sets: 3, reps: 30, weightKg: 40, rir: 2, sessionCount: 2 };
    const formatted = formatter ? [
      formatter(1000, "tonnageKg", { payload: sample }),
      formatter(40, "weightKg", { payload: sample }),
      formatter(3, "sets", { payload: sample }),
      formatter(30, "reps", { payload: sample }),
      formatter("2", "sessions", { payload: sample }),
    ] : [];
    const label = labelFormatter ? [
      labelFormatter("1 груд.", [{ payload: sample }]),
      labelFormatter("1 груд.", []),
    ] : [];
    return React.createElement("div", { "data-testid": "mock-tooltip" }, JSON.stringify({ formatted, label, data }));
  };
  return {
    ResponsiveContainer: Box,
    ComposedChart: Box,
    BarChart: Box,
    CartesianGrid: Box,
    XAxis: Box,
    YAxis: Box,
    Bar: Box,
    Line: Box,
    Tooltip,
  };
});

function makeSession(id: number, date: string, exercises: BodyMapStatsSessionInputV2["exercises"]): BodyMapStatsSessionInputV2 {
  const at = new Date(`${date}T17:00:00.000Z`);
  return {
    id,
    entryMode: "LIVE",
    trainingLocalDate: null,
    effectiveAccountingAt: at,
    matchedWorkout: null,
    webStartedAt: at,
    createdAt: at,
    accountingTimeZone: "UTC",
    sessionIntent: "regular",
    sessionLoadAssessment: "NOT_LIGHTER",
    trainingBlockLabel: null,
    trainingWeekNumber: null,
    exercises,
  };
}

function buildSampleStats(period: "1m" | "all" = "1m") {
  const now = new Date("2026-12-22T12:00:00.000Z");
  const sessions: BodyMapStatsSessionInputV2[] = [
    makeSession(1, period === "all" ? "2026-09-02" : "2026-12-01", [
      {
        id: 11,
        snapshotExerciseName: "Жим гантелей лежачи на горизонтальній лаві (0°)",
        sortOrder: 1,
        plannedSets: 2,
        plannedRepsMin: 8,
        plannedRepsMax: 12,
        plannedRir: 2,
        resistanceType: "EXTERNAL_WEIGHT",
        muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("flat_dumbbell_bench_press"),
        sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
        sets: [
          { id: 101, setNumber: 1, reps: 10, weightKg: 20, bandNominalResistanceKg: null, rir: 1, restBeforeSeconds: null, completedAt: new Date("2026-12-01T17:00:00.000Z") },
          { id: 102, setNumber: 2, reps: 8, weightKg: 24, bandNominalResistanceKg: null, rir: 2, restBeforeSeconds: null, completedAt: new Date("2026-12-01T17:02:00.000Z") },
        ],
      },
    ]),
    makeSession(2, "2026-12-18", [
      {
        id: 21,
        snapshotExerciseName: "Жим гантелей лежачи на горизонтальній лаві (0°)",
        sortOrder: 1,
        plannedSets: 2,
        plannedRepsMin: 8,
        plannedRepsMax: 12,
        plannedRir: 2,
        resistanceType: "EXTERNAL_WEIGHT",
        muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("flat_dumbbell_bench_press"),
        sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
        sets: [
          { id: 201, setNumber: 1, reps: 10, weightKg: 26, bandNominalResistanceKg: null, rir: 4, restBeforeSeconds: null, completedAt: new Date("2026-12-18T17:00:00.000Z") },
          { id: 202, setNumber: 2, reps: 12, weightKg: 0, bandNominalResistanceKg: null, rir: null, restBeforeSeconds: null, completedAt: new Date("2026-12-18T17:03:00.000Z") },
        ],
      },
      {
        id: 22,
        snapshotExerciseName: "Підтягування на перекладині",
        sortOrder: 2,
        plannedSets: 1,
        plannedRepsMin: 6,
        plannedRepsMax: 10,
        plannedRir: 2,
        resistanceType: "BODYWEIGHT",
        muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("pull_up"),
        sourceExerciseCatalog: { stableKey: "pull_up" },
        sets: [
          { id: 203, setNumber: 1, reps: 8, weightKg: null, bandNominalResistanceKg: null, rir: 1, restBeforeSeconds: null, completedAt: new Date("2026-12-18T17:06:00.000Z") },
        ],
      },
    ]),
  ];
  return buildBodyMapStatsV2({ period, now, sessions });
}

describe("BodyMapStatsPanelV2 and charts", () => {
  afterEach(() => {
    cleanup();
    i18nState.locale = "uk";
  });

  it("renders loading, unauthorized, error, and empty states cleanly", () => {
    const noop = vi.fn();
    const { rerender } = render(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={noop}
        stats={null}
        requestState="loading"
        selectedGroupId={null}
        selectedExerciseKey={null}
        onSelectGroup={noop}
        onClearGroup={noop}
        onSelectExercise={noop}
        onClearExercise={noop}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Завантаження статистики");

    rerender(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={noop}
        stats={null}
        requestState="unauthorized"
        selectedGroupId={null}
        selectedExerciseKey={null}
        onSelectGroup={noop}
        onClearGroup={noop}
        onSelectExercise={noop}
        onClearExercise={noop}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Увійди");

    rerender(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={noop}
        stats={null}
        requestState="error"
        selectedGroupId={null}
        selectedExerciseKey={null}
        onSelectGroup={noop}
        onClearGroup={noop}
        onSelectExercise={noop}
        onClearExercise={noop}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("Не вдалося завантажити");

    const emptyStats = buildBodyMapStatsV2({ period: "6m", now: new Date("2026-12-22T12:00:00.000Z"), sessions: [] });
    rerender(
      <BodyMapStatsPanelV2
        period="6m"
        onPeriodChange={noop}
        stats={emptyStats}
        requestState="ready"
        selectedGroupId={null}
        selectedExerciseKey={null}
        onSelectGroup={noop}
        onClearGroup={noop}
        onSelectExercise={noop}
        onClearExercise={noop}
      />,
    );
    expect(screen.getByTestId("bodymap-empty-state")).toBeTruthy();
  });

  it("renders overview, group view, and exercise view with interactive callbacks and zero-weight formatting", () => {
    const stats = buildSampleStats("1m");
    const onPeriodChange = vi.fn();
    const onSelectGroup = vi.fn();
    const onClearGroup = vi.fn();
    const onSelectExercise = vi.fn();
    const onClearExercise = vi.fn();

    const { rerender } = render(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={onPeriodChange}
        stats={stats}
        requestState="ready"
        selectedGroupId={null}
        selectedExerciseKey={null}
        onSelectGroup={onSelectGroup}
        onClearGroup={onClearGroup}
        onSelectExercise={onSelectExercise}
        onClearExercise={onClearExercise}
      />,
    );

    expect(screen.getByTestId("bodymap-overview-view")).toBeTruthy();
    expect(screen.getByTestId("bodymap-overview-halves")).toBeTruthy();
    expect(screen.getByTestId("bodymap-overview-tonnage-chart")).toBeTruthy();
    expect(screen.getByTestId("bodymap-muscle-distribution")).toBeTruthy();
    expect(screen.getByTestId("bodymap-weekly-rhythm-chart")).toBeTruthy();
    expect(screen.getByTestId("bodymap-rir-distribution")).toBeTruthy();

    fireEvent.click(screen.getByTestId("period-all"));
    expect(onPeriodChange).toHaveBeenCalledWith("all");

    fireEvent.click(screen.getByTestId("distribution-group-chest"));
    expect(onSelectGroup).toHaveBeenCalledWith("chest");

    fireEvent.change(screen.getByTestId("coarse-muscle-select"), { target: { value: "back" } });
    expect(onSelectGroup).toHaveBeenCalledWith("back");

    fireEvent.change(screen.getByTestId("coarse-muscle-select"), { target: { value: "" } });
    expect(onClearGroup).toHaveBeenCalled();

    // Group view
    rerender(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={onPeriodChange}
        stats={stats}
        requestState="ready"
        selectedGroupId="chest"
        selectedExerciseKey={null}
        onSelectGroup={onSelectGroup}
        onClearGroup={onClearGroup}
        onSelectExercise={onSelectExercise}
        onClearExercise={onClearExercise}
      />,
    );
    expect(screen.getByTestId("bodymap-group-view")).toBeTruthy();
    expect(screen.getByTestId("bodymap-group-halves")).toBeTruthy();
    fireEvent.click(screen.getByTestId("exercise-select-flat_dumbbell_bench_press"));
    expect(onSelectExercise).toHaveBeenCalledWith("flat_dumbbell_bench_press");

    // Exercise view (with 0 kg set formatted as "0 кг × 12" in raw log)
    rerender(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={onPeriodChange}
        stats={stats}
        requestState="ready"
        selectedGroupId="chest"
        selectedExerciseKey="flat_dumbbell_bench_press"
        onSelectGroup={onSelectGroup}
        onClearGroup={onClearGroup}
        onSelectExercise={onSelectExercise}
        onClearExercise={onClearExercise}
      />,
    );
    expect(screen.getByTestId("bodymap-exercise-view")).toBeTruthy();
    expect(screen.getByTestId("bodymap-exercise-topset-chart")).toBeTruthy();
    expect(screen.getByTestId("bodymap-exercise-volume-chart")).toBeTruthy();
    expect(screen.getByTestId("bodymap-exercise-raw-log").textContent).toContain("0 кг × 12");

    fireEvent.click(screen.getByRole("button", { name: /← Груди/ }));
    expect(onClearExercise).toHaveBeenCalled();

    // Empty group view (calves has no exercises in this fixture)
    rerender(
      <BodyMapStatsPanelV2
        period="1m"
        onPeriodChange={onPeriodChange}
        stats={stats}
        requestState="ready"
        selectedGroupId="calves"
        selectedExerciseKey={null}
        onSelectGroup={onSelectGroup}
        onClearGroup={onClearGroup}
        onSelectExercise={onSelectExercise}
        onClearExercise={onClearExercise}
      />,
    );
    expect(screen.getByText(/не знайдено вправ/)).toBeTruthy();
  });

  it("renders English locale, weekly aggregation, reps-only bodyweight exercise, and empty chart guards", () => {
    i18nState.locale = "en";
    const stats = buildSampleStats("all");
    const noop = vi.fn();

    render(
      <BodyMapStatsPanelV2
        period="all"
        onPeriodChange={noop}
        stats={stats}
        requestState="ready"
        selectedGroupId="back"
        selectedExerciseKey="pull_up"
        onSelectGroup={noop}
        onClearGroup={noop}
        onSelectExercise={noop}
        onClearExercise={noop}
      />,
    );
    expect(screen.getByText(/Heaviest set of the week/)).toBeTruthy();
    expect(screen.getAllByText(/8 reps/).length).toBeGreaterThanOrEqual(1);

    // Empty chart guards & unknown-RIR card
    const { container } = render(
      <>
        <OverviewTonnageChart data={[]} aggregation="week" uk={false} intlLocale="en-US" />
        <MuscleDistributionBars groups={[]} uk={false} intlLocale="en-US" onSelectGroup={noop} />
        <WeeklyRhythmChart data={[]} uk={false} intlLocale="en-US" />
        <RirDistributionCard
          rir={{ rir01: 0, rir23: 0, rir4Plus: 0, unknown: 4, totalSets: 4, medianRir: null }}
          uk={false}
          intlLocale="en-US"
        />
        <RirDistributionCard
          rir={{ rir01: 0, rir23: 0, rir4Plus: 0, unknown: 0, totalSets: 0, medianRir: null }}
          uk={false}
          intlLocale="en-US"
        />
        <ExerciseTopSetChart data={[]} resistanceType="RESISTANCE_BAND" aggregation="week" uk={false} intlLocale="en-US" />
        <ExerciseTopSetChart
          data={[{ date: "2026-12-01", weightKg: 15, reps: 12, rir: null, sessionCount: 1 }]}
          resistanceType="RESISTANCE_BAND"
          aggregation="session"
          uk={false}
          intlLocale="en-US"
        />
        <ExerciseVolumeChart data={[]} aggregation="week" uk={false} intlLocale="en-US" />
      </>,
    );
    expect(container.textContent).toContain("Sets in this period have no logged RIR");
    expect(container.textContent).toContain("Max resistance");
  });
});
