/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const i18nState = vi.hoisted(() => ({ locale: "en" }));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: i18nState.locale, intlLocale: i18nState.locale === "uk" ? "uk-UA" : "en-US", setLocale: () => undefined }),
}));

import { BodyMapTrainingAnalyticsPanel } from "@/components/body-map/body-map-training-analytics-panel";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import {
  buildBodyMapTrainingAnalyticsV1,
  type BodyMapAnalyticsSessionInputV1,
  type BodyMapAnalyticsMonthsV1,
  type BodyMapTrainingAnalyticsResponseV1,
} from "@/modules/training/body-map-training-analytics-v1";

function session(input: { id: number; date: string; weightKg: number; rir?: number | null; stableKey?: string; name?: string; block?: string | null; intent?: BodyMapAnalyticsSessionInputV1["sessionIntent"] }): BodyMapAnalyticsSessionInputV1 {
  const at = new Date(`${input.date}T17:00:00.000Z`);
  const stableKey = input.stableKey ?? "flat_dumbbell_bench_press";
  return {
    id: input.id,
    effectiveAccountingAt: at,
    matchedWorkout: null,
    webStartedAt: at,
    createdAt: at,
    accountingTimeZone: "UTC",
    sessionIntent: input.intent ?? "regular",
    sessionLoadAssessment: "NOT_LIGHTER",
    trainingBlockLabel: input.block ?? null,
    trainingWeekNumber: null,
    exercises: [{
      id: input.id * 10,
      snapshotExerciseName: input.name ?? "Dumbbell bench press",
      sortOrder: 1,
      plannedSets: 3,
      plannedRepsMin: 8,
      plannedRepsMax: 10,
      plannedRir: 2,
      resistanceType: "EXTERNAL_WEIGHT",
      muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(stableKey),
      sourceExerciseCatalog: { stableKey },
      sets: Array.from({ length: 3 }, (_, index) => ({
        id: input.id * 100 + index,
        setNumber: index + 1,
        reps: 8,
        weightKg: input.weightKg,
        bandNominalResistanceKg: null,
        rir: input.rir === undefined ? 2 : input.rir,
        restBeforeSeconds: 90,
        completedAt: at,
      })),
    }],
  };
}

const dates = ["2026-06-20", "2026-07-05", "2026-07-20", "2026-08-05", "2026-08-20", "2026-09-05"];

function analytics(sessions: BodyMapAnalyticsSessionInputV1[]): BodyMapTrainingAnalyticsResponseV1 {
  return {
    ...buildBodyMapTrainingAnalyticsV1({ sessions, weeks: 12, now: new Date("2026-09-10T00:00:00.000Z") }),
    sessionContexts: [],
  };
}

function renderMuscle(data: BodyMapTrainingAnalyticsResponseV1, onMonthsChange = vi.fn(), anatomyId: "pectoralis_major_sternum" | null = null) {
  const groupReport = data.groups.find(({ groupId }) => groupId === "chest")!;
  return render(<BodyMapTrainingAnalyticsPanel
    level="GROUP_DETAIL"
    months={3}
    onMonthsChange={onMonthsChange}
    analytics={data}
    requestState="ready"
    groupLabel="Chest"
    anatomyId={anatomyId}
    anatomyLabel={anatomyId}
    groupReport={groupReport}
  />);
}

describe("Body Map training analytics panel", () => {
  afterEach(() => {
    cleanup();
    i18nState.locale = "en";
  });

  it("shows request states without presenting unavailable analytics as empty results", () => {
    const renderState = (requestState: "loading" | "unauthorized" | "error") => render(<BodyMapTrainingAnalyticsPanel
      level="OVERVIEW"
      months={3}
      onMonthsChange={vi.fn()}
      analytics={null}
      requestState={requestState}
      groupLabel={null}
      anatomyId={null}
      anatomyLabel={null}
      groupReport={null}
    />);

    const loading = renderState("loading");
    expect(screen.getByRole("status").textContent).toMatch(/Loading training records/);
    expect(screen.queryByText(/No completed source sessions/)).toBeNull();
    loading.unmount();

    renderState("unauthorized");
    expect(screen.getByRole("status").textContent).toMatch(/Sign in to view your training history/);
    expect(screen.queryByText(/No completed source sessions/)).toBeNull();
    cleanup();

    renderState("error");
    expect(screen.getByRole("alert").textContent).toMatch(/Training records were not changed/);
    expect(screen.queryByText(/No completed source sessions/)).toBeNull();
  });

  it("lets overview counts open their matching saved source records and close the review", async () => {
    const user = userEvent.setup();
    const data = analytics([]);
    data.coverage = {
      ...data.coverage,
      completedSessionCount: 1,
      recordedSetCount: 3,
      mappedSetCount: 2,
      partiallyMappedSetCount: 1,
      unmappedSetCount: 1,
      mapping: "partial",
      sources: [
        { setId: 101, sessionId: 7, sessionDate: "2026-09-05", exerciseName: "Dumbbell press", exerciseStableKey: "flat_dumbbell_bench_press", exerciseIndex: 1, setNumber: 1, reps: 8, resistanceType: "EXTERNAL_WEIGHT", weightKg: 20, bandNominalResistanceKg: null, rir: 2, mappingCoverage: "complete", projectedToBodyMap: true, anatomyIds: ["pectoralis_major_sternum"] },
        { setId: 102, sessionId: 7, sessionDate: "2026-09-05", exerciseName: "Band press", exerciseStableKey: null, exerciseIndex: 2, setNumber: 2, reps: 12, resistanceType: "RESISTANCE_BAND", weightKg: null, bandNominalResistanceKg: 15, rir: null, mappingCoverage: "partial", projectedToBodyMap: true, anatomyIds: ["pectoralis_major_sternum"] },
        { setId: 103, sessionId: 7, sessionDate: "2026-09-05", exerciseName: "Unmapped press", exerciseStableKey: null, exerciseIndex: 3, setNumber: 3, reps: 10, resistanceType: "BODYWEIGHT", weightKg: null, bandNominalResistanceKg: null, rir: null, mappingCoverage: "unavailable", projectedToBodyMap: false, anatomyIds: [] },
      ],
    };
    data.sessions = [{ id: 7, sessionDate: "2026-09-05", phaseNumber: 2, sessionIntent: "regular", trainingBlockLabel: null, trainingWeekNumber: null, loadAssessment: {
      status: "not-lighter", source: "automatic", reason: "usual-pattern", actualSetCount: 3, comparableActualSetCount: 3, typicalSetCount: 3, reportedRirSetCount: 2, medianRir: 2, typicalMedianRir: 2, comparableExerciseCount: 1, canAskForManualAssessment: false,
    }, exerciseCount: 3, recordedSetCount: 3 }];

    render(<BodyMapTrainingAnalyticsPanel level="OVERVIEW" months={3} onMonthsChange={vi.fn()} analytics={data} requestState="ready" groupLabel={null} anatomyId={null} anatomyLabel={null} groupReport={null} />);
    expect(screen.getByRole("heading", { name: "Muscle progress" })).toBeTruthy();
    expect(screen.getByText(/Select a muscle on the map/)).toBeTruthy();
    const coverage = screen.getByTestId("body-map-coverage-review");
    expect(coverage.querySelector("summary")?.textContent).toContain("1 sessions · 3 sets");

    await user.click(within(coverage).getByText("Training history"));
    await user.click(screen.getByTestId("coverage-filter-sessions"));
    expect(screen.getByTestId("coverage-filter-sessions").getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByTestId("body-map-source-records")).getByRole("link", { name: "Review session" }).getAttribute("href")).toBe("/training/sessions/7");
    await user.click(within(screen.getByTestId("body-map-source-records")).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("body-map-source-records")).toBeNull();

    await user.click(screen.getByTestId("coverage-filter-recorded"));
    expect(within(screen.getByTestId("body-map-source-records")).getAllByRole("listitem")).toHaveLength(3);
    expect(within(screen.getByTestId("body-map-source-records")).getByText(/Set 1 · 8 reps · 20 kg · RIR 2/)).toBeTruthy();
    expect(within(coverage).queryByText("Partial mappings")).toBeNull();
    expect(within(coverage).queryByText("Sets without mapping")).toBeNull();
    expect(within(screen.getByTestId("body-map-source-records")).queryByText("Not mapped to the Body Map")).toBeNull();
  });

  it("renders an explicit empty source state when a coverage count has no records", async () => {
    const user = userEvent.setup();
    render(<BodyMapTrainingAnalyticsPanel level="OVERVIEW" months={3} onMonthsChange={vi.fn()} analytics={analytics([])} requestState="ready" groupLabel={null} anatomyId={null} anatomyLabel={null} groupReport={null} />);
    await user.click(screen.getByText("Training history"));
    await user.click(screen.getByTestId("coverage-filter-sessions"));
    expect(screen.getByText("No completed source sessions are available.")).toBeTruthy();
    await user.click(screen.getByTestId("coverage-filter-recorded"));
    expect(screen.getByText("No source records are available for this count.")).toBeTruthy();
  });

  it("shows one muscle-level result and keeps all exercise evidence compact and collapsed", () => {
    const data = analytics([20, 20, 22, 22, 24, 24].map((weightKg, index) => session({ id: index + 1, date: dates[index]!, weightKg })));
    renderMuscle(data);

    expect(screen.getByRole("heading", { name: "Chest" })).toBeTruthy();
    expect(screen.getAllByText("Recorded performance is improving")).toHaveLength(2);
    expect(screen.getByText(/1 of 1 exercises show higher typical results/)).toBeTruthy();
    expect(screen.getByText(/Typical load and reps are summarized separately/)).toBeTruthy();
    expect(screen.getByText(/does not measure muscle growth/)).toBeTruthy();
    const exerciseList = screen.getByTestId("body-map-exercise-list") as HTMLDetailsElement;
    expect(exerciseList.open).toBe(false);
    expect(exerciseList.querySelector("summary")?.textContent).toMatch(/Exercises in this period\s*1/);
    const details = screen.getByTestId("body-map-exercise-progress");
    expect(details.querySelector("summary")?.textContent).toMatch(/Load 20 kg · reps 8\s*→\s*Load 24 kg · reps 8/);
    expect((details as HTMLDetailsElement).open).toBe(false);
    expect(screen.queryByText(/RIR\s*[:=]/i)).toBeNull();
    expect(screen.queryByText(/matched set pairs|unmapped sets|mapping coverage/i)).toBeNull();
    expect(screen.getByRole("combobox", { name: "Analysis period" })).toBeTruthy();
  });

  it("includes primary and assisting sets for a selected muscle exactly once with their role", async () => {
    const user = userEvent.setup();
    const data = analytics([20, 20, 22, 22, 24, 24].map((weightKg, index) => session({ id: index + 1, date: dates[index]!, weightKg })));
    const chest = data.groups.find(({ groupId }) => groupId === "chest")!;
    for (const [index, set] of chest.exercises[0]!.sets.entries()) {
      set.directAnatomyIds = index === 0 ? [] : ["pectoralis_major_sternum"];
      set.indirectAnatomyIds = index === 0 ? ["pectoralis_major_sternum"] : [];
    }
    renderMuscle(data, vi.fn(), "pectoralis_major_sternum");

    await user.click(screen.getByTestId("body-map-exercise-list").querySelector("summary")!);
    const exercise = screen.getByTestId("body-map-exercise-progress");
    await user.click(exercise.querySelector("summary")!);
    const rows = within(exercise).getAllByRole("listitem").filter((row) => row.hasAttribute("data-muscle-role"));
    expect(rows).toHaveLength(18);
    expect(rows.filter((row) => row.getAttribute("data-muscle-role") === "assisting")).toHaveLength(1);
    expect(rows[0]?.getAttribute("data-muscle-role")).toBe("assisting");
    expect(rows[0]?.textContent).toContain("Assisting role");
    expect(rows[0]?.textContent).toContain("Set 1");
  });

  it("keeps assisting-only exercises visible when they are not part of progress comparisons", () => {
    const data = analytics([20, 20, 22, 22, 24, 24].map((weightKg, index) => session({ id: index + 1, date: dates[index]!, weightKg })));
    const chest = data.groups.find(({ groupId }) => groupId === "chest")!;
    const assistedExercise = structuredClone(chest.exercises[0]!);
    assistedExercise.stableKey = "flat_dumbbell_fly";
    assistedExercise.exerciseName = "Dumbbell fly";
    assistedExercise.sets = assistedExercise.sets.map((set) => ({
      ...set,
      id: set.id + 10_000,
      directAnatomyIds: [],
      indirectAnatomyIds: ["pectoralis_major_sternum"],
    }));
    chest.exercises.push(assistedExercise);
    renderMuscle(data, vi.fn(), "pectoralis_major_sternum");

    const assistedRows = within(screen.getByTestId("body-map-assisting-sets")).getAllByRole("listitem");
    expect(assistedRows).toHaveLength(18);
    expect(assistedRows.every((row) => row.getAttribute("data-muscle-role") === "assisting")).toBe(true);
    expect(assistedRows[0]?.textContent).toContain("Dumbbell fly");
    expect(assistedRows[0]?.textContent).toContain("Assisting role");
    expect(assistedRows[0]?.querySelector("a")?.getAttribute("href")).toMatch(/^\/training\/sessions\//);
  });

  it("lists every analyzed exercise and keeps its records available when expanded", async () => {
    const user = userEvent.setup();
    const sessions = dates.map((date, index) => ({
      ...session({ id: index + 1, date, weightKg: 20 + index * 2 }),
      exercises: [
        session({ id: index + 1, date, weightKg: 20 + index * 2 }).exercises[0]!,
        {
          ...session({ id: index + 1, date, weightKg: 12 + index * 2, stableKey: "flat_dumbbell_fly", name: "Dumbbell fly" }).exercises[0]!,
          sortOrder: 2,
        },
      ],
    }));
    renderMuscle(analytics(sessions));

    expect(screen.getByText("2")).toBeTruthy();
    const exerciseList = screen.getByTestId("body-map-exercise-list") as HTMLDetailsElement;
    expect(exerciseList.open).toBe(false);
    await user.click(exerciseList.querySelector("summary")!);
    expect(exerciseList.open).toBe(true);
    const exercise = screen.getByText("Dumbbell fly").closest("details") as HTMLDetailsElement;
    expect(exercise.open).toBe(false);
    await user.click(exercise.querySelector("summary")!);
    expect(exercise.open).toBe(true);
    expect(within(exercise).getByText(/summarizes the recorded set results/)).toBeTruthy();
    expect(within(exercise).getByRole("img", { name: "Logged load trend" })).toBeTruthy();
    expect(within(exercise).getAllByRole("link", { name: "Review session" })).toHaveLength(6);
    expect(within(exercise).getAllByRole("listitem").some((item) => item.textContent?.includes("Set 1: 8 reps · 20 kg · RIR 2"))).toBe(true);
    expect(within(exercise).queryByText(/s rest|с відпочинку/)).toBeNull();
    expect(within(exercise).getAllByText(/No sleep record found; this does not mean zero sleep/)).toHaveLength(6);
  });

  it("keeps session, phase, set, and unavailable diary context reviewable alongside trends", async () => {
    const user = userEvent.setup();
    const sessions = dates.map((date, index) => session({
      id: index + 1,
      date,
      weightKg: 20 + index * 2,
      block: index < 3 ? "Base" : "Deload",
      intent: index < 3 ? "regular" : "easy-deload",
    }));
    const data = analytics(sessions);
    data.sessionContexts = [{
      sessionId: 6,
      sessionDate: dates[5]!,
      timeZone: "UTC",
      sleep: { status: "recorded", sleepDate: dates[5]!, totalSleepMinutes: 450, segmentCount: 1, source: ["daily health record"], dateAttribution: "calendar-date" },
      nutrition: { status: "unavailable", date: dates[5]!, caloriesKcal: null, proteinG: null, source: null, updatedAt: null },
    }];
    renderMuscle(data);
    const exerciseList = screen.getByTestId("body-map-exercise-list");
    await user.click(exerciseList.querySelector("summary")!);
    const exercise = screen.getByTestId("body-map-exercise-progress");
    await user.click(exercise.querySelector("summary")!);

    expect(within(exercise).getByLabelText("Direct performance records by phase")).toBeTruthy();
    expect(within(exercise).getByText("Base")).toBeTruthy();
    expect(within(exercise).getByText("Deload")).toBeTruthy();
    expect(within(exercise).getAllByRole("link", { name: "Review session" }).at(-1)?.getAttribute("href"))
      .toMatch(/\/training\/sessions\/6\?exercise=1/);
    expect(within(exercise).getAllByRole("listitem").some((item) => item.textContent?.includes("8 reps · 30 kg · RIR 2"))).toBe(true);
    expect(within(exercise).queryByText(/s rest|с відпочинку/)).toBeNull();
    expect(within(exercise).getByText(/7.5 h · 1 segments · daily health record/)).toBeTruthy();
    expect(within(exercise).getAllByText(/Food-log completeness, personal targets, and 7\/28-day averages are unavailable here/)).toHaveLength(6);
  });

  it("offers the four requested calendar periods", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderMuscle(analytics([]), onChange);
    await user.selectOptions(screen.getByRole("combobox", { name: "Analysis period" }), "6");
    expect(onChange).toHaveBeenCalledWith(6 satisfies BodyMapAnalyticsMonthsV1);
    expect(within(screen.getByRole("combobox")).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "1 month", "2 months", "3 months", "6 months",
    ]);
  });

  it("shows pace intervals as contextual, non-strength evidence", async () => {
    const paceSession = (id: number, date: string, offsetsSeconds: readonly number[]) => {
      const start = Date.parse(`${date}T17:00:00.000Z`);
      const at = new Date(start);
      return {
        id,
        entryMode: "LIVE" as const,
        trainingLocalDate: null,
        effectiveAccountingAt: at,
        matchedWorkout: null,
        webStartedAt: at,
        createdAt: at,
        accountingTimeZone: "UTC",
        sessionIntent: "regular" as const,
        sessionLoadAssessment: "NOT_LIGHTER" as const,
        trainingBlockLabel: "Base",
        trainingWeekNumber: id,
        exercises: [{
          id: id * 10,
          snapshotExerciseName: "Incline dumbbell press",
          sortOrder: 0,
          plannedSets: 3,
          plannedRepsMin: 8,
          plannedRepsMax: 10,
          plannedRir: 2,
          resistanceType: "EXTERNAL_WEIGHT" as const,
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("incline_dumbbell_press_30deg"),
          sourceExerciseCatalog: { stableKey: "incline_dumbbell_press_30deg" },
          sets: offsetsSeconds.map((seconds, index) => ({
            id: id * 100 + index,
            setNumber: index + 1,
            reps: 8,
            weightKg: 20 + id,
            bandNominalResistanceKg: null,
            rir: 2,
            restBeforeSeconds: null,
            completedAt: new Date(start + seconds * 1_000),
          })),
        }],
      };
    };
    const data = analytics([
      paceSession(1, "2026-07-01", [0, 60, 180]),
      paceSession(2, "2026-07-16", [0, 120, 300]),
      paceSession(3, "2026-07-31", [0, 120, 180]),
    ]);
    const groupReport = data.groups.find(({ groupId }) => groupId === "chest")!;
    render(<BodyMapTrainingAnalyticsPanel
      level="GROUP_DETAIL"
      months={3}
      onMonthsChange={vi.fn()}
      analytics={data}
      requestState="ready"
      groupLabel="Chest"
      anatomyId={null}
      anatomyLabel={null}
      groupReport={groupReport}
    />);

    await userEvent.click(screen.getByTestId("body-map-exercise-progress").querySelector("summary")!);

    expect(screen.getByText("Set-completion interval context")).toBeTruthy();
    expect(screen.getByText(/not set duration or a direct strength outcome/)).toBeTruthy();
    expect(screen.getByText(/First half: 60 s \(n=1\); second: 120 s \(n=1\)/)).toBeTruthy();
    expect(screen.getByText(/first half \+60 s; second half \+60 s/)).toBeTruthy();
  });
});
