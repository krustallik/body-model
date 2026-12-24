/** @vitest-environment jsdom */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockI18n = vi.hoisted(() => ({ locale: "en" }));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={String(href)} {...props}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/goal",
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav data-testid="app-nav" />,
}));

vi.mock("@/components/help-tip", () => ({
  HelpTip: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/model-state-source", () => ({
  ModelStateSource: ({ value }: { value: string }) => <span>{value}</span>,
}));

vi.mock("@/app/forecast/forecast-chart", () => ({
  ForecastChart: ({ history, observedWeights, historyWindowDays, metric, target }: { history?: Array<{ filteredWeightKg?: number | null }>; observedWeights?: Array<{ bodyFatPercent?: number | null }>; historyWindowDays?: number | null; metric?: string; target?: unknown }) => (
    <div data-testid="goal-forecast-chart" data-history-window={historyWindowDays ?? "full"} data-model-count={history?.filter((day) => day.filteredWeightKg != null).length ?? 0} data-observed-count={observedWeights?.length ?? 0} data-observed-fat-count={observedWeights?.filter((day) => day.bodyFatPercent != null).length ?? 0} data-metric={metric} data-has-target={target ? "true" : "false"} />
  ),
}));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: mockI18n.locale, intlLocale: mockI18n.locale === "uk" ? "uk-UA" : "en-US", setLocale: () => undefined }),
}));

import { GoalClient } from "@/app/goal/goal-client";
import type { ModelStatusDto } from "@/modules/model-episodes/model-episode.types";
import type { GoalPlanningResponse } from "@/modules/model-goal-planning/goal-planning.types";
import { GOAL_SETTINGS_KEY } from "@/modules/browser-settings/versioned-settings";
import { goalSettingsFromForm } from "@/modules/browser-settings/planning-settings";
import { defaultGoalForm } from "@/modules/model-goal-planning/goal-planning-ui";

function modelStatus(overrides: Partial<ModelStatusDto> = {}): ModelStatusDto {
  return {
    episodeId: 1,
    episodeStartDate: "2026-07-01",
    timezone: "Europe/Bratislava",
    productionCurrent: true,
    productionDirtyFromDate: null,
    latestModeledDate: "2026-08-24",
    modelVersion: "bodycast-physiology-v6",
    calibrationStatus: "fully-calibrated",
    personalOffsetKcalPerDay: 0,
    activityCalibration: 1,
    daysModeled: 55,
    incompleteDays: 0,
    observedNutritionDays: 50,
    imputedNutritionDays: 5,
    unbridgeableNutritionDays: 0,
    currentPredictedWeightKg: 80,
    currentFilteredWeightKg: 80,
    currentFatMassKg: 16,
    currentLeanTissueKg: 45,
    currentDynamicRmrKcalPerDay: 1700,
    currentModeledTdeeKcalPerDay: 2400,
    continuityStatus: "resolved",
    lastResolvedDate: "2026-08-24",
    recoveryRequired: false,
    unknownIntervalCount: 0,
    unresolvedDayCount: 0,
    postGapObservedDayCount: 0,
    unknownIntervals: [],
    ...overrides,
  };
}

function solvedGoal(): GoalPlanningResponse {
  return {
    status: "solved",
    solverStatus: "solved",
    solverVersion: "bodycast-target-solver-v1",
    modelVersion: "bodycast-physiology-v6",
    forecastVersion: "bodycast-forecast-v1",
    recoveryVersion: null,
    reason: null,
    goal: { metric: "weightKg", targetValueKg: 78, goalDate: "2026-12-01", horizonDays: 99 },
    control: {
      solvedCaloriesKcal: 2_100,
      constraintBoundary: null,
      boundaryReason: null,
    },
    terminal: {
      date: "2026-12-01",
      mean: 78, p05: 76, p25: 77, median: 78, p75: 79, p95: 80,
      targetErrorKg: 0,
      attainment: {
        direction: "loss",
        definition: "at-or-below-target",
        probability: 0.55,
        successes: 280,
        sampleCount: 512,
        probabilityMonteCarloInterval: {
          confidenceLevel: 0.95, lower: 0.5, upper: 0.6, method: "wilson-score",
        },
      },
    },
    feasibility: null,
    assumptions: {
      constraints: { minCaloriesKcal: 1_600, maxCaloriesKcal: 2_400 },
      scenarioMode: "target-centered",
      nutritionPolicy: "proportional-template",
      referenceNutrition: { caloriesKcal: 2_200, proteinG: 150, fatG: 70, carbsG: 200 },
      activity: {
        outsideWorkWalkingDistanceKm: 5,
        averageWalkingSpeedKmh: 5,
        defaultStrengthTrainingMinutes: 45,
        strengthByWeekday: null,
        defaultOccupation: [],
        scheduledOccupationDayCount: 0,
      },
    },
    numerical: {
      practicalResolutionKcal: 50,
      forecastQuality: "standard",
      solverToleranceKg: 0.05,
      goalToleranceKg: 0.5,
      localSensitivityKgPer100Kcal: 0.12,
      robustnessClassification: "stable",
      predictiveSpread90Kg: 4,
    },
    provenance: {
      initialStateQuality: "deterministic",
      forecastStatus: "ok",
    },
    warnings: [],
    forecast: null,
  };
}

function unreliableGoal(): GoalPlanningResponse {
  const result = solvedGoal();
  return {
    ...result,
    status: "initial-state-unreliable",
    solverStatus: "initial-state-unreliable",
    reason: "current-state-uncertainty-exceeds-supported-limit",
    control: { solvedCaloriesKcal: null, constraintBoundary: null, boundaryReason: null },
    terminal: null,
    numerical: {
      solverToleranceKg: result.numerical.solverToleranceKg,
      goalToleranceKg: result.numerical.goalToleranceKg,
      practicalResolutionKcal: null,
      localSensitivityKgPer100Kcal: null,
      robustnessClassification: null,
      forecastQuality: null,
      predictiveSpread90Kg: null,
    },
    provenance: { initialStateQuality: "degenerate", forecastStatus: null },
    warnings: ["initial-state-unreliable"],
    forecast: null,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("GoalClient interaction", () => {
  it("waits for a pending generation then automatically restores the goal form", async () => {
    let reads = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBeUndefined();
      if (String(input).includes("/api/forecast/context")) {
        return jsonResponse(++reads === 1
          ? { error: "model_refresh_pending" }
          : { status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] }, reads === 1 ? 503 : 200);
      }
      return jsonResponse({ profile: { timezone: "Europe/Bratislava" } });
    });
    vi.stubGlobal("fetch", fetch);
    render(<GoalClient />);
    await waitFor(() => expect(reads).toBe(2), { timeout: 5000 });
    expect(await screen.findByLabelText(/Target weight/)).toBeTruthy();
  }, 6000);

  beforeEach(() => {
    mockI18n.locale = "en";
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    } });
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists what a first model still needs instead of asking for history", async () => {
    mockI18n.locale = "uk";
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return Promise.resolve(jsonResponse({ error: "no_active_episode", prerequisites: { missingProfileFields: ["dateOfBirth"], weighInCount: 0 } }, 404));
      }
      return Promise.resolve(jsonResponse({ profile: null }));
    }));
    render(<GoalClient />);
    expect(await screen.findByText("Активної моделі ще немає")).toBeTruthy();
    expect(screen.getByText("У профілі бракує: дата народження.")).toBeTruthy();
    expect(screen.getByText("Немає жодного зважування.")).toBeTruthy();
    expect(screen.getByText(/загальними формулами/)).toBeTruthy();
    expect(screen.queryByText(/додайте історичні дані/i)).toBeNull();
  });

  it("does not apply an old context when its profile request resolves after a locale change", async () => {
    let resolveOldProfile!: (response: Response) => void;
    const oldProfile = new Promise<Response>((resolve) => { resolveOldProfile = resolve; });
    let profileCalls = 0;
    let contextCalls = 0;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/profile")) {
        profileCalls += 1;
        return profileCalls === 1 ? oldProfile : Promise.resolve(jsonResponse({ profile: null }));
      }
      if (url.includes("/api/forecast/context")) {
        contextCalls += 1;
        return Promise.resolve(mockI18n.locale === "uk"
          ? jsonResponse({ error: "no_active_episode" }, 404)
          : jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] }));
      }
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    }));

    const view = render(<GoalClient />);
    await waitFor(() => expect(contextCalls).toBe(1));
    await waitFor(() => expect(profileCalls).toBe(1));
    mockI18n.locale = "uk";
    view.rerender(<GoalClient />);
    expect(await screen.findByText("Активної моделі ще немає")).toBeTruthy();
    expect(profileCalls).toBe(1);

    await act(async () => {
      resolveOldProfile(jsonResponse({ profile: null }));
      await oldProfile;
    });

    expect(screen.getByText("Активної моделі ще немає")).toBeTruthy();
    expect(screen.queryByText(/Latest modeled day:/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Calculate scenario" })).toBeNull();
  });

  it("restores scenario inputs but ignores legacy manual nutrition and keeps its template internal", async () => {
    const form = {
      ...defaultGoalForm("2026-08-24", 80, "2026-08-24"),
      targetWeightKg: "77.4",
      goalDate: "2026-11-22",
      minCaloriesKcal: "1650",
      maxCaloriesKcal: "2550",
      mode: "fixed" as const,
      plan: {
        ...defaultGoalForm("2026-08-24", 80, "2026-08-24").plan,
        averageStepsPerDay: 9100,
        strengthDaysPerWeek: 4,
        strengthTrainingMinutes: 55,
        otherTrainingDaysPerWeek: 2,
        otherTrainingMinutes: 35,
        plannedWork: true,
        workDaysPerWeek: 4,
        workCategory: "manualModerate" as const,
        shiftHours: 7.5,
        breakHours: 0.75,
      },
    };
    const settings = goalSettingsFromForm(form, { caloriesKcal: 2345, proteinG: 165, fatG: 80, carbsG: 250 });
    localStorage.setItem(GOAL_SETTINGS_KEY, JSON.stringify({ version: 1, settings }));
    let posted: Record<string, unknown> | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (String(input).includes("/api/goal") && init?.method === "POST") {
        posted = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(solvedGoal());
      }
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    }));
    render(<GoalClient />);
    await screen.findByText(/Latest modeled day:/i);
    expect((screen.getByLabelText(/Target weight/) as HTMLInputElement).value).toBe("77.4");
    expect((screen.getByLabelText(/Goal date/) as HTMLInputElement).value).toBe("2026-11-22");
    expect((screen.getByLabelText(/Minimum calories/) as HTMLInputElement).value).toBe("1650");
    expect((screen.getByLabelText(/Maximum energy/) as HTMLInputElement).value).toBe("2550");
    expect((screen.getByLabelText(/Average steps/) as HTMLInputElement).value).toBe("9100");
    expect((screen.getByLabelText(/Strength sessions/) as HTMLInputElement).value).toBe("4");
    expect((screen.getByLabelText(/Other training.*per week/) as HTMLInputElement).value).toBe("2");
    expect((screen.getByLabelText("I have work days") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(/Work type/) as HTMLSelectElement).value).toBe("manualModerate");
    expect(screen.queryByText("Recommended nutrition")).toBeNull();
    expect(screen.queryByText("Adjust nutrition manually")).toBeNull();
    expect(screen.queryByLabelText(/Starting calories/)).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(posted).toBeTruthy());
    expect(await screen.findByText("Recommended nutrition")).toBeTruthy();
    expect(screen.queryByText("Forecast accuracy is not yet sufficiently validated")).toBeNull();
    expect(screen.queryByText("Submitted assumptions")).toBeNull();
    const request = posted as unknown as { goal: { targetValueKg: number; goalDate: string }; constraints: { minCaloriesKcal: number; maxCaloriesKcal: number }; scenarioTemplate: { mode: string; schedule: { defaultDay: { nutrition: { caloriesKcal: number } }; byDate: Record<string, { occupation?: Array<{ category: string }> }> } } };
    expect(request.goal).toMatchObject({ targetValueKg: 77.4, goalDate: "2026-11-22" });
    expect(request.constraints).toMatchObject({ minCaloriesKcal: 1650, maxCaloriesKcal: 2550 });
    expect(request.scenarioTemplate.mode).toBe("fixed");
    expect(request.scenarioTemplate.schedule.defaultDay.nutrition.caloriesKcal).toBe(2400);
    expect(Object.values(request.scenarioTemplate.schedule.byDate).flatMap((day) => day.occupation ?? []).some((job) => job.category === "manualModerate")).toBe(true);
  });

  it("reset restores scenario defaults and removes only the goal settings key", async () => {
    localStorage.setItem("bodycast.forecast.settings.v1", "keep");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("/api/forecast/context")
      ? jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] })
      : jsonResponse({ error: "optional profile unavailable" }, 404)));
    const user = userEvent.setup();
    render(<GoalClient />);
    await screen.findByText(/Latest modeled day:/i);
    await user.clear(screen.getByLabelText(/Target weight/));
    await user.type(screen.getByLabelText(/Target weight/), "78.5");
    expect(localStorage.getItem(GOAL_SETTINGS_KEY)).toContain('"targetWeightKg":"78.5"');
    await user.click(screen.getByRole("button", { name: "Reset settings" }));
    expect(localStorage.getItem(GOAL_SETTINGS_KEY)).toBeNull();
    expect(localStorage.getItem("bodycast.forecast.settings.v1")).toBe("keep");
    expect((screen.getByLabelText(/Target weight/) as HTMLInputElement).value).toBe("77");
  });

  it("does not crash or open the planner when latestModeledDate is null", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({
          status: modelStatus({ latestModeledDate: null }),
          latestCompletedLocalDate: "2026-08-24",
          history: [],
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    render(<GoalClient />);
    await waitFor(() => {
      expect(screen.getByText("No modeled state yet")).toBeTruthy();
    });
    expect(screen.queryByText("Target and date")).toBeNull();
    expect(screen.queryByRole("button", { name: "Calculate scenario" })).toBeNull();
    expect(screen.getByText(/latest modeled day is not available/i)).toBeTruthy();
  });

  it("shows the expected no-active-model state and navigation without writing saved settings", async () => {
    const saved = JSON.stringify({ version: 1, settings: { keep: true } });
    localStorage.setItem(GOAL_SETTINGS_KEY, saved);
    let profileCalls = 0;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("/api/forecast/context")) return Promise.resolve(jsonResponse({ error: "no_active_episode" }, 404));
      if (String(input).includes("/api/v1/profile")) {
        profileCalls += 1;
        return new Promise<Response>(() => undefined);
      }
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    }));

    render(<GoalClient />);
    expect(await screen.findByText("No active model yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open History" }).getAttribute("href")).toBe("/history");
    expect(screen.getByRole("link", { name: /Open Forecast/ }).getAttribute("href")).toBe("/forecast");
    expect(screen.queryByRole("button", { name: "Calculate scenario" })).toBeNull();
    expect(profileCalls).toBe(0);
    expect(localStorage.getItem(GOAL_SETTINGS_KEY)).toBe(saved);
  });

  it("shows the planner while optional profile and measurement enrichment are pending", async () => {
    let resolveProfile!: (response: Response) => void;
    const pendingProfile = new Promise<Response>((resolve) => { resolveProfile = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) return Promise.resolve(jsonResponse({
        status: modelStatus(),
        latestCompletedLocalDate: "2026-08-24",
        history: [],
        observedWeights: [{ date: "2026-08-24", weightKg: 80, filteredWeightKg: 80, bodyFatPercent: null }],
      }));
      if (url.includes("/api/v1/profile")) return pendingProfile;
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<GoalClient />);
    expect(await screen.findByRole("button", { name: "Calculate scenario" })).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/v1/profile"))).toBe(true);
    });
    const targetWeight = screen.getByLabelText(/Target weight/) as HTMLInputElement;
    await user.clear(targetWeight);
    await user.type(targetWeight, "77.5");

    await act(async () => {
      resolveProfile(jsonResponse({ profile: { sex: "female", dateOfBirth: "1990-01-01", heightCm: 170 } }));
      await pendingProfile;
    });

    expect((screen.getByLabelText(/Target weight/) as HTMLInputElement).value).toBe("77.5");
    expect(screen.getByRole("button", { name: "Calculate scenario" })).toBeTruthy();
  });

  it("keeps a completed result bound to its inputs when optional profile data arrives late", async () => {
    let resolveProfile!: (response: Response) => void;
    const pendingProfile = new Promise<Response>((resolve) => { resolveProfile = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return Promise.resolve(jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] }));
      }
      if (url.includes("/api/v1/profile")) return pendingProfile;
      if (url.includes("/api/goal") && init?.method === "POST") return Promise.resolve(jsonResponse(solvedGoal()));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<GoalClient />);

    await user.click(await screen.findByRole("button", { name: "Calculate scenario" }));
    const nutritionResult = await screen.findByRole("region", { name: "Recommended nutrition" });
    const resultBeforeProfile = nutritionResult.textContent;

    await act(async () => {
      resolveProfile(jsonResponse({ profile: { sex: "female", dateOfBirth: "1990-01-01", heightCm: 170 } }));
      await pendingProfile;
    });

    expect(screen.getByRole("region", { name: "Recommended nutrition" }).textContent).toBe(resultBeforeProfile);
    expect(screen.getByRole("button", { name: "Calculate scenario" })).toBeTruthy();
  });

  it("shows a retryable context-load error and retries a failed server request", async () => {
    let contextRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/forecast/context")) {
        contextRequests += 1;
        return contextRequests === 1
          ? jsonResponse({ error: "internal_error" }, 500)
          : jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      }
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    }));
    const user = userEvent.setup();

    render(<GoalClient />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Could not load model state. Check your connection and try again.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Calculate scenario" })).toBeTruthy();
    expect(contextRequests).toBe(2);
  });

  it("hides the previously loaded planner after a later request reports no active episode", async () => {
    let contextRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/forecast/context")) {
        contextRequests += 1;
        return contextRequests === 1
          ? jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] })
          : jsonResponse({ error: "no_active_episode" }, 404);
      }
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    }));
    const { rerender } = render(<GoalClient />);
    expect(await screen.findByRole("button", { name: "Calculate scenario" })).toBeTruthy();

    mockI18n.locale = "uk";
    rerender(<GoalClient />);
    expect(await screen.findByText("Активної моделі ще немає")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Calculate scenario" })).toBeNull();
    expect(contextRequests).toBe(2);
  });

  it("does not reuse an earlier locale's ready context when switching back during a pending request", async () => {
    let resolveSecondContext!: (response: Response) => void;
    let resolveThirdContext!: (response: Response) => void;
    const secondContext = new Promise<Response>((resolve) => { resolveSecondContext = resolve; });
    const thirdContext = new Promise<Response>((resolve) => { resolveThirdContext = resolve; });
    let contextRequests = 0;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("/api/forecast/context")) {
        contextRequests += 1;
        if (contextRequests === 1) return Promise.resolve(jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] }));
        return contextRequests === 2 ? secondContext : thirdContext;
      }
      return Promise.resolve(jsonResponse({ error: "optional profile unavailable" }, 404));
    }));

    const view = render(<GoalClient />);
    expect(await screen.findByRole("button", { name: "Calculate scenario" })).toBeTruthy();
    mockI18n.locale = "uk";
    view.rerender(<GoalClient />);
    await waitFor(() => expect(contextRequests).toBe(2));
    mockI18n.locale = "en";
    view.rerender(<GoalClient />);
    await waitFor(() => expect(contextRequests).toBe(3));

    expect(screen.getByText("Loading current model state")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Calculate scenario" })).toBeNull();
    await act(async () => {
      resolveThirdContext(jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] }));
      await thirdContext;
    });
    expect(await screen.findByRole("button", { name: "Calculate scenario" })).toBeTruthy();
    await act(async () => {
      resolveSecondContext(jsonResponse({ error: "no_active_episode" }, 404));
      await secondContext;
    });
    expect(screen.getByRole("button", { name: "Calculate scenario" })).toBeTruthy();
  });

  it("ignores a pending context response after unmount", async () => {
    let resolveContext!: (response: Response) => void;
    const pendingContext = new Promise<Response>((resolve) => { resolveContext = resolve; });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/api/forecast/context")
      ? pendingContext
      : Promise.resolve(jsonResponse({ error: "optional profile unavailable" }, 404))));
    const { unmount } = render(<GoalClient />);
    unmount();
    await act(async () => {
      resolveContext(jsonResponse({ error: "internal_error" }, 500));
      await pendingContext;
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens the planner for a valid modeled date and renders solver success", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      }
      if (url.includes("/api/goal") && init?.method === "POST") {
        return jsonResponse(solvedGoal());
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    const user = userEvent.setup();
    render(<GoalClient />);
    await waitFor(() => {
      expect(screen.getByText(/Latest modeled day:/i)).toBeTruthy();
    });
    expect(screen.queryByText("Recommended nutrition")).toBeNull();
    expect(screen.queryByLabelText(/Starting calories/)).toBeNull();
    expect(screen.getByRole("button", { name: "Calculate scenario" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => {
      expect(screen.getByText("Recommended nutrition")).toBeTruthy();
    });
    expect(screen.getByText(/Calories selected by the solver/)).toBeTruthy();
    expect(screen.getByText(/Protein is based on fat-free mass of 64 kg/i)).toBeTruthy();
    expect(screen.queryByText(/not account for body composition/i)).toBeNull();
    expect(screen.getByText("2,100")).toBeTruthy();
    // 2,100 kcal against ~2,400 kcal expenditure is a deficit, so protein is raised above the maintenance 131 g.
    expect(screen.getByText("160")).toBeTruthy();
    expect(screen.getByText(/Deficit: protein is raised to protect muscle/i)).toBeTruthy();
    expect(screen.getAllByText("Flexible scenario")).toHaveLength(1);
    expect(screen.queryByText("Quality and limitations")).toBeNull();
    expect(screen.queryByText("Target attainment")).toBeNull();
    expect(screen.queryByText("Estimate precision")).toBeNull();
    expect(screen.queryByText("Planning result")).toBeNull();
    expect(screen.queryByText("Median trajectory is near the target")).toBeNull();
    expect(screen.queryByLabelText(/Minimum protein/)).toBeNull();
    expect(screen.queryByText("Optional macronutrient bounds")).toBeNull();
    expect(screen.queryByText("target-centered")).toBeNull();
  });

  it("prevents a second goal solve while the first request is still pending", async () => {
    let resolveFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const posts: RequestInit[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return Promise.resolve(jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] }));
      }
      if (url.includes("/api/goal") && init?.method === "POST") {
        posts.push(init);
        return firstResponse;
      }
      return Promise.resolve(jsonResponse({ error: "optional profile unavailable" }, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<GoalClient />);
    await user.click(await screen.findByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(posts).toHaveLength(1));

    expect((screen.getByRole("button", { name: "Calculating scenario…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(posts).toHaveLength(1);

    await act(async () => {
      resolveFirst(jsonResponse(solvedGoal()));
      await firstResponse;
      await Promise.resolve();
    });
    expect(await screen.findByText("Recommended nutrition")).toBeTruthy();
    expect(screen.getByText("2,100")).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  it("shows how far the search is and stops it on request", async () => {
    let send!: (line: unknown) => void;
    let stopped = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      }
      if (url.includes("/api/goal") && init?.method === "POST") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            send = (line) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
            init.signal?.addEventListener("abort", () => {
              stopped = true;
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        });
        return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
      }
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<GoalClient />);

    await user.click(await screen.findByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(send).toBeTypeOf("function"));
    act(() => send({ progress: 0.42 }));
    expect(await screen.findByText("42%")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Calculate scenario" }) as HTMLButtonElement).disabled).toBe(false));
    expect(stopped).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2));
    act(() => send({ progress: 0.5 }));
    act(() => send({ status: 200, body: solvedGoal() }));
    expect(await screen.findByText("Recommended nutrition")).toBeTruthy();
  });

  it("uses the completed-local-day boundary for defaults and rejects early dates before POST", async () => {
    const postBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({
          status: modelStatus({ latestModeledDate: "2026-06-10" }),
          latestCompletedLocalDate: "2026-09-29",
          history: [],
        });
      }
      if (url.includes("/api/goal") && init?.method === "POST") {
        postBodies.push(JSON.parse(String(init.body)));
        return jsonResponse(solvedGoal());
      }
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<GoalClient />);
    const dateInput = await screen.findByLabelText(/Goal date/) as HTMLInputElement;
    expect(dateInput.value).toBe("2026-12-28");
    expect(dateInput.min).toBe("2026-09-30");

    fireEvent.change(dateInput, { target: { value: "2026-09-29" } });
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    expect(await screen.findByText(/latest completed local day/i)).toBeTruthy();
    expect(postBodies).toHaveLength(0);

    fireEvent.change(dateInput, { target: { value: "2026-09-30" } });
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(postBodies).toHaveLength(1));
    expect((postBodies[0] as { goal: { goalDate: string } }).goal.goalDate).toBe("2026-09-30");
  });

  it("explains an unreliable current state without exposing solver text or inventing result values", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (url.includes("/api/goal") && init?.method === "POST") return jsonResponse(unreliableGoal());
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    const user = userEvent.setup();
    render(<GoalClient />);
    await screen.findByText(/Latest modeled day:/i);
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));

    expect(await screen.findByText("Current state is not reliable enough")).toBeTruthy();
    expect(screen.getByText(/BodyCast does not show forecast values when the current model state is not reliable enough/i)).toBeTruthy();
    expect(screen.queryByText(/The current model state is not reliable enough for forecasting\./i)).toBeNull();
    expect(screen.queryByText("current-state-uncertainty-exceeds-supported-limit")).toBeNull();
    expect(screen.queryByText("initial-state-unreliable")).toBeNull();
    expect(screen.queryByText("target-centered")).toBeNull();
    expect(screen.queryByTestId("goal-forecast-chart")).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("passes measured scale readings and filtered historical model estimates to the shared forecast chart", async () => {
    const chartResult = { ...solvedGoal(), forecast: {} as NonNullable<GoalPlanningResponse["forecast"]> };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) return jsonResponse({
        status: modelStatus(),
        latestCompletedLocalDate: "2026-08-24",
        history: [
          { date: "2026-08-23", modeledWeightKg: 80.4, filteredWeightKg: 80.1, fatMassKg: 16, leanTissueKg: 45, glycogenAssociatedMassKg: 1, dataQuality: "complete" },
          { date: "2026-08-24", modeledWeightKg: 80.2, filteredWeightKg: null, fatMassKg: 16, leanTissueKg: 45, glycogenAssociatedMassKg: 1, dataQuality: "complete" },
        ],
        observedWeights: [
          { date: "2026-08-23", weightKg: 80.8, bodyFatPercent: 22.1 },
          { date: "2026-08-24", weightKg: 80.3, bodyFatPercent: null },
        ],
      });
      if (url.includes("/api/goal") && init?.method === "POST") return jsonResponse(chartResult);
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<GoalClient />);
    await user.click(await screen.findByRole("button", { name: "Calculate scenario" }));
    const chart = await screen.findByTestId("goal-forecast-chart");
    expect(chart.getAttribute("data-model-count")).toBe("1");
    expect(chart.getAttribute("data-observed-count")).toBe("2");
    expect(chart.getAttribute("data-observed-fat-count")).toBe("1");
    expect(chart.getAttribute("data-history-window")).toBe("21");
    expect(chart.getAttribute("data-metric")).toBe("physiologicalBodyWeightKg");
    expect(chart.getAttribute("data-has-target")).toBe("true");
    const goalPosts = () => fetchMock.mock.calls.filter(([url, init]) => String(url).includes("/api/goal") && init?.method === "POST").length;
    expect(goalPosts()).toBe(1);
    await user.click(screen.getByRole("button", { name: "Fat mass" }));
    expect(chart.getAttribute("data-metric")).toBe("fatMassKg");
    expect(chart.getAttribute("data-has-target")).toBe("false");
    expect(goalPosts()).toBe(1);
    await user.click(screen.getByRole("button", { name: "Full history" }));
    expect(chart.getAttribute("data-history-window")).toBe("full");
    await user.click(screen.getByRole("button", { name: "Recent history" }));
    expect(chart.getAttribute("data-history-window")).toBe("21");
    expect(goalPosts()).toBe(1);

    expect(screen.queryByText("How to read")).toBeNull();
    expect(screen.getByText(/midpoint of modeled outcomes on the goal date/i)).toBeTruthy();
    expect(screen.getByText(/some simulations can fall outside it/i)).toBeTruthy();
    expect(screen.getByText(/not medical advice or a guarantee/i)).toBeTruthy();
  });

  it("keeps reference nutrition internal and refreshes it from current context and activity inputs", async () => {
    let posted: unknown;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/v1/profile")) return jsonResponse({ profile: {
        id: 1, locale: "en", sex: "female", dateOfBirth: "1991-01-01", heightCm: 170,
        targetWeightKg: 51, targetDate: "2030-01-01", autoAdvanceExercises: false,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      } });
      if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (url.includes("/api/goal") && init?.method === "POST") {
        posted = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(solvedGoal());
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    const user = userEvent.setup();
    render(<GoalClient />);
    await screen.findByText(/Latest modeled day:/i);
    expect(screen.queryByText(/starting-template energy uses current modeled expenditure/i)).toBeNull();
    expect(screen.queryByText("Recommended nutrition")).toBeNull();
    expect((screen.getByLabelText(/Target weight/) as HTMLInputElement).value).toBe("77");
    expect((screen.getByLabelText(/Goal date/) as HTMLInputElement).value).toBe("2026-11-22");
    await user.clear(screen.getByLabelText(/Target weight/));
    await user.type(screen.getByLabelText(/Target weight/), "74.5");
    fireEvent.change(screen.getByLabelText(/Goal date/), { target: { value: "2026-12-10" } });
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(posted).toBeTruthy());
    const request = posted as unknown as {
      goal: { targetValueKg: number; goalDate: string };
      scenarioTemplate: { schedule: { defaultDay: { nutrition: { caloriesKcal: number; proteinG: number } } } };
    };
    const scenarioTemplate = request.scenarioTemplate;
    expect(scenarioTemplate.schedule.defaultDay.nutrition.caloriesKcal).toBe(2400);
    // Fat-free mass 64 kg of 80 kg (80%) is leaner than the 78% reference, so protein rises slightly above 1.6 g/kg.
    expect(scenarioTemplate.schedule.defaultDay.nutrition.proteinG).toBeCloseTo(131.28, 1);
    expect(request.goal).toEqual({ metric: "weightKg", targetValueKg: 74.5, goalDate: "2026-12-10" });
  });

  it("shows target-rate review only with the post-solver macro recommendation", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/v1/profile")) return jsonResponse({ profile: {
        id: 1, locale: "en", sex: "female", dateOfBirth: "1991-01-01", heightCm: 170,
        targetWeightKg: 80, targetDate: "2030-01-01", autoAdvanceExercises: false,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      } });
      if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (url.includes("/api/goal") && init?.method === "POST") return jsonResponse(solvedGoal());
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    }));

    const user = userEvent.setup();
    render(<GoalClient />);
    await screen.findByText(/Latest modeled day:/i);
    await user.clear(screen.getByLabelText(/Target weight/));
    await user.type(screen.getByLabelText(/Target weight/), "79.1");
    fireEvent.change(screen.getByLabelText(/Goal date/), { target: { value: "2026-08-31" } });

    expect(screen.queryByText(/requested pace is above a product review guideline/i)).toBeNull();
    expect(screen.queryByText("Recommended nutrition")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    expect(await screen.findByText(/requested pace exceeds a product review guideline/i)).toBeTruthy();
  });

  it("renders numerically-limited BodyCast status without crashing", async () => {
    const limited = solvedGoal();
    limited.status = "numerically-limited";
    limited.solverStatus = "numerically-limited";
    limited.control.solvedCaloriesKcal = null;

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      }
      if (url.includes("/api/goal") && init?.method === "POST") {
        return jsonResponse(limited);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    const user = userEvent.setup();
    render(<GoalClient />);
    await waitFor(() => screen.getByRole("button", { name: "Calculate scenario" }));
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => {
      expect(screen.getByText("Numerical precision is limited")).toBeTruthy();
    });
    expect(screen.getByText(/plan center is not available for this status/i)).toBeTruthy();
  });

  it("shows a controlled API error UI instead of crashing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      }
      if (url.includes("/api/goal") && init?.method === "POST") {
        return jsonResponse({ error: "no_active_episode" }, 404);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    const user = userEvent.setup();
    render(<GoalClient />);
    await waitFor(() => screen.getByRole("button", { name: "Calculate scenario" }));
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeTruthy();
    });
    expect(screen.getByText(/no active model/i)).toBeTruthy();
    expect(screen.queryByText("solved")).toBeNull();
  });

  it("uses the shared work helper without coupling its recommendation to the work schedule", async () => {
    let posted: Record<string, unknown> | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (url.includes("/api/goal") && init?.method === "POST") {
        posted = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(solvedGoal());
      }
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    }));
    const user = userEvent.setup();
    render(<GoalClient />);
    await screen.findByText(/Latest modeled day:/i);
    await user.click(screen.getByLabelText("I have work days"));
    await user.click(screen.getByRole("button", { name: "Help me choose a level" }));
    for (const answer of [
      "Mostly in one place",
      "Mostly stable standing or light hand tasks",
      "Little effort beyond standing and light movement",
      "None or occasional light items",
    ]) {
      await user.click(screen.getByRole("radio", { name: answer }));
      await user.click(screen.getByRole("button", { name: "Next" }));
    }
    await user.click(screen.getByRole("button", { name: "Use recommendation" }));
    expect((screen.getByLabelText(/Work type/) as HTMLSelectElement).value).toBe("standingLight");
    expect((screen.getByLabelText(/Work days/) as HTMLInputElement).value).toBe("5");
    expect((screen.getByLabelText(/Shift duration/) as HTMLInputElement).value).toBe("8");
    const breakInput = screen.getByLabelText(/Breaks per shift/);
    await user.clear(breakInput);
    await user.type(breakInput, "1");
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(posted).toBeTruthy());
    const submitted = posted as unknown as { scenarioTemplate: { schedule: { byDate: Record<string, { occupation?: Array<{ category: string; durationHours: number; breakDurationHours: number }> }> } } };
    const schedule = submitted.scenarioTemplate.schedule;
    const work = Object.values(schedule.byDate).flatMap((day) => day.occupation ?? []);
    expect(work.length).toBeGreaterThan(0);
    expect(work[0]).toMatchObject({ category: "standingLight", durationHours: 8, breakDurationHours: 1 });
    expect(screen.getByText(/Calories selected by the solver/)).toBeTruthy();
  });

  it.each([
    ["2010-01-01", /not tailored for people under 18/i],
    ["1950-01-01", /specific guidance for people 65\+ is not modeled/i],
  ])("makes age-domain limitation obvious for birth date %s after solver result", async (dateOfBirth, limitation) => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/v1/profile")) return jsonResponse({ profile: {
        id: 1, locale: "en", sex: "female", dateOfBirth, heightCm: 170,
        targetWeightKg: null, targetDate: null, autoAdvanceExercises: false,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      } });
      if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (url.includes("/api/goal") && init?.method === "POST") return jsonResponse(solvedGoal());
      return jsonResponse({ error: "unexpected" }, 500);
    }));
    const user = userEvent.setup();
    render(<GoalClient />);
    await user.click(await screen.findByRole("button", { name: "Calculate scenario" }));
    expect(await screen.findByText(limitation)).toBeTruthy();
    expect(screen.getByText("Recommended nutrition")).toBeTruthy();
  });

  it("uses solver calories for result macros without exposing the fallback reference or walking internals", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) {
        return jsonResponse({ status: modelStatus({ currentModeledTdeeKcalPerDay: null }), latestCompletedLocalDate: "2026-08-24", history: [] });
      }
      if (url.includes("/api/goal") && init?.method === "POST") return jsonResponse(solvedGoal());
      return jsonResponse({ error: "optional profile unavailable" }, 404);
    }));
    const user = userEvent.setup();
    render(<GoalClient />);
    await screen.findByRole("button", { name: "Calculate scenario" });
    expect(screen.queryByText("Recommended nutrition")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    expect(await screen.findByText("Recommended nutrition")).toBeTruthy();
    expect(screen.getByText("2,100")).toBeTruthy();
    expect(screen.queryByText("2,200")).toBeNull();
    const userInputs = Array.from(document.querySelectorAll("input, select"));
    expect(userInputs.map((input) => input.getAttribute("aria-label") ?? input.id).join(" "))
      .not.toMatch(/walking distance|walking speed|km/i);
  });

  it("keeps the calculated plan after leaving the page and drops it when an input changes", async () => {
    let posts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), latestCompletedLocalDate: "2026-08-24", history: [] });
      if (url.includes("/api/goal") && init?.method === "POST") { posts += 1; return jsonResponse(solvedGoal()); }
      return jsonResponse({ error: "unexpected" }, 500);
    }));
    const user = userEvent.setup();
    const first = render(<GoalClient />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Calculate scenario" })).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Calculate scenario" }));
    await waitFor(() => expect(screen.getByText("Recommended nutrition")).toBeTruthy());
    expect(posts).toBe(1);
    first.unmount();

    render(<GoalClient />);
    await waitFor(() => expect(screen.getByText("Recommended nutrition")).toBeTruthy());
    expect(screen.getByText(/Calculated earlier/)).toBeTruthy();
    expect(posts).toBe(1);

    fireEvent.change(screen.getByLabelText(/Target weight/i), { target: { value: "75" } });
    expect(screen.queryByText("Recommended nutrition")).toBeNull();
    expect(sessionStorage.getItem("bodycast.goal.result.v1")).toBeNull();
  });
});
