/** @vitest-environment jsdom */
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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

vi.mock("./history-charts", () => ({
  HistoryCharts: ({ loading }: { loading?: boolean }) => <div data-testid="history-charts" aria-busy={loading} />,
}));

vi.mock("./heart-rate-day-chart", () => ({
  HeartRateDayChart: () => <div data-testid="heart-rate-day-chart" />,
}));

vi.mock("./sleep-night-chart", () => ({
  SleepNightChart: () => <div data-testid="sleep-night-chart" />,
}));

vi.mock("@/app/history/history-charts", () => ({
  HistoryCharts: ({ loading }: { loading?: boolean }) => <div data-testid="history-charts" aria-busy={loading} />,
}));

vi.mock("@/app/history/heart-rate-day-chart", () => ({
  HeartRateDayChart: () => <div data-testid="heart-rate-day-chart" />,
}));

vi.mock("@/app/history/sleep-night-chart", () => ({
  SleepNightChart: () => <div data-testid="sleep-night-chart" />,
}));

vi.mock("@/app/history/work-activity-dialog", () => ({
  WorkActivityDialog: ({ date, onClose }: { date: string; onClose: () => void }) => (
    <div role="dialog" aria-label={`Work activity for ${date}`}>
      <button type="button" onClick={onClose}>Close work activity</button>
    </div>
  ),
}));

import { HistoryClient } from "@/app/history/history-client";
import type { DailyMetricDto } from "@/modules/days/day.types";
import type { TrainingDayFact } from "@/modules/days/training-day-fact";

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

function pageBody(
  days: DailyMetricDto[],
  trainingDays: TrainingDayFact[] = [],
  page = 1,
  totalDateKeys = new Set([
    ...days.map(({ date }) => date),
    ...trainingDays.filter(({ eventCount }) => eventCount > 0).map(({ date }) => date),
  ]).size,
) {
  const pageCount = Math.ceil(totalDateKeys / 10);
  return {
    days,
    trainingDays,
    page: pageCount === 0 ? 1 : Math.min(page, pageCount),
    pageCount,
    totalDateKeys,
    hasPrevious: page > 1,
    hasNext: pageCount > 0 && page < pageCount,
  };
}

function eventFact(date: string, id: string): TrainingDayFact {
  return {
    date,
    eventCount: 1,
    durationMinutes: null,
    hiddenEventCount: 0,
    events: [{
      eventId: id,
      source: "workout",
      type: "Traditional Strength Training",
      occurrenceAt: `${date}T22:30:00.000Z`,
      endAt: null,
      durationMinutes: null,
      activeEnergyKcal: null,
      energySource: "unavailable",
      executionStatus: "unknown",
      workoutId: Number(id),
      diarySessionId: null,
      diaryProgramName: null,
      diaryOnly: false,
      exerciseDetailAvailability: "unavailable",
      loggedSetCount: null,
    }],
  };
}

function shiftDate(date: string, days: number): string {
  const [year, month, dayOfMonth] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, dayOfMonth! + days)).toISOString().slice(0, 10);
}

describe("HistoryClient workout cell interaction", () => {
  afterEach(() => {
    cleanup();
    localeState.locale = "en";
    window.history.replaceState(null, "", "/");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("makes workout minutes clickable only when details exist, opens dialog, and closes it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));

    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };

    const rows = [
      day("2026-09-03", {
        workoutSource: "workouts",
        totalWorkoutMinutes: 95,
        workouts: [
        {
          type: "Stair Climbing",
          canonicalType: "Stair Climbing",
          classification: "stair-climbing",
          startAt: "2026-09-03T08:00:00.000Z",
          endAt: "2026-09-03T08:20:00.000Z",
          durationMinutes: 20,
          activeEnergyKcal: 154,
        },
        {
          type: "Traditional Strength Training",
          canonicalType: "Traditional Strength Training",
          classification: "traditional-strength-training",
          startAt: "2026-09-03T17:00:00.000Z",
          endAt: "2026-09-03T18:15:00.000Z",
          durationMinutes: 75,
          activeEnergyKcal: 562,
        },
        ],
      }),
      day("2026-09-02", {
        workoutSource: "none",
        totalWorkoutMinutes: null,
      }),
      day("2026-09-01", {
        workoutSource: "legacy-strength",
        totalWorkoutMinutes: 45,
        strengthTrainingMinutes: 45,
      }),
    ];

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") return jsonResponse(pageBody(rows, [{
        date: "2026-09-04",
        eventCount: 0,
        durationMinutes: 0,
        hiddenEventCount: 0,
        events: [],
      }, {
        date: "2026-09-05",
        eventCount: 1,
        durationMinutes: null,
        hiddenEventCount: 0,
        events: [{
          eventId: "diary:99",
          source: "diary",
          type: "Traditional Strength Training",
          occurrenceAt: "2026-09-05T10:00:00.000Z",
          endAt: null,
          durationMinutes: null,
          activeEnergyKcal: null,
          energySource: "unavailable",
          executionStatus: "in-progress",
          workoutId: null,
          diarySessionId: 99,
          diaryProgramName: "Live session",
          diaryOnly: true,
          exerciseDetailAvailability: "no-logged-sets",
          loggedSetCount: 0,
        }],
      }]));
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      if (url.pathname === "/api/v1/work-intervals") {
        return jsonResponse({ intervals: [{ date: "2026-09-03" }] });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));

    const user = userEvent.setup();
    render(<HistoryClient />);
    await waitFor(() => {
      expect(within(screen.getByTestId("desktop-history-table")).getByText("2026-09-03")).toBeTruthy();
      expect(within(screen.getByTestId("desktop-history-table")).getByText("2026-09-05")).toBeTruthy();
    });

    const desktop = within(screen.getByTestId("desktop-history-table"));
    const cards = within(screen.getByTestId("mobile-history-cards"));
    expect(desktop.queryByText("2026-09-04")).toBeNull();
    expect(desktop.getByText("2026-09-05")).toBeTruthy();
    const workoutLinks = desktop.getAllByRole("button", { name: /95/ });
    expect(workoutLinks.length).toBe(1);
    // Legacy duration alone is not evidence that a workout event exists.
    expect(desktop.queryByRole("button", { name: /45/ })).toBeNull();
    // Rest day shows em dash, not a button with 0.
    expect(screen.queryByRole("button", { name: "0" })).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);

    await user.click(workoutLinks[0]!);
    await waitFor(() => {
      expect(screen.getByText(/Workouts on/i)).toBeTruthy();
    });
    const dialog = screen.getByRole("dialog", { hidden: true }) ?? document.querySelector("dialog");
    expect(dialog).toBeTruthy();
    expect(within(dialog as HTMLElement).getByText(/Stair/i)).toBeTruthy();
    expect(within(dialog as HTMLElement).getByText(/562/)).toBeTruthy();
    const closes = within(dialog as HTMLElement).getAllByRole("button", { name: /Close/i });
    await user.click(closes[closes.length - 1]!);
    await waitFor(() => {
      expect(screen.queryByText(/Workouts on/i)).toBeNull();
    });

    await user.click(cards.getByRole("button", { name: "Workout details for 2026-09-03" }));
    await waitFor(() => expect(screen.getByText(/Workouts on/i)).toBeTruthy());
    const cardDialog = screen.getByRole("dialog", { hidden: true });
    await user.click(within(cardDialog).getAllByRole("button", { name: /Close/i }).at(-1)!);
    await waitFor(() => expect(screen.queryByText(/Workouts on/i)).toBeNull());

    await user.click(cards.getByRole("button", { name: "Work activity for 2026-09-03" }));
    expect(screen.getByRole("dialog", { name: "Work activity for 2026-09-03" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close work activity" }));
    await user.click(cards.getByRole("button", { name: "Edit 2026-09-03" }));
    expect(screen.getByRole("dialog", { hidden: true })).toBeTruthy();
  });

  it("pages the server-paginated date union independently from the chart range", async () => {
    const healthDates = Array.from({ length: 200 }, (_, index) => {
      const date = new Date(Date.UTC(2025, 0, 1 - index * 5));
      return date.toISOString().slice(0, 10);
    });
    const pageBoundaryEventDate = shiftDate(healthDates[10]!, 2);
    const afterLatestHealthEventDate = shiftDate(healthDates[0]!, 9);
    const noHealthRowsEventDate = shiftDate(healthDates.at(-1)!, -30);
    const allHistoryFacts = [
      eventFact(noHealthRowsEventDate, "901"),
      eventFact(pageBoundaryEventDate, "902"),
      eventFact(afterLatestHealthEventDate, "903"),
    ];
    const allDateKeys = [...new Set([...healthDates, ...allHistoryFacts.map(({ date }) => date)])]
      .sort((left, right) => right.localeCompare(left));
    const pageCount = Math.ceil(allDateKeys.length / 10);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") {
        const page = Number(url.searchParams.get("page") ?? 1);
        const dateKeys = new Set(allDateKeys.slice((page - 1) * 10, page * 10));
        return jsonResponse(pageBody(
          healthDates.filter((date) => dateKeys.has(date)).map((date) => day(date)),
          allHistoryFacts.filter(({ date }) => dateKeys.has(date)),
          page,
          allDateKeys.length,
        ));
      }
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      if (url.pathname === "/api/v1/work-intervals") return jsonResponse({ intervals: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<HistoryClient />);
    const user = userEvent.setup();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "All" }));

    const desktop = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => {
      expect(desktop.getByText(afterLatestHealthEventDate)).toBeTruthy();
    });
    expect(desktop.getAllByText(afterLatestHealthEventDate)).toHaveLength(1);
    expect(desktop.queryByText(noHealthRowsEventDate)).toBeNull();
    expect(desktop.queryByText(pageBoundaryEventDate)).toBeNull();
    expect(desktop.getAllByRole("row")).toHaveLength(11);
    const chartRequestsBeforePageChange = fetchMock.mock.calls
      .filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart").length;

    await user.click(screen.getAllByRole("button", { name: "Next page" })[0]!);
    await waitFor(() => expect(desktop.getByText(pageBoundaryEventDate)).toBeTruthy());
    expect(desktop.getAllByText(pageBoundaryEventDate)).toHaveLength(1);
    await user.click(screen.getAllByRole("button", { name: "Last page" })[0]!);
    await waitFor(() => expect(desktop.getByText(noHealthRowsEventDate)).toBeTruthy());
    expect(desktop.getAllByText(noHealthRowsEventDate)).toHaveLength(1);

    const tableRequests = fetchMock.mock.calls
      .map(([input]) => new URL(String(input), "http://localhost"))
      .filter((url) => url.pathname === "/api/v1/history");
    expect(tableRequests.map((url) => url.searchParams.get("page"))).toEqual(["1", "1", "2", String(pageCount)]);
    expect(tableRequests.slice(1).every((url) => url.searchParams.get("from") === null)).toBe(true);
    expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart")).toHaveLength(chartRequestsBeforePageChange);
    const presenceRequests = fetchMock.mock.calls
      .map(([input]) => new URL(String(input), "http://localhost"))
      .filter((url) => url.pathname === "/api/v1/work-intervals");
    expect(presenceRequests).toHaveLength(tableRequests.length);
    expect(presenceRequests.every((url) => url.searchParams.get("date") === null)).toBe(true);
    expect(presenceRequests.map((url) => url.searchParams.get("dates")?.split(",")))
      .toEqual(tableRequests.map((url) => {
        const page = Number(url.searchParams.get("page") ?? 1);
        return allDateKeys.slice((page - 1) * 10, page * 10);
      }));
    expect(healthDates[0]).toBe("2025-01-01");
    expect(Date.parse(`${healthDates[0]}T00:00:00Z`) - Date.parse(`${healthDates.at(-1)}T00:00:00Z`))
      .toBeGreaterThan(366 * 86_400_000);
  });

  it("does not repeat page or chart requests when the resolved profile locale changes", async () => {
    let resolveHistory!: (response: Response) => void;
    let resolveChart!: (response: Response) => void;
    const historyResponse = new Promise<Response>((resolve) => { resolveHistory = resolve; });
    const chartResponse = new Promise<Response>((resolve) => { resolveChart = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") return historyResponse;
      if (url.pathname === "/api/v1/history/chart") return chartResponse;
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    localeState.locale = "uk";

    const { rerender } = render(<HistoryClient />);
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history")).toHaveLength(1);
      expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart")).toHaveLength(1);
    });

    act(() => {
      localeState.locale = "en";
      rerender(<HistoryClient />);
    });
    expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history")).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart")).toHaveLength(1);

    await act(async () => {
      resolveHistory(jsonResponse(pageBody([day("2026-01-01")])));
      resolveChart(jsonResponse({ days: [] }));
      await Promise.all([historyResponse, chartResponse]);
    });
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/work-intervals")).toHaveLength(1));
    expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history")).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart")).toHaveLength(1);
  });

  it("restores the selected range and page from the URL and follows popstate", async () => {
    window.history.replaceState(null, "", "/history?range=all&page=2");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") {
        const page = Number(url.searchParams.get("page") ?? 1);
        return jsonResponse(pageBody([day(`2026-01-0${page}`)], [], page, 25));
      }
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      if (url.pathname === "/api/v1/work-intervals") return jsonResponse({ intervals: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<HistoryClient initialRange="all" initialPage={2} />);
    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText("2026-01-02")).toBeTruthy());
    const firstPageRequest = fetchMock.mock.calls
      .map(([input]) => new URL(String(input), "http://localhost"))
      .find((url) => url.pathname === "/api/v1/history");
    expect(firstPageRequest?.searchParams.get("page")).toBe("2");
    expect(firstPageRequest?.searchParams.has("from")).toBe(false);
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByRole("button", { name: "2" }).some((button) => button.getAttribute("aria-current") === "page")).toBe(true);

    await user.click(screen.getAllByRole("button", { name: "Next page" })[0]!);
    await waitFor(() => expect(table.getByText("2026-01-03")).toBeTruthy());
    expect(new URL(window.location.href).searchParams.get("page")).toBe("3");

    window.history.replaceState(null, "", "/history?range=all&page=2");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => expect(table.getByText("2026-01-02")).toBeTruthy());
    expect(table.queryByText("2026-01-03")).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => new URL(String(input), "http://localhost").searchParams.get("page") === "2")).toBe(true);
  });

  it("keeps chart loading tied to the latest range across page-only Back navigation", async () => {
    let resolveThirtyDayChart!: (response: Response) => void;
    let resolveSevenDayChart!: (response: Response) => void;
    const thirtyDayChart = new Promise<Response>((resolve) => { resolveThirtyDayChart = resolve; });
    const sevenDayChart = new Promise<Response>((resolve) => { resolveSevenDayChart = resolve; });
    let chartReads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") {
        chartReads += 1;
        return chartReads === 1 ? thirtyDayChart : sevenDayChart;
      }
      if (url.pathname === "/api/v1/history") {
        const page = Number(url.searchParams.get("page") ?? 1);
        return Promise.resolve(jsonResponse(pageBody([day(`2026-01-0${page}`)], [], page, 250)));
      }
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<HistoryClient />);

    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === "/api/v1/history/chart")).toHaveLength(2));
    await waitFor(() => expect((screen.getAllByRole("button", { name: "Next page" })[0] as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getAllByRole("button", { name: "Next page" })[0]!);
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("page")).toBe("2"));
    window.history.replaceState(null, "", "/history?range=7");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      resolveThirtyDayChart(jsonResponse({ days: [] }));
      await thirtyDayChart;
    });
    expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      resolveSevenDayChart(jsonResponse({ days: [] }));
      await sevenDayChart;
    });
    await waitFor(() => expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false"));
  });

  it("ignores a stale same-range chart response after refresh", async () => {
    let resolveOlderChart!: (response: Response) => void;
    let resolveCurrentChart!: (response: Response) => void;
    const olderChart = new Promise<Response>((resolve) => { resolveOlderChart = resolve; });
    const currentChart = new Promise<Response>((resolve) => { resolveCurrentChart = resolve; });
    let chartReads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history/chart") return ++chartReads === 1 ? olderChart : currentChart;
      if (url.pathname === "/api/v1/history") return Promise.resolve(jsonResponse(pageBody([day("2026-01-01")])));
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<HistoryClient />);

    await waitFor(() => expect(chartReads).toBe(1));
    await waitFor(() => expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(chartReads).toBe(2));
    await act(async () => {
      resolveOlderChart(jsonResponse({ days: [] }));
      await olderChart;
    });
    expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      resolveCurrentChart(jsonResponse({ days: [] }));
      await currentChart;
    });
    await waitFor(() => expect(screen.getByTestId("history-charts").getAttribute("aria-busy")).toBe("false"));
  });

  it("keeps the selected range when the earlier history request resolves later", async () => {
    const staleDate = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    const selectedDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    let resolveInitial!: (response: Response) => void;
    const initialPageResponse = new Promise<Response>((resolve) => { resolveInitial = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") {
        if (url.searchParams.has("from")) return initialPageResponse;
        return Promise.resolve(jsonResponse(pageBody([day(selectedDate, { weightKg: 80 })])));
      }
      if (url.pathname === "/api/v1/history/chart") return Promise.resolve(jsonResponse({ days: [] }));
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<HistoryClient />);
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => {
      const url = new URL(String(input), "http://localhost");
      return url.pathname === "/api/v1/history" && url.searchParams.has("from");
    })).toBe(true));
    await user.click(screen.getByRole("button", { name: "All" }));

    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText(selectedDate)).toBeTruthy());
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      resolveInitial(jsonResponse(pageBody([day(staleDate, { weightKg: 79 })])));
      await initialPageResponse;
      await Promise.resolve();
    });

    expect(table.getByText(selectedDate)).toBeTruthy();
    expect(table.queryByText(staleDate)).toBeNull();
  });

  it("clears old rows after the selected page fails", async () => {
    const oldDate = "2026-10-01";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") {
        return url.searchParams.get("page") === "2"
          ? jsonResponse({ error: "internal_error" }, 500)
          : jsonResponse(pageBody([day(oldDate, { hasHealthRecord: true })], [], 1, 20));
      }
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      if (url.pathname === "/api/v1/work-intervals") return jsonResponse({ intervals: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<HistoryClient />);

    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText(oldDate)).toBeTruthy());
    await user.click(screen.getAllByRole("button", { name: "Next page" })[0]!);
    await waitFor(() => expect(screen.getByText("Could not load this history page.")).toBeTruthy());
    expect(screen.queryByTestId("desktop-history-table")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("internal_error");
  });

  it("replaces an out-of-range URL page before presenting its rows", async () => {
    window.history.replaceState(null, "", "/history?range=all&page=100");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history") {
        return jsonResponse(pageBody([day("2026-01-01")], [], 1, 25));
      }
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      if (url.pathname === "/api/v1/work-intervals") return jsonResponse({ intervals: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<HistoryClient initialRange="all" initialPage={100} />);

    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText("2026-01-01")).toBeTruthy());
    expect(fetchMock.mock.calls
      .map(([input]) => new URL(String(input), "http://localhost"))
      .filter((url) => url.pathname === "/api/v1/history")
      .map((url) => url.searchParams.get("page"))).toEqual(["100", "1"]);
    expect(new URL(window.location.href).searchParams.has("page")).toBe(false);
  });

  it("shows the authoritative save response and prevents an older same-range read from overwriting it", async () => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    } });
    const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const original = day(date, {
      steps: 7000,
      workoutSource: "workouts",
      workouts: [{
        id: 881,
        type: "Running",
        canonicalType: "Running",
        classification: "other",
        startAt: `${date}T07:00:00.000Z`,
        endAt: `${date}T07:30:00.000Z`,
        durationMinutes: 30,
        activeEnergyKcal: 280,
        syncProtected: true,
      }],
    });
    const saved = { ...original, steps: 9000, updatedAt: `${date}T12:00:00.000Z`, modelPublicationStatus: "stale" as const };
    let pageReads = 0;
    let resolveOlderRead!: (response: Response) => void;
    const olderRead = new Promise<Response>((resolve) => { resolveOlderRead = resolve; });
    let resolveRevalidation!: (response: Response) => void;
    const revalidation = new Promise<Response>((resolve) => { resolveRevalidation = resolve; });
    let patchBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.startsWith("/api/v1/days/") && init?.method === "PATCH") {
        patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Promise.resolve(jsonResponse({ day: saved }));
      }
      if (url.pathname === "/api/v1/history") {
        pageReads += 1;
        if (pageReads === 1) return Promise.resolve(jsonResponse(pageBody([original])));
        if (pageReads === 2) return olderRead;
        if (pageReads === 3) return revalidation;
        return Promise.resolve(jsonResponse(pageBody([saved])));
      }
      if (url.pathname === "/api/v1/history/chart") return Promise.resolve(jsonResponse({ days: [] }));
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<HistoryClient />);
    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText(date)).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(pageReads).toBe(2));
    await user.click(screen.getByRole("button", { name: `Edit ${date}` }));
    const steps = screen.getByLabelText("Steps");
    await user.clear(steps);
    await user.type(steps, "9000");
    await user.click(screen.getByRole("button", { name: "Save day" }));

    await waitFor(() => expect(patchBody).not.toBeNull());
    await waitFor(() => expect(pageReads).toBe(3));
    expect(patchBody).toMatchObject({ steps: "9000" });
    expect(patchBody).not.toHaveProperty("workouts");
    expect(table.getByText("9,000")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/publication is waiting to refresh/i);

    await act(async () => {
      resolveOlderRead(jsonResponse(pageBody([original])));
      await olderRead;
    });
    expect(table.getByText("9,000")).toBeTruthy();

    await act(async () => {
      resolveRevalidation(jsonResponse(pageBody([saved])));
      await revalidation;
    });
    expect(table.getByText("9,000")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes("/api/v1/days/") && init?.method === "PATCH")).toBe(true);
  });

  it("restores History after a network failure while deleting a day", async () => {
    const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history" && !init?.method) {
        return Promise.resolve(jsonResponse(pageBody([day(date, { hasHealthRecord: true, weightKg: 80 })])));
      }
      if (url.pathname === "/api/v1/history/chart" && !init?.method) return Promise.resolve(jsonResponse({ days: [] }));
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      if (url.pathname === `/api/v1/days/${date}` && init?.method === "DELETE") return Promise.reject(new Error("offline"));
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();

    render(<HistoryClient />);
    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText(date)).toBeTruthy());
    await user.click(table.getByRole("button", { name: "Delete" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Could not delete the record");
    expect(within(screen.getByTestId("desktop-history-table")).getByText(date)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(false);
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes(`/api/v1/days/${date}`) && init?.method === "DELETE")).toBe(true);
  });

  it("keeps a newer range read loading when a pending delete fails", async () => {
    const utcToday = new Date().toISOString().slice(0, 10);
    const oldDate = shiftDate(utcToday, -1);
    const newDate = shiftDate(utcToday, -2);
    let rejectDelete!: (reason: Error) => void;
    const pendingDelete = new Promise<Response>((_resolve, reject) => { rejectDelete = reject; });
    let resolveRangeRead!: (response: Response) => void;
    const pendingRangeRead = new Promise<Response>((resolve) => { resolveRangeRead = resolve; });
    let dayReads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/history" && !init?.method) {
        dayReads += 1;
        if (dayReads === 1) return Promise.resolve(jsonResponse(pageBody([day(oldDate, { hasHealthRecord: true, weightKg: 80 })])));
        return pendingRangeRead;
      }
      if (url.pathname === "/api/v1/history/chart" && !init?.method) return Promise.resolve(jsonResponse({ days: [] }));
      if (url.pathname === "/api/v1/work-intervals") return Promise.resolve(jsonResponse({ intervals: [] }));
      if (url.pathname === `/api/v1/days/${oldDate}` && init?.method === "DELETE") return pendingDelete;
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();

    render(<HistoryClient />);
    const panel = screen.getByRole("heading", { name: "Last 30 days" }).closest("section")!;
    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText(oldDate)).toBeTruthy());
    await user.click(table.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes(`/api/v1/days/${oldDate}`) && init?.method === "DELETE")).toBe(true));

    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(dayReads).toBe(2));
    expect(panel.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      rejectDelete(new Error("offline"));
      await pendingDelete.catch(() => undefined);
    });

    expect((await screen.findByRole("alert")).textContent).toContain("Could not delete the record");
    expect(panel.getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      resolveRangeRead(jsonResponse(pageBody([day(newDate, { hasHealthRecord: true, weightKg: 81 })])));
      await pendingRangeRead;
    });
    await waitFor(() => expect(within(screen.getByTestId("desktop-history-table")).getByText(newDate)).toBeTruthy());
    expect(within(screen.getByTestId("desktop-history-table")).queryByText(oldDate)).toBeNull();
    expect(panel.getAttribute("aria-busy")).toBe("false");
  });

  it("renders an unavailable measurement as a dash while retaining an observed value", async () => {
    const unavailableDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const measuredDate = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const metricDays = [day(unavailableDate, { weightKg: null }), day(measuredDate, { weightKg: 80 })];
      if (url.pathname === "/api/v1/history") return jsonResponse(pageBody(metricDays));
      if (url.pathname === "/api/v1/history/chart") return jsonResponse({ days: [] });
      if (url.pathname === "/api/v1/work-intervals") return jsonResponse({ intervals: [] });
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<HistoryClient />);
    const table = within(screen.getByTestId("desktop-history-table"));
    await waitFor(() => expect(table.getByText(unavailableDate)).toBeTruthy());

    const weightColumn = table.getAllByRole("columnheader")
      .findIndex((header) => header.textContent?.includes("Weight"));
    expect(weightColumn).toBeGreaterThan(0);
    const unavailableRow = table.getByRole("row", { name: new RegExp(unavailableDate) });
    const measuredRow = table.getByRole("row", { name: new RegExp(measuredDate) });

    expect(within(unavailableRow).getAllByRole("cell")[weightColumn]?.textContent).toBe("—");
    expect(within(measuredRow).getAllByRole("cell")[weightColumn]?.textContent).toBe("80");
  });
});
