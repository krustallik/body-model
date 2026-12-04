/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "en", intlLocale: "en-US", setLocale: () => undefined }),
}));

import { BodyMapTrainingAnalyticsPanel } from "@/components/body-map/body-map-training-analytics-panel";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import { buildBodyMapTrainingAnalyticsV1 } from "@/modules/training/body-map-training-analytics-v1";

function session(id: number, date: string, offsetsSeconds: readonly number[]) {
  const start = Date.parse(`${date}T17:00:00.000Z`);
  const at = new Date(start);
  return {
    id,
    entryMode: "LIVE",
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
      resistanceType: "EXTERNAL_WEIGHT",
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
}

describe("Body Map completion-interval pace presentation", () => {
  it("labels paired pace data as context with interval counts and non-strength caveats", async () => {
    const analytics = {
      ...buildBodyMapTrainingAnalyticsV1({
        weeks: 12,
        now: new Date("2026-09-10T00:00:00.000Z"),
        sessions: [
          session(1, "2026-07-01", [0, 60, 180]),
          session(2, "2026-07-16", [0, 120, 300]),
          session(3, "2026-07-31", [0, 120, 180]),
        ],
      }),
      sessionContexts: [],
    };
    const groupReport = analytics.groups.find(({ groupId }) => groupId === "chest")!;
    render(<BodyMapTrainingAnalyticsPanel
      level="GROUP_DETAIL"
      months={3}
      onMonthsChange={vi.fn()}
      analytics={analytics}
      requestState="ready"
      groupLabel="Chest"
      anatomyId={null}
      anatomyLabel={null}
      groupReport={groupReport}
    />);

    const disclosure = screen.getByTestId("body-map-exercise-progress");
    await userEvent.click(disclosure.querySelector("summary")!);

    expect(screen.getByText("Set-completion interval context")).toBeTruthy();
    expect(screen.getByText(/not set duration or a direct strength outcome/)).toBeTruthy();
    expect(screen.getByText(/First half: 60 s \(n=1\); second: 120 s \(n=1\)/)).toBeTruthy();
    expect(screen.getByText(/first half \+60 s; second half \+60 s/)).toBeTruthy();
  });
});
