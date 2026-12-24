/** @vitest-environment jsdom */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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
  usePathname: () => "/forecast",
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav data-testid="app-nav" />,
}));

vi.mock("@/components/help-tip", () => ({
  HelpTip: ({ children }: { children: React.ReactNode }) => <span data-testid="help">{children}</span>,
}));

const localeMock = vi.hoisted(() => ({ value: "en" as "en" | "uk" }));

vi.mock("@/app/forecast/forecast-chart", () => ({
  ForecastChart: ({ historyWindowDays }: { historyWindowDays?: number | null }) => <div data-testid="forecast-chart" data-history-window={historyWindowDays ?? "full"} />,
}));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: localeMock.value, intlLocale: localeMock.value === "uk" ? "uk-UA" : "en-US", setLocale: () => undefined }),
}));

import { ForecastClient } from "@/app/forecast/forecast-client";
import { addCalendarDays, localCalendarDate, MIN_FORECAST_LOADING_MS } from "@/modules/model-forecast/forecast-ui";
import type { ForecastResult } from "@/modules/model-forecast/forecast.types";
import type { ModelStatusDto } from "@/modules/model-episodes/model-episode.types";
import { FORECAST_SETTINGS_KEY } from "@/modules/browser-settings/versioned-settings";
import { DEFAULT_PLAN } from "@/modules/planning-scenario/planning-scenario";
vi.mock("@/components/use-health-sync-preferences", () => ({
  useHealthSyncPreferences: () => ({
    preferences: {
      healthSyncEnabled: true, weightTracking: true, stepsTracking: true, nutritionTracking: true,
      trainingTracking: true, watchForStrengthTraining: true, stepperSync: true, heartRate: true,
      restingHeartRate: true, sleepDuration: true, sleepPhases: true, walkingDistance: true,
    },
    loaded: true,
  }),
}));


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

function forecastOk(mode: ForecastResult["scenarioProvenance"]["mode"] = "fixed"): ForecastResult {
  const summary = { mean: 80, p05: 78, p25: 79, median: 80, p75: 81, p95: 82 };
  const isRecent = mode === "recent-behavior";
  const isTargetCentered = mode === "target-centered";
  return {
    status: "ok",
    forecastVersion: "bodycast-forecast-v1",
    modelVersion: "test",
    recoveryVersion: null,
    sourceFingerprint: "source-fingerprint-abcdef",
    scenarioFingerprint: "scenario",
    initialStateQuality: "deterministic",
    horizonDays: 30,
    scenarioProvenance: {
      mode,
      nutrition: isRecent ? "observed-joint-block-resampling" : isTargetCentered ? "joint-target-distribution" : "fixed",
      activity: isRecent ? "observed-joint-block-resampling" : isTargetCentered ? "stochastic-adherence" : "fixed-scheduled",
      donorEvidence: {
        donorDayCount: 20,
        source: "observed-history",
        nutritionLogStandardDeviation: 0.1,
        macroCompositionLogStandardDeviation: 0.1,
        walkingLogStandardDeviation: 0.1,
      },
    },
    dates: [{
      date: "2026-09-23",
      physiologicalBodyWeightKg: summary,
      fatMassKg: summary,
      leanTissueKg: summary,
      glycogenKg: summary,
      glycogenWaterKg: summary,
      glycogenAssociatedMassKg: summary,
      extracellularFluidDeviationLiters: summary,
      adaptiveThermogenesisKcalPerDay: summary,
      dynamicRmrKcalPerDay: summary,
      tdeeKcalPerDay: summary,
      energyIntakeKcal: summary,
      netActivityKcalPerDay: summary,
    }],
    diagnostics: {
      seed: 1,
      generatedPathCount: 512,
      validPathCount: 512,
      invalidPathCount: 0,
      invalidPathReasons: {},
      startingParticleCount: 1,
      startingParticleResampling: "none-single-state",
      uncertaintySources: {
        initialState: false, futureBehavior: true, measurement: false, modelParameters: false,
      },
      ecfPolicy: "hold-ecf",
      ecfLimitation: null,
      latentPhysiologicalWeightOnly: true,
      current: true,
      numericalQuality: {
        classification: "standard",
        pathCount: 512,
        recommendedMinimumPathCount: 512,
        pathCountAdequateForHorizon: true,
        uniqueStartingStateCount: 1,
        availableStartingStateCount: 1,
        outerQuantileRankStandardErrorProbability: 0.01,
        note: "ok",
      },
    },
  };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type ForecastCall = { init?: RequestInit; body: { horizonDays: number; scenario: Record<string, unknown> } };

function habitsOk(overrides: Record<string, unknown> = {}) {
  return {
    status: "ok",
    eligibleDays: 12,
    windowDays: 14,
    plan: { ...DEFAULT_PLAN, caloriesKcal: 1900, proteinG: 216, fatG: 42, carbsG: 214, averageStepsPerDay: 5000, strengthDaysPerWeek: 3, strengthTrainingMinutes: 90, otherTrainingDaysPerWeek: 2, otherTrainingMinutes: 30, plannedWork: true, workDaysPerWeek: 1, shiftHours: 8, breakHours: 0.5, ...overrides },
  };
}

function stubApi(options: {
  forecast?: (call: ForecastCall) => Response | Promise<Response>;
  habits?: unknown;
  action?: () => Response;
  context?: Record<string, unknown>;
} = {}) {
  const calls: ForecastCall[] = [];
  const counts = { habits: 0, action: 0 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/forecast/context")) return jsonResponse({ status: modelStatus(), history: [], observedWeights: [], unknownIntervals: [], ...options.context });
    if (url.includes("/api/forecast/recent-habits")) {
      counts.habits += 1;
      return options.habits === undefined ? jsonResponse({ error: "none" }, 404) : jsonResponse(options.habits);
    }
    if (url.includes("/api/forecast/action") && init?.method === "POST") {
      counts.action += 1;
      return options.action ? options.action() : jsonResponse({ ok: true });
    }
    if (url.includes("/api/forecast")) {
      const call: ForecastCall = { init, body: JSON.parse(String(init?.body)) };
      calls.push(call);
      return options.forecast ? options.forecast(call) : jsonResponse(forecastOk());
    }
    return jsonResponse({ error: "unexpected" }, 500);
  }));
  return { calls, counts };
}

async function settle(ms = 20) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

type User = ReturnType<typeof userEvent.setup>;
async function runForecast(user: User) {
  await user.click(screen.getByRole("button", { name: /^(Run forecast|Побудувати прогноз)$/ }));
  await settle(MIN_FORECAST_LOADING_MS + 100);
}

describe("ForecastClient interaction", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localeMock.value = "en";
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("builds a forecast only when the button is pressed, never on mount or after a setting change", async () => {
    const { calls } = stubApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle(MIN_FORECAST_LOADING_MS + 500);
    expect(calls).toHaveLength(0);
    expect(screen.getByText("No forecast yet")).toBeTruthy();
    expect(screen.queryByTestId("forecast-chart")).toBeNull();

    await runForecast(user);
    await screen.findByTestId("forecast-chart");
    expect(calls).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "7d" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: /^Energy/ }), { target: { value: "2100" } });
    await settle(5_000);
    expect(calls).toHaveLength(1);
    expect(screen.getByText("The previous forecast is still shown.")).toBeTruthy();
    expect(screen.getByText("Settings changed: press “Run forecast”.")).toBeTruthy();

    await runForecast(user);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.horizonDays).toBe(7);
  });

  it("restores the last calculated forecast after leaving the page, without recalculating", async () => {
    const { calls } = stubApi({ habits: habitsOk() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    const first = render(<ForecastClient />);
    await settle();
    await runForecast(user);
    await screen.findByTestId("forecast-chart");
    expect(calls).toHaveLength(1);
    first.unmount();

    render(<ForecastClient />);
    await settle(MIN_FORECAST_LOADING_MS + 500);
    expect(screen.getByTestId("forecast-chart")).toBeTruthy();
    expect(screen.getByText(/Calculated earlier/)).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("fills the form from the recent days and sends them as an ordinary plan", async () => {
    const { calls, counts } = stubApi({ habits: habitsOk() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    expect(counts.habits).toBe(1);
    expect(screen.getByText("Values from your recent days (12 complete of 14).")).toBeTruthy();
    expect((screen.getByRole("spinbutton", { name: /^Energy/ }) as HTMLInputElement).value).toBe("1900");
    expect((screen.getByLabelText(/^Protein/) as HTMLInputElement).value).toBe("216");
    expect((screen.getByLabelText(/Average steps/) as HTMLInputElement).value).toBe("5000");
    expect((screen.getByLabelText(/^Strength session \(min\)/) as HTMLInputElement).value).toBe("90");

    await runForecast(user);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.scenario.mode).toBe("target-centered");
    expect(JSON.stringify(calls[0]!.body.scenario)).toContain('"caloriesKcal":1900');
  });

  it("turns manual after an edit and returns to the recent days on request", async () => {
    stubApi({ habits: habitsOk() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    fireEvent.change(screen.getByRole("spinbutton", { name: /^Energy/ }), { target: { value: "2500" } });
    expect(screen.getByText(/Values edited by hand/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reset to recent days" }));
    await settle();
    expect((screen.getByRole("spinbutton", { name: /^Energy/ }) as HTMLInputElement).value).toBe("1900");
    expect(screen.getByText("Values from your recent days (12 complete of 14).")).toBeTruthy();
  });

  it("clicking As lately again recalculates from the recent days and overwrites manual edits", async () => {
    const { counts } = stubApi({ habits: habitsOk() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    expect(counts.habits).toBe(1);
    fireEvent.change(screen.getByRole("spinbutton", { name: /^Energy/ }), { target: { value: "2500" } });
    expect(screen.getByText(/Values edited by hand/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /As lately/ }));
    await settle();
    expect(counts.habits).toBe(2);
    expect((screen.getByRole("spinbutton", { name: /^Energy/ }) as HTMLInputElement).value).toBe("1900");
    expect(screen.getByText("Values from your recent days (12 complete of 14).")).toBeTruthy();
  });

  it("asks for manual values when there are too few complete days", async () => {
    stubApi({ habits: { status: "insufficient", eligibleDays: 4, windowDays: 14 } });
    render(<ForecastClient />);
    await settle();
    expect(screen.getByText("Not enough complete days (4 of 14): enter the values by hand.")).toBeTruthy();
    expect((screen.getByRole("spinbutton", { name: /^Energy/ }) as HTMLInputElement).value).toBe(String(DEFAULT_PLAN.caloriesKcal));
  });

  it("restores saved planned settings and sends them as the plan", async () => {
    const plan = { ...DEFAULT_PLAN, caloriesKcal: 2050, plannedWork: true, workCategory: "manualModerate" as const };
    localStorage.setItem(FORECAST_SETTINGS_KEY, JSON.stringify({ version: 1, settings: { horizon: 90, mode: "fixed", plan } }));
    const { calls, counts } = stubApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    // Read once, only to show what was really eaten next to the plan; the saved plan stays.
    expect(counts.habits).toBe(1);
    expect((screen.getByRole("spinbutton", { name: /^Energy/ }) as HTMLInputElement).value).toBe("2050");
    await runForecast(user);
    await screen.findByTestId("forecast-chart");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.horizonDays).toBe(90);
    expect(calls[0]!.body.scenario.mode).toBe("fixed");
    expect(JSON.stringify(calls[0]!.body.scenario)).toContain("manualModerate");
    expect(screen.getByTestId("forecast-chart").getAttribute("data-history-window")).toBe("21");
    await user.click(screen.getByRole("button", { name: "Full history" }));
    expect(screen.getByTestId("forecast-chart").getAttribute("data-history-window")).toBe("full");
    await user.click(screen.getByRole("button", { name: "Fat" }));
    expect(screen.getByText("Observed fat mass")).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("sends calorie periods and weekend calories, and shows the plan next to what was eaten", async () => {
    const { calls } = stubApi({ habits: { ...habitsOk(), intake: { days: 14, averageKcal: 2488, weekdayKcal: 2350, weekendKcal: 2850 } } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    expect(screen.queryByRole("button", { name: /Add a period/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Exact daily plan" }));
    expect(screen.getByRole("table").textContent).toContain("2,850 kcal");
    expect(screen.getByText(/Lately you ate 588 kcal a day more/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/^Weekend energy/), { target: { value: "2400" } });
    await user.click(screen.getByRole("button", { name: /Add a period/ }));
    const from = screen.getByLabelText("From") as HTMLInputElement;
    fireEvent.change(from, { target: { value: "" } });
    expect((screen.getByRole("button", { name: "Run forecast" }) as HTMLButtonElement).disabled).toBe(true);
    const start = addCalendarDays(localCalendarDate(), 10);
    fireEvent.change(from, { target: { value: start } });
    fireEvent.change(screen.getByLabelText(/^Energy from this date/), { target: { value: "2800" } });
    fireEvent.change(screen.getByLabelText(/^Weekends from this date/), { target: { value: "2801" } });
    await runForecast(user);
    const byDate = (calls[0]!.body.scenario as { schedule: { byDate: Record<string, { nutrition?: { caloriesKcal: number } }> } }).schedule.byDate;
    expect([2800, 2801]).toContain(byDate[start]!.nutrition!.caloriesKcal);
    expect(Object.values(byDate).some((value) => value.nutrition?.caloriesKcal === 2400)).toBe(true);
    expect(localStorage.getItem(FORECAST_SETTINGS_KEY)).toContain(start);

    await user.click(screen.getByRole("button", { name: "Remove period 1" }));
    expect(screen.getByLabelText("From")).toBeTruthy();
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Remove period 1" }));
    expect(screen.queryByLabelText("From")).toBeNull();
  });

  it("shows the result cards and the period energy, and none of the removed panels", async () => {
    stubApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await runForecast(user);
    await screen.findByTestId("forecast-chart");
    expect(screen.getByText(/Expected weight on/i)).toBeTruthy();
    expect(screen.getByText("Likely range")).toBeTruthy();
    expect(screen.getByText("Wider possible range")).toBeTruthy();
    expect(screen.getByText("Expected weight change")).toBeTruthy();
    expect(screen.getByText("Energy over the period (daily average)")).toBeTruthy();
    expect(screen.getByText("Expected intake")).toBeTruthy();
    for (const removed of [
      "Technical diagnostics", "Input availability", "Current state", "Expenditure & quality",
      "Energy, assumptions, and limitations", "Data quality and provenance", /Result status/, "What this run assumes",
    ]) expect(screen.queryByText(removed)).toBeNull();
  });

  it("retries the latest forecast after a conflicting server operation finishes", async () => {
    let count = 0;
    const { calls } = stubApi({
      forecast: () => {
        count += 1;
        return count === 1
          ? new Response(JSON.stringify({ error: "operation_in_progress" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } })
          : jsonResponse(forecastOk());
      },
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await user.click(screen.getByRole("button", { name: "Run forecast" }));
    await settle(MIN_FORECAST_LOADING_MS + 1_500);
    await screen.findByTestId("forecast-chart");
    expect(calls).toHaveLength(2);
    expect(screen.queryByText("operation in progress")).toBeNull();
  });

  it("does not announce a blocked forecast as successfully updated after model recalculation", async () => {
    const unavailable = {
      status: "initial-state-unavailable",
      forecastVersion: "bodycast-forecast-v1",
      modelVersion: "test",
      recoveryVersion: null,
      initialStateQuality: "awaiting",
      reason: "The latest modeled state is unavailable.",
    };
    const { calls, counts } = stubApi({ forecast: () => jsonResponse(unavailable) });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await runForecast(user);
    expect(await screen.findByRole("heading", { name: "More weigh-ins are needed" })).toBeTruthy();

    await user.click(screen.getAllByRole("button", { name: "Recalculate model" }).at(-1)!);
    await waitFor(() => expect(counts.action).toBe(1));
    await settle(MIN_FORECAST_LOADING_MS + 50);
    expect(await screen.findByText("Model recalculated, but the forecast is still unavailable.")).toBeTruthy();
    expect(screen.queryByText("Model recalculated and forecast updated.")).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("shows Ukrainian chart labels and explains filtered history separately from the future forecast", async () => {
    localeMock.value = "uk";
    stubApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await runForecast(user);
    await screen.findByTestId("forecast-chart");
    expect(screen.getByText("Вага з вагів")).toBeTruthy();
    expect(screen.getByText("Оцінка моделі")).toBeTruthy();
    expect(screen.getByText("Майбутній прогноз")).toBeTruthy();
    expect(screen.getByText("25–75% прогнозу")).toBeTruthy();
    expect(screen.getByText("5–95% прогнозу")).toBeTruthy();
    expect(screen.getByText(/історична оцінка моделі враховує вимірювання/i)).toBeTruthy();
    expect(screen.getByText(/це не прогноз, зроблений до вимірювання/i)).toBeTruthy();
    expect(screen.getByText("Енергія за період (середнє на день)")).toBeTruthy();
  });

  it("reset clears only forecast settings and restores recent defaults without building a forecast", async () => {
    localStorage.setItem("bodycast.goal.settings.v1", "keep");
    localStorage.setItem(FORECAST_SETTINGS_KEY, JSON.stringify({ version: 1, settings: { horizon: 90, mode: "fixed", plan: { ...DEFAULT_PLAN, caloriesKcal: 2000 } } }));
    const { calls } = stubApi({ habits: habitsOk() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    expect((screen.getByRole("spinbutton", { name: /^Energy/ }) as HTMLInputElement).value).toBe("2000");
    await user.click(screen.getByRole("button", { name: "Reset settings" }));
    await settle(1_000);
    expect(localStorage.getItem(FORECAST_SETTINGS_KEY)).toBeNull();
    expect(localStorage.getItem("bodycast.goal.settings.v1")).toBe("keep");
    expect(screen.getByRole("button", { name: "30d" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /As lately/ }).getAttribute("aria-pressed")).toBe("true");
    expect(calls).toHaveLength(0);
  });

  it("keeps fast success hidden until the minimum loading time, then renders the result", async () => {
    const gate = deferred<ForecastResult>();
    stubApi({ forecast: async () => jsonResponse(await gate.promise) });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await user.click(screen.getByRole("button", { name: "Run forecast" }));
    expect(screen.getByText("Calculating possible weight paths")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Run updated forecast|Run forecast/i }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { gate.resolve(forecastOk()); await vi.advanceTimersByTimeAsync(50); });
    expect(screen.queryByTestId("forecast-chart")).toBeNull();
    await settle(MIN_FORECAST_LOADING_MS);
    await waitFor(() => expect(screen.getByTestId("forecast-chart")).toBeTruthy());
    expect(screen.queryByText("Calculating possible weight paths")).toBeNull();
    expect((screen.getByRole("button", { name: "Run forecast" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("exposes steps, training, and work settings without manual walking km or speed fields", async () => {
    const { calls } = stubApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    expect(screen.getByRole("spinbutton", { name: "Energy (kcal)" })).toBeTruthy();
    expect(screen.getByLabelText(/Average steps/)).toBeTruthy();
    expect(screen.getByLabelText(/^Strength sessions/)).toBeTruthy();
    expect(screen.getByLabelText(/^Strength session \(min\)/)).toBeTruthy();
    expect(screen.getByLabelText(/Other sessions/)).toBeTruthy();
    expect(screen.getByLabelText(/^Other session \(min\)/)).toBeTruthy();
    expect(screen.queryByLabelText(/Walking outside work|Walking speed|Walking at work|Work walking speed/i)).toBeNull();
    await user.click(screen.getByLabelText("Include work days"));
    expect(screen.getByLabelText(/Work days/)).toBeTruthy();
    expect(screen.getByLabelText(/Work intensity/)).toBeTruthy();
    expect(screen.getByLabelText(/Shift/)).toBeTruthy();
    expect(screen.getByLabelText(/Breaks/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Exact daily plan/ }));
    await runForecast(user);
    const byDate = (calls[0]!.body.scenario as { schedule: { byDate?: Record<string, { occupation?: unknown[] }> } }).schedule.byDate ?? {};
    expect(Object.values(byDate).some((day) => (day.occupation?.length ?? 0) > 0)).toBe(true);
  });

  it("labels the previous result when the selected scenario no longer matches it", async () => {
    localStorage.setItem(FORECAST_SETTINGS_KEY, JSON.stringify({ version: 1, settings: { horizon: 30, mode: "fixed", plan: { ...DEFAULT_PLAN, caloriesKcal: 2050 } } }));
    stubApi({ habits: habitsOk() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await runForecast(user);
    await screen.findByTestId("forecast-chart");
    await user.click(screen.getByRole("button", { name: /As lately/ }));
    await settle();
    expect(screen.getByText("The previous forecast is still shown.")).toBeTruthy();
    expect(screen.getByText(/It used “Exact daily plan” for 30 days\. The current selection is “As lately”/)).toBeTruthy();
  });

  it("surfaces API errors without waiting for the minimum loading delay", async () => {
    const gate = deferred<Response>();
    stubApi({ forecast: () => gate.promise });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await user.click(screen.getByRole("button", { name: "Run forecast" }));
    await act(async () => {
      gate.resolve(jsonResponse({ error: "insufficient_scenario_evidence", message: "Need more history" }, 422));
      await vi.advanceTimersByTimeAsync(40);
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByTestId("forecast-chart")).toBeNull();
    expect(screen.getByText(/can’t calculate this option yet|cannot calculate/i)).toBeTruthy();
  });

  it("ignores a stale slower first response after a newer request starts", async () => {
    const first = deferred<ForecastResult>();
    const second = deferred<ForecastResult>();
    let calls = 0;
    stubApi({
      forecast: async ({ init }) => {
        calls += 1;
        const body = calls === 1 ? await first.promise : await second.promise;
        if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return jsonResponse(body);
      },
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
    render(<ForecastClient />);
    await settle();
    await user.click(screen.getByRole("button", { name: "Run forecast" }));
    await settle(0);
    await user.click(screen.getByRole("button", { name: "7d" }));
    await user.click(screen.getByRole("button", { name: "Run forecast" }));

    const stale = forecastOk();
    stale.dates[0]!.physiologicalBodyWeightKg = { mean: 99, p05: 99, p25: 99, median: 99, p75: 99, p95: 99 };
    await act(async () => { second.resolve(forecastOk()); await vi.advanceTimersByTimeAsync(MIN_FORECAST_LOADING_MS); });
    await waitFor(() => expect(screen.getByTestId("forecast-chart")).toBeTruthy());
    await act(async () => { first.resolve(stale); await vi.advanceTimersByTimeAsync(MIN_FORECAST_LOADING_MS); });
    expect(screen.queryByText(/99/)).toBeNull();
    expect(screen.getByTestId("forecast-chart")).toBeTruthy();
  });
});
