/** @vitest-environment jsdom */
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
  usePathname: () => "/history",
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav data-testid="app-nav" />,
}));

const localeState = vi.hoisted(() => ({ locale: "en" as "en" | "uk" }));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({
    locale: localeState.locale,
    intlLocale: localeState.locale === "uk" ? "uk-UA" : "en-US",
    setLocale: () => undefined,
  }),
}));

vi.mock("@/app/history/history-charts", () => ({
  HistoryCharts: ({ loading, onOpenWork }: { loading?: boolean; onOpenWork?: (date?: string) => void }) => (
    <div data-testid="history-charts" aria-busy={loading}>
      {onOpenWork && (
        <>
          <button type="button" onClick={() => onOpenWork()}>+ Work</button>
          <button type="button" onClick={() => onOpenWork("2026-09-02")}>Work day 2026-09-02</button>
        </>
      )}
    </div>
  ),
}));

vi.mock("@/app/history/heart-rate-day-chart", () => ({
  HeartRateDayChart: ({ selectedDate, fallbackLatest }: { selectedDate?: string; fallbackLatest?: boolean }) => (
    <div data-testid="heart-rate-day-chart" data-signal-date={selectedDate ?? ""} data-fallback={String(Boolean(fallbackLatest))} />
  ),
}));

vi.mock("@/app/history/sleep-night-chart", () => ({
  SleepNightChart: ({ selectedDate, fallbackLatest }: { selectedDate?: string; fallbackLatest?: boolean }) => (
    <div data-testid="sleep-night-chart" data-signal-date={selectedDate ?? ""} data-fallback={String(Boolean(fallbackLatest))} />
  ),
}));

vi.mock("@/app/history/work-activity-dialog", () => ({
  WorkActivityDialog: ({
    date,
    onDateChange,
    onChanged,
    onClose,
  }: {
    date: string;
    onDateChange?: (nextDate: string) => void;
    onChanged?: () => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label={`Work activity for ${date}`}>
      {onDateChange && <button type="button" onClick={() => onDateChange("2026-09-01")}>Switch work date</button>}
      {onChanged && <button type="button" onClick={onChanged}>Save work activity</button>}
      <button type="button" onClick={onClose}>Close work activity</button>
    </div>
  ),
}));

import { HistoryClient } from "@/app/history/history-client";
import type { DailyMetricDto } from "@/modules/days/day.types";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";

function day(date: string, overrides: Partial<DailyMetricDto> = {}): DailyMetricDto {
  return {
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
    walkingDistanceKm: 3,
    strengthTrainingMinutes: null,
    workouts: [],
    totalWorkoutMinutes: null,
    workoutSource: "none",
    workoutFeedObserved: null,
    updatedAt: `${date}T10:00:00.000Z`,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("HistoryClient chart-centric interaction", () => {
  afterEach(() => {
    cleanup();
    localeState.locale = "en";
    window.history.replaceState(null, "", "/");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders chart-first history without the duplicate bottom table and loads only chart data", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") {
        return jsonResponse({
          days: [{
            date: "2026-09-03",
            weightKg: 80.5,
            bodyFatPercent: 18,
            caloriesKcal: 2200,
            proteinG: 145,
            fatG: 70,
            carbsG: 210,
            steps: 9500,
            averageWalkingSpeedKmh: 4.9,
            walkingDistanceKm: 6.4,
            workMinutes: 450,
            sleepMinutes: 460,
            restingHeartRateLatest: 54,
            totalWorkoutMinutes: 60,
            workoutEventCount: 1,
          }],
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<HistoryClient />);

    await waitFor(() => {
      expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false");
    });
    expect(screen.queryByTestId("desktop-history-table")).toBeNull();
    expect(screen.queryByTestId("mobile-history-cards")).toBeNull();
    expect(fetchMock.mock.calls.every(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart")).toBe(true);
    expect(screen.getByTestId("heart-rate-day-chart").getAttribute("data-fallback")).toBe("true");
    expect(screen.getByTestId("sleep-night-chart").getAttribute("data-fallback")).toBe("true");
  });

  it("does not repeat chart requests when the resolved profile locale changes", async () => {
    let resolveChart!: (response: Response) => void;
    const chartResponse = new Promise<Response>((resolve) => { resolveChart = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") return chartResponse;
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    localeState.locale = "uk";

    const { rerender } = render(<HistoryClient />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    act(() => {
      localeState.locale = "en";
      rerender(<HistoryClient />);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveChart(jsonResponse({ days: [] }));
      await chartResponse;
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("restores selected range from URL, updates URL on switch, and follows popstate", async () => {
    window.history.replaceState(null, "", "/history?range=all");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<HistoryClient initialRange="all" />);
    await waitFor(() => expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false"));
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");

    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("range")).toBe("7"));
    expect(screen.getByRole("button", { name: "7 days" }).getAttribute("aria-pressed")).toBe("true");

    window.history.replaceState(null, "", "/history?range=90");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => expect(screen.getByRole("button", { name: "90 days" }).getAttribute("aria-pressed")).toBe("true"));
  });

  it("ignores a stale same-range chart response after refresh", async () => {
    let resolveOlderChart!: (response: Response) => void;
    const olderChart = new Promise<Response>((resolve) => { resolveOlderChart = resolve; });
    const currentChart = new Promise<Response>(() => {});
    let chartReads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") return ++chartReads === 1 ? olderChart : currentChart;
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<HistoryClient />);

    await waitFor(() => expect(chartReads).toBe(1));
    await act(async () => {
      resolveOlderChart(jsonResponse({ days: [] }));
      await olderChart;
    });
    await waitFor(() => expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(false));

    chartReads = 0;
    let resolveFirst!: (response: Response) => void;
    let resolveSecond!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const second = new Promise<Response>((resolve) => { resolveSecond = resolve; });
    fetchMock.mockImplementation(() => (++chartReads === 1 ? first : second));

    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(chartReads).toBe(1));
    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(chartReads).toBe(2));

    await act(async () => {
      resolveFirst(jsonResponse({ days: [] }));
      await first;
    });
    expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      resolveSecond(jsonResponse({ days: [] }));
      await second;
    });
    await waitFor(() => expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false"));
  });

  it("opens WorkActivityDialog from the Work chart, supports changing date, and refreshes charts on save", async () => {
    let chartCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") {
        chartCalls += 1;
        return jsonResponse({ days: [] });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<HistoryClient />);
    await waitFor(() => expect(chartCalls).toBe(1));

    await user.click(screen.getByRole("button", { name: "Work day 2026-09-02" }));
    expect(screen.getByRole("dialog", { name: "Work activity for 2026-09-02" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Switch work date" }));
    expect(screen.getByRole("dialog", { name: "Work activity for 2026-09-01" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save work activity" }));
    await waitFor(() => expect(chartCalls).toBe(2));

    await user.click(screen.getByRole("button", { name: "Close work activity" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens Edit day dialog from header, preserves hidden preferences on PATCH, and adapts cleanly to all preferences", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    } });

    const today = "2026-09-05";
    const manualOnlyPrefs = resolveHealthSyncPreferences({ healthSyncEnabled: false, trainingTracking: false });
    const existingDay = day(today, { weightKg: 81.2, caloriesKcal: 2300 });
    let capturedPatch: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") {
        return jsonResponse({ days: [], healthSyncPreferences: manualOnlyPrefs });
      }
      if (url.pathname === "/api/v1/days" && !init?.method) {
        return jsonResponse({ days: [existingDay], trainingDays: [] });
      }
      if (url.pathname === `/api/v1/days/${today}` && init?.method === "PATCH") {
        capturedPatch = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ day: { ...existingDay, weightKg: 80.5, modelPublicationStatus: "stale" } });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const first = render(<HistoryClient />);
    await waitFor(() => expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false"));

    // Daily Signals hidden because healthSyncEnabled is false
    expect(screen.queryByTestId("heart-rate-day-chart")).toBeNull();
    expect(screen.queryByTestId("sleep-night-chart")).toBeNull();

    // Open Edit day modal from top header
    await user.click(screen.getByRole("button", { name: "Edit day" }));
    const weightInput = await screen.findByLabelText("Weight (kg)") as HTMLInputElement;
    await waitFor(() => expect(weightInput.value).toBe("81.2"));
    expect(screen.queryByText("Training entry")).toBeNull();

    await user.clear(weightInput);
    await user.type(weightInput, "80.5");
    await user.click(screen.getByRole("button", { name: "Save day" }));
    await waitFor(() => expect(capturedPatch).not.toBeNull());
    expect(capturedPatch).toMatchObject({ weightKg: "80.5" });
    expect(capturedPatch).not.toHaveProperty("steps");
    expect(capturedPatch).not.toHaveProperty("walkingDistanceKm");
    expect(capturedPatch).not.toHaveProperty("averageWalkingSpeedKmh");
    expect(screen.getByRole("status").textContent).toMatch(/publication is waiting to refresh/i);
    first.unmount();

    // Only heartRate on -> single-column Daily Signals
    const hrOnlyPrefs = resolveHealthSyncPreferences({ sleepPhases: false });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [], healthSyncPreferences: hrOnlyPrefs });
      return jsonResponse({ error: "unexpected" }, 500);
    }));
    const second = render(<HistoryClient />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Heart rate by day" })).toBeTruthy());
    expect(screen.getByTestId("heart-rate-day-chart")).toBeTruthy();
    expect(screen.queryByTestId("sleep-night-chart")).toBeNull();
    second.unmount();

    // ALL toggles off -> hides KPI strip, Daily Signals, and Edit day button cleanly
    const allOffPrefs = resolveHealthSyncPreferences({
      healthSyncEnabled: false,
      weightTracking: false,
      nutritionTracking: false,
      trainingTracking: false,
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [], healthSyncPreferences: allOffPrefs });
      return jsonResponse({ error: "unexpected" }, 500);
    }));
    render(<HistoryClient />);
    await waitFor(() => expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false"));
    expect(screen.queryByLabelText("Period overview")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit day" })).toBeNull();
  });
});
