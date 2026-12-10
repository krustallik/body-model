/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA", setLocale: () => undefined }),
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav>nav</nav>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/training/sessions/11",
  useSearchParams: () => new URLSearchParams(),
}));

import { SessionClient } from "@/app/training/sessions/[id]/session-client";
import {
  ENTRY_MODE,
  MATCH_STATUS,
  RESISTANCE,
  SESSION_STATUS,
  EXERCISE_ORIGIN,
} from "@/modules/training/training.constants";
import type { StrengthSessionDto } from "@/modules/training/training.types";

function completedSession(): StrengthSessionDto {
  return {
    id: 11,
    status: SESSION_STATUS.COMPLETED,
    entryMode: ENTRY_MODE.LIVE,
    revision: 1,
    programId: 2,
    programName: "Тисни",
    programVersionId: 2,
    programVersionNumber: 1,
    webStartedAt: "2026-09-25T15:06:00.000Z",
    webEndedAt: "2026-09-25T16:28:00.000Z",
    matchStatus: MATCH_STATUS.MATCHED,
    matchMethod: "AUTO",
    matchedAt: "2026-09-25T16:28:00.000Z",
    matchedWorkoutId: 63,
    matchedWorkout: {
      id: 63,
      type: "Traditional Strength Training",
      startAt: "2026-09-25T15:05:00.000Z",
      endAt: "2026-09-25T16:28:00.000Z",
      durationMinutes: 83,
      activeEnergyKcal: 775,
      externalId: "x",
    },
    selectedActiveEnergy: {
      kcal: 270,
      source: "bodycast-strength-estimate",
      fullCoverage: true,
    },
    ordinaryTonnageKg: 1000,
    loggedSets: 4,
    plannedSets: 4,
    planCompletionPercent: 100,
    autoAdvanceExercises: false,
    createdAt: "2026-09-25T15:06:00.000Z",
    updatedAt: "2026-09-25T16:28:00.000Z",
    exercises: [{
      id: 101,
      sourceExerciseCatalogId: 1,
      stableKey: "incline_press",
      snapshotExerciseName: "Жим гантелей",
      order: 1,
      plannedSets: 4,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      origin: EXERCISE_ORIGIN.PLANNED,
      muscleMappingSnapshot: null,
      sets: [
        {
          id: 1, sessionExerciseId: 101, setNumber: 1, reps: 8, weightKg: 26,
          bandNominalResistanceKg: null, rir: null, comment: null,
          completedAt: "2026-09-25T15:30:00.000Z",
          createdAt: "2026-09-25T15:30:00.000Z",
          updatedAt: "2026-09-25T15:30:00.000Z",
        },
        {
          id: 2, sessionExerciseId: 101, setNumber: 2, reps: 8, weightKg: 36,
          bandNominalResistanceKg: null, rir: null, comment: null,
          completedAt: null,
          createdAt: "2026-09-25T15:26:00.000Z",
          updatedAt: "2026-09-25T15:26:00.000Z",
        },
        {
          id: 3, sessionExerciseId: 101, setNumber: 3, reps: 8, weightKg: 36,
          bandNominalResistanceKg: null, rir: null, comment: null,
          completedAt: "not-a-time",
          createdAt: "also-bad",
          updatedAt: "2026-09-25T15:22:00.000Z",
        },
      ],
    }],
  };
}

const candidate = {
  id: 77,
  type: "Traditional Strength Training",
  startAt: "2026-09-25T15:05:00.000Z",
  endAt: "2026-09-25T16:28:00.000Z",
  activeEnergyKcal: 500,
  durationMinutes: 83,
  externalId: "candidate-77",
};

function matchPostCalls(fetch: ReturnType<typeof vi.fn>) {
  return fetch.mock.calls.filter(([url, init]) => String(url).endsWith("/match") && init?.method === "POST");
}

describe("session detail panels", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts the chosen candidate workout id from the manual match panel", async () => {
    const session = completedSession();
    session.matchStatus = MATCH_STATUS.UNMATCHED;
    session.matchMethod = "MANUAL";
    session.matchedWorkoutId = null;
    session.matchedWorkout = null;
    const fetch = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/history")) return Response.json({ entries: [] });
      if (url.includes("/match-candidates")) return Response.json({ candidates: [candidate] });
      if (url.endsWith("/match") && init?.method === "POST") return Response.json({ ok: true });
      return Response.json({ session });
    });
    vi.stubGlobal("fetch", fetch);
    render(<SessionClient sessionId={11} />);

    fireEvent.click(await screen.findByRole("button", { name: "Зіставити" }));

    await waitFor(() => expect(matchPostCalls(fetch)).toHaveLength(1));
    const [url, init] = matchPostCalls(fetch)[0]!;
    expect(String(url)).toBe("/api/v1/training/sessions/11/match");
    expect(JSON.parse(String(init?.body))).toEqual({ workoutId: 77 });
  });

  it("posts an explicit unmatched mark from the manual match panel", async () => {
    const session = completedSession();
    const fetch = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/history")) return Response.json({ entries: [] });
      if (url.includes("/match-candidates")) return Response.json({ candidates: [] });
      if (url.endsWith("/match") && init?.method === "POST") return Response.json({ ok: true });
      return Response.json({ session });
    });
    vi.stubGlobal("fetch", fetch);
    render(<SessionClient sessionId={11} />);

    fireEvent.click(await screen.findByRole("button", { name: "Позначити без зіставлення" }));

    await waitFor(() => expect(matchPostCalls(fetch)).toHaveLength(1));
    expect(JSON.parse(String(matchPostCalls(fetch)[0]![1]?.body))).toEqual({ workoutId: null });
  });
});
