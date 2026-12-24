/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA", setLocale: () => undefined }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/training/sessions/48",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav>nav</nav>,
}));

vi.mock("@/app/training/set-create-operation-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/training/set-create-operation-store")>();
  return {
    ...actual,
    listSetCreateOperations: async () => [],
    listStepperCreateOperations: async () => [],
    markStepperCreateOperationTombstoned: async () => null,
    markStepperCreateOperationRejected: async () => null,
    replaceStepperCreateOperation: async () => undefined,
    storeStepperCreateOperation: async () => undefined,
    removeStepperCreateOperation: async () => undefined,
  };
});

import { TrainingClient } from "@/app/training/training-client";
import { WatchStrengthGate } from "@/app/training/watch-switched-off-notice";
import { SessionClient } from "@/app/training/sessions/[id]/session-client";
import { SessionPlanEditorClient } from "@/app/training/sessions/[id]/plan/session-plan-editor-client";
import { ManualRetrospectiveClient } from "@/app/training/manual-retrospective/manual-retrospective-client";
import { ENTRY_MODE, EXERCISE_ORIGIN, MATCH_STATUS, RESISTANCE, SESSION_STATUS } from "@/modules/training/training.constants";
import type { HealthSyncPreferences } from "@/modules/profile/profile.preferences";

function makeSession() {
  return {
    id: 48,
    status: SESSION_STATUS.COMPLETED,
    entryMode: ENTRY_MODE.LIVE,
    programId: 2,
    programName: "Тягни",
    programVersionId: 5,
    programVersionNumber: 1,
    webStartedAt: "2026-11-22T10:23:00.000Z",
    webEndedAt: "2026-11-22T11:58:00.000Z",
    trainingLocalDate: "2026-11-22",
    matchStatus: MATCH_STATUS.PENDING,
    matchMethod: null,
    matchedWorkoutId: null,
    matchedWorkout: null,
    ordinaryTonnageKg: 1200,
    exercises: [{
      id: 101,
      sourceExerciseCatalogId: 10,
      stableKey: "pull_up_bar",
      snapshotExerciseName: "Підтягування на перекладині",
      order: 0,
      plannedSets: 3,
      resistanceType: RESISTANCE.BODYWEIGHT,
      origin: EXERCISE_ORIGIN.PLANNED,
      sets: [{
        id: 501,
        sessionExerciseId: 101,
        setNumber: 1,
        reps: 9,
        weightKg: null,
        bandNominalResistanceKg: null,
        rir: 0,
        restBeforeSeconds: null,
        comment: null,
        completedAt: "2026-11-22T10:30:00.000Z",
        loadAccountingOverride: null,
      }],
    }],
  };
}

function stubTrainingEndpoints(preferences: Partial<HealthSyncPreferences>) {
  const session = makeSession();
  const programs = [{
    id: 2,
    name: "Тягни",
    archivedAt: null,
    currentVersionId: 5,
    currentVersionNumber: 1,
    exerciseCount: 1,
    createdAt: "2026-09-01T10:00:00.000Z",
    updatedAt: "2026-09-01T10:00:00.000Z",
  }];
  const recentSession = {
    id: 48,
    status: SESSION_STATUS.COMPLETED,
    entryMode: ENTRY_MODE.LIVE,
    programId: 2,
    programName: "Тягни",
    webStartedAt: "2026-11-22T10:23:00.000Z",
    webEndedAt: "2026-11-22T11:58:00.000Z",
    occurrenceAt: "2026-11-22T10:23:00.000Z",
    matchStatus: MATCH_STATUS.AMBIGUOUS,
    matchMethod: null,
    matchedWorkoutId: null,
    planCompletionPercent: 33,
  };
  const stepper = {
    id: 120,
    type: "Stair Climbing",
    startAt: "2026-11-22T15:25:00.000Z",
    endAt: "2026-11-22T15:44:00.000Z",
    durationMinutes: 19,
    activeEnergyKcal: 160,
    manualStepCount: 1400,
    source: "manual",
    syncProtected: false,
    editable: true,
    reconciliationStatus: "pending",
    reconciliationPeerWorkoutId: 999,
    reconciliationRole: "manual",
    reconciliationGroupId: 77,
  };

  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo) => {
    const url = String(input);
    if (url.includes("/api/v1/profile")) {
      return Response.json({ profile: { healthSyncPreferences: preferences } });
    }
    if (url.includes("/sessions/active")) return Response.json({ session: null });
    if (url.includes("/sessions/recent")) return Response.json({ sessions: [recentSession] });
    if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [recentSession] });
    if (url.includes("/stepper-workouts")) return Response.json({ workouts: [stepper] });
    if (url.includes("/sessions/48/accounting/context")) {
      return Response.json({ bodyweightWeighInCurrent: false });
    }
    if (url.includes("/sessions/48/match-candidates")) return Response.json({ candidates: [] });
    if (url.includes("/sessions/48")) return Response.json({ session });
    if (url.includes("/programs")) return Response.json({ programs });
    if (url.includes("/exercises")) {
      return Response.json({
        exercises: [{
          id: 10,
          name: "Підтягування на перекладині",
          stableKey: "pull_up_bar",
          isActive: true,
          archivedAt: null,
          muscleMapping: null,
          loadAccountingConfig: null,
        }],
      });
    }
    return new Response("not found", { status: 404 });
  }));
}

describe("Training pages across all health-sync preference combinations", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/training");
    window.sessionStorage.clear();
  });

  it("works cleanly when all phone sync and non-training switches are OFF", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/training?startModal=stepper");
    stubTrainingEndpoints({
      healthSyncEnabled: false,
      weightTracking: false,
      bodyFatTracking: false,
      stepsTracking: false,
      nutritionTracking: false,
      trainingTracking: true,
      workTracking: false,
      watchForStrengthTraining: false,
      stepperSync: false,
      heartRate: false,
      restingHeartRate: false,
      sleepDuration: false,
      sleepPhases: false,
      walkingDistance: false,
      walkingSpeedSync: false,
    });

    render(<TrainingClient />);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Історія Garmin" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Додати степер" })).toBeNull();
    expect(screen.queryByRole("region", { name: /Увага/i })).toBeNull();

    // Even with stale ?startModal=stepper in URL, falls back cleanly to Program chooser when stepper is OFF.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Тягни")).toBeTruthy();
    expect(within(dialog).queryByLabelText("Тривалість степера")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Закрити вікно старту" }));

    // Day modal hides Garmin match badge, reconciliation notices, and "+ Додати степер".
    const dayBtn = await screen.findByRole("button", { name: /22 лист\. 2026 р\.: Тягни/i });
    await user.click(dayBtn);
    const dayModal = await screen.findByRole("dialog");
    expect(within(dayModal).getByRole("link", { name: "Тягни" })).toBeTruthy();
    expect(within(dayModal).queryByText(/Підтвердити пару/i)).toBeNull();
    expect(within(dayModal).queryByRole("button", { name: /\+ Додати степер/i })).toBeNull();
    expect(within(dayModal).getByRole("link", { name: /\+ Записати силове/i })).toBeTruthy();
  });

  it("works cleanly when steps, heart rate, sleep, distance, walking speed, and work are OFF while watch & stepper stay ON", async () => {
    const user = userEvent.setup();
    stubTrainingEndpoints({
      healthSyncEnabled: true,
      stepsTracking: false,
      heartRate: false,
      restingHeartRate: false,
      sleepDuration: false,
      sleepPhases: false,
      walkingDistance: false,
      walkingSpeedSync: false,
      workTracking: false,
      weightTracking: false,
      bodyFatTracking: false,
      watchForStrengthTraining: true,
      stepperSync: true,
      trainingTracking: true,
    });

    render(<TrainingClient />);
    expect(await screen.findByRole("link", { name: "Історія Garmin" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Додати степер" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Почати тренування/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: /Силове тренування/i })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /^Степер/i })).toBeTruthy();
  });

  it("renders WatchStrengthGate notice, SessionClient, SessionPlanEditorClient, and ManualRetrospectiveClient cleanly when watch & sensors are OFF", async () => {
    stubTrainingEndpoints({
      healthSyncEnabled: false,
      stepsTracking: false,
      heartRate: false,
      sleepDuration: false,
      walkingDistance: false,
      walkingSpeedSync: false,
      watchForStrengthTraining: false,
      stepperSync: false,
      weightTracking: false,
    });

    const gate = render(<WatchStrengthGate><div>hidden</div></WatchStrengthGate>);
    expect(await screen.findByText("Силові з годинника вимкнено")).toBeTruthy();
    expect(screen.queryByText("hidden")).toBeNull();
    gate.unmount();

    const sessionView = render(<SessionClient sessionId={48} />);
    expect(await screen.findByText("Підтягування на перекладині")).toBeTruthy();
    expect(screen.queryByText("Garmin / пристрій")).toBeNull();
    expect(screen.queryByText("Ручне зіставлення")).toBeNull();
    sessionView.unmount();

    const planEditor = render(<SessionPlanEditorClient sessionId={48} />);
    expect(await screen.findByText("Вправи поточного тренування")).toBeTruthy();
    expect(screen.getByText("Записано 1 підхід")).toBeTruthy();
    planEditor.unmount();

    render(<ManualRetrospectiveClient />);
    expect(await screen.findByText("Записати тренування")).toBeTruthy();
    expect(screen.getByRole("button", { name: "За програмою" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Без програми" })).toBeTruthy();
  });
});
