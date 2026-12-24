/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatMetric } from "@/modules/days/metric-format";

const localeState = vi.hoisted(() => ({ locale: "en" as "en" | "uk" }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={String(href)} {...props}>{children}</a>
  ),
}));

vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav /> }));
vi.mock("@/components/demo-data-badge", () => ({ DemoDataBadge: () => null }));
vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: localeState.locale, intlLocale: localeState.locale === "uk" ? "uk-UA" : "en-US", setLocale: () => undefined }),
}));

import { DashboardClient } from "@/app/dashboard/dashboard-client";
import { emptyTrainingDayFact } from "@/modules/days/training-day-fact-empty";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { formatCalendarDay } from "@/modules/days/metric-format";

describe("Dashboard activity and priority cards", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    } });
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
    localeState.locale = "en";
  });

  it("shows active work and workout details without empty priority cards", async () => {
    const today = todayInCalendarTimeZone();
    const todayFact = {
      ...emptyTrainingDayFact(today),
      eventCount: 1,
      durationMinutes: 45,
      events: [{
        eventId: "diary:31",
        source: "diary",
        type: "Strength Training",
        occurrenceAt: `${today}T16:30:00.000Z`,
        endAt: `${today}T17:15:00.000Z`,
        durationMinutes: 45,
        activeEnergyKcal: 210,
        energySource: "shadow-diary-estimate",
        executionStatus: "completed",
        workoutId: null,
        diarySessionId: 31,
        diaryProgramName: "Push A",
        diaryOnly: true,
        exerciseDetailAvailability: "logged-sets",
        loggedSetCount: 8,
      }],
    };
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: null,
          todayTrainingDay: todayFact,
          recentDays: [],
          recentTrainingDays: [todayFact],
          hasToday: false,
          lastSync: { at: "2026-12-01T10:00:00.000Z", status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
        });
      }
      if (url.includes("/sessions/active")) {
        return Response.json({ session: { id: 44, programName: "Pull B", webStartedAt: "2026-10-14T15:00:00.000Z", exercises: [{ id: 1 }] } });
      }
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) {
        return Response.json({ intervals: [{ id: 9, startTime: "09:00", endTime: "17:00", category: "manualLight" }] });
      }
      return new Response(null, { status: 404 });
    }));

    render(<DashboardClient />);

    expect((await screen.findByRole("link", { name: "Resume workout" })).getAttribute("href")).toBe("/training/sessions/44?returnTo=%2Fdashboard");
    expect(screen.getByText("Light handling / packing")).toBeTruthy();
    expect(screen.queryByText("Sync status")).toBeNull();
    expect(screen.queryByText("Not tracked")).toBeNull();
    expect(screen.queryByText("Data freshness")).toBeNull();
    expect(screen.queryByText("Latest update")).toBeNull();
    expect(screen.queryByText("Latest data update")).toBeNull();
    expect(screen.queryByText("Today updatedAt")).toBeNull();
    expect(screen.queryByText("No record for today")).toBeNull();
    expect(screen.queryByText("Checking today…")).toBeNull();
    expect(screen.getAllByText("Today’s record")).toHaveLength(1);
    expect(requests.some((url) => url.includes("/api/v1/dashboard"))).toBe(true);
    expect(screen.getByText("Work activity")).toBeTruthy();
    const workout = screen.getByText("Strength Training").closest("details");
    expect(workout).toBeTruthy();
    fireEvent.click(workout!.querySelector("summary")!);
    expect(await screen.findByText("Training diary")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open details" }).getAttribute("href")).toBe("/training/sessions/31?returnTo=%2Fdashboard");

    await waitFor(() => expect(screen.queryByLabelText("Match attention")).toBeNull());
    expect(screen.getByLabelText("Active session")).toBeTruthy();
    expect(screen.getByLabelText("Active session").querySelector("a")?.getAttribute("href")).toBe("/training/sessions/44?returnTo=%2Fdashboard");
    const dailyOverview = document.querySelector("#daily-overview")!;
    expect(Boolean(screen.getByLabelText("Active session").compareDocumentPosition(dailyOverview) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    const metricsGrid = dailyOverview.querySelector("[role='group'][aria-label='Daily measurements']")!;
    expect(Array.from(metricsGrid.children).map((card) => card.getAttribute("aria-label"))).toEqual([
      "Body",
      "Nutrition",
      "Movement & training",
      "Sleep",
      "Resting Heart Rate",
    ]);
    expect(screen.queryByText("No sessions need matching.")).toBeNull();
  });

  it("keeps steps and training in the movement group and drops active energy and walking distance", async () => {
    const today = todayInCalendarTimeZone();
    const day = {
      date: today,
      updatedAt: null,
      weightKg: null,
      bodyFatPercent: null,
      caloriesKcal: null,
      proteinG: null,
      fatG: null,
      carbsG: null,
      steps: null,
      activeEnergyKcal: 735,
      averageWalkingSpeedKmh: null,
      walkingDistanceKm: null,
      strengthTrainingMinutes: null,
      workoutFeedObserved: null,
      workouts: [],
      totalWorkoutMinutes: 0,
      workoutSource: "none",
    };
    const fact = emptyTrainingDayFact(today);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: day,
          todayTrainingDay: fact,
          recentDays: [day],
          recentTrainingDays: [fact],
          hasToday: true,
          lastSync: { at: null, status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
        });
      }
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response(null, { status: 404 });
    }));

    render(<DashboardClient demoMode />);

    await screen.findByText("No work intervals recorded today.");
    expect(screen.queryByText("Active Energy")).toBeNull();
    expect(screen.queryByText("Walking Distance")).toBeNull();
    expect(screen.getByText("Steps")).toBeTruthy();
    expect(screen.getByText("Training")).toBeTruthy();
  });

  it("does not request live training sessions in local demo mode", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: null,
          todayTrainingDay: emptyTrainingDayFact(todayInCalendarTimeZone()),
          recentDays: [],
          recentTrainingDays: [],
          hasToday: false,
          lastSync: { at: null, status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
        });
      }
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response(null, { status: 404 });
    }));

    render(<DashboardClient demoMode />);
    await screen.findByText("No work intervals recorded today.");
    expect(requests.some((url) => url.includes("/sessions/active"))).toBe(false);
    expect(requests.some((url) => url.includes("/sessions/match-attention"))).toBe(false);
    expect(screen.queryByLabelText("Match attention")).toBeNull();
    expect(screen.queryByLabelText("Active session")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add or edit work interval" })).toBeNull();
  });

  it("keeps the hero free of sync and record-presence status when a record exists", async () => {
    const today = todayInCalendarTimeZone();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: null,
          todayTrainingDay: emptyTrainingDayFact(today),
          recentDays: [],
          recentTrainingDays: [],
          hasToday: true,
          lastSync: { at: "2026-12-01T10:00:00.000Z", status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
        });
      }
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response(null, { status: 404 });
    }));

    render(<DashboardClient demoMode />);

    await screen.findByText("No work intervals recorded today.");
    expect(screen.getByText(formatCalendarDay(today, "en-US"))).toBeTruthy();
    expect(screen.queryByText("Today is synced")).toBeNull();
    expect(screen.queryByText("No record for today")).toBeNull();
  });

  it("creates work activity from Dashboard and refreshes today's summary", async () => {
    const today = todayInCalendarTimeZone();
    const intervals: Array<Record<string, unknown>> = [];
    const requests: Array<{ url: string; method: string }> = [];
    let resolveInitialWorkFetch: ((response: Response) => void) | undefined;
    const initialWorkFetch = new Promise<Response>((resolve) => { resolveInitialWorkFetch = resolve; });
    let intervalGetCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ url, method });
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: null,
          todayTrainingDay: emptyTrainingDayFact(today),
          recentDays: [],
          recentTrainingDays: [],
          hasToday: false,
          lastSync: { at: null, status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
        });
      }
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-activity")) return Response.json({ diagnostics: null });
      if (url.includes("/api/v1/work-intervals") && method === "POST") {
        intervals.push({
          id: 101,
          date: today,
          startTime: "08:00",
          endTime: "16:00",
          startAt: `${today}T08:00:00.000Z`,
          endAt: `${today}T16:00:00.000Z`,
          timezone: "Europe/Bratislava",
          category: "manualLight",
          breakMinutes: 30,
          breakSource: "user-entered",
          createdAt: `${today}T16:00:00.000Z`,
          updatedAt: `${today}T16:00:00.000Z`,
        });
        return Response.json({ interval: intervals[0] }, { status: 201 });
      }
      if (url.includes("/api/v1/work-intervals")) {
        intervalGetCount += 1;
        if (intervalGetCount === 1) return initialWorkFetch;
        return Response.json({ intervals });
      }
      return new Response(null, { status: 404 });
    }));

    const user = userEvent.setup();
    render(<DashboardClient />);
    await screen.findByRole("button", { name: "Add or edit work interval" });
    await user.click(screen.getByRole("button", { name: "Add or edit work interval" }));
    await user.click(await screen.findByRole("button", { name: "Add work interval" }));
    await user.click(screen.getByRole("button", { name: "Save interval" }));

    expect(await screen.findByText("08:00–16:00")).toBeTruthy();
    expect(screen.getAllByText("Light handling / packing").length).toBeGreaterThanOrEqual(2);
    expect(requests.some(({ url, method }) => url.includes("/api/v1/work-intervals") && method === "POST")).toBe(true);
    await act(async () => {
      resolveInitialWorkFetch?.(Response.json({ intervals: [] }));
    });
    await waitFor(() => expect(screen.getByText("08:00–16:00")).toBeTruthy());
  });

  it("clears activity errors when a later locale-triggered refresh succeeds", async () => {
    const requestCounts = new Map<string, number>();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      // InBody reference & nutrition goal reads are outside the activity request contract counted below.
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) return Response.json({ measurements: [] });
      if (url.includes("/api/v1/profile/nutrition-goals")) return Response.json({ goals: null, targets: null });
      const key = url.includes("/sessions/active") ? "active"
        : url.includes("/sessions/match-attention") ? "matches"
          : url.includes("/api/v1/work-intervals") ? "work" : "dashboard";
      const count = (requestCounts.get(key) ?? 0) + 1;
      requestCounts.set(key, count);
      if (key === "dashboard") {
        return Response.json({
          today: null,
          todayTrainingDay: emptyTrainingDayFact(todayInCalendarTimeZone()),
          recentDays: [],
          recentTrainingDays: [],
          hasToday: false,
          lastSync: { at: null, status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
        });
      }
      if (count === 1) return new Response(null, { status: 500 });
      if (key === "active") return Response.json({ session: null });
      if (key === "matches") return Response.json({ sessions: [], totalCount: 0 });
      return Response.json({ intervals: [] });
    }));

    const view = render(<DashboardClient />);
    expect(await screen.findByText("Could not check workout matches.")).toBeTruthy();
    expect(await screen.findByText("Could not check the active workout.")).toBeTruthy();
    expect(await screen.findByText("Could not load work activity.")).toBeTruthy();

    localeState.locale = "uk";
    view.rerender(<DashboardClient />);
    expect(screen.queryByLabelText("Match attention")).toBeNull();
    expect(screen.queryByLabelText("Active session")).toBeNull();
    expect(await screen.findByText("Робочі інтервали за сьогодні не записані.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect([...requestCounts.values()]).toEqual([2, 2, 2, 2]);
  });

  it("shows body fat calibrated from the latest InBody report, not the scale reading", async () => {
    const today = todayInCalendarTimeZone();
    const anchorDate = new Date(Date.parse(`${today}T00:00:00Z`) - 5 * 86_400_000).toISOString().slice(0, 10);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) {
        return Response.json({ measurements: [{ measuredOn: anchorDate, bodyFatPercent: 26 }] });
      }
      if (url.includes("/api/v1/model/history")) {
        // Model fat % is 25.0 at the report and 25.5 today, so the InBody line reads 26.0 + 0.5.
        return Response.json({ days: [
          { date: anchorDate, fatMassKg: 20, endWeightKg: 80 },
          { date: today, fatMassKg: 20.4, endWeightKg: 80 },
        ] });
      }
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return Response.json({
        today: { date: today, weightKg: 86.2, bodyFatPercent: 26.2 },
        todayTrainingDay: emptyTrainingDayFact(today),
        recentDays: [],
        recentTrainingDays: [],
        hasToday: true,
        lastSync: { at: null, status: null },
        restingHeartRate: { latestBpm: null, timestamp: null },
        sleep: null,
      });
    }));

    render(<DashboardClient />);
    const row = () => screen.getByText("Body fat").closest("div");
    await waitFor(() => expect(row()?.querySelector("strong")?.textContent).toBe(formatMetric(26.5, "en-US")));
    expect(row()?.querySelector("strong")?.textContent).not.toBe(formatMetric(26.2, "en-US"));
  });

  it("shows yesterday's latest available InBody-calibrated body fat when today has no modeled day", async () => {
    const today = todayInCalendarTimeZone();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const anchorDate = new Date(Date.parse(`${today}T00:00:00Z`) - 5 * 86_400_000).toISOString().slice(0, 10);
    const modelUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) {
        return Response.json({ measurements: [{ measuredOn: anchorDate, bodyFatPercent: 26 }] });
      }
      if (url.includes("/api/v1/model/history")) {
        modelUrls.push(url);
        // Model never models today; latest completed day is yesterday (25.0 -> 24.6 => 26.0 - 0.4 = 25.6).
        return Response.json({ days: [
          { date: anchorDate, fatMassKg: 20, endWeightKg: 80 },
          { date: yesterday, fatMassKg: 19.68, endWeightKg: 80 },
        ] });
      }
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return Response.json({
        today: { date: today, weightKg: 86.2, bodyFatPercent: 27.1, averageWalkingSpeedKmh: null },
        todayTrainingDay: emptyTrainingDayFact(today),
        recentDays: [],
        recentTrainingDays: [],
        hasToday: true,
        lastSync: { at: null, status: null },
        restingHeartRate: { latestBpm: null, timestamp: null },
        sleep: null,
      });
    }));

    render(<DashboardClient />);
    const fatRow = () => screen.getByText("Body fat").closest("div");
    await waitFor(() => expect(fatRow()?.querySelector("strong")?.textContent).toBe(formatMetric(25.6, "en-US")));
    expect(modelUrls.some((url) => url.includes("includePending=true"))).toBe(true);
  });

  it("fetches model history from the earliest InBody anchor so prior-segment days stay continuous in the 7-day sparkline", async () => {
    const today = todayInCalendarTimeZone();
    const dayMinus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    const firstAnchor = dayMinus(25);
    const secondAnchor = dayMinus(1);
    const expectedFrom = dayMinus(28);
    const modelUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) {
        return Response.json({
          measurements: [
            { measuredOn: firstAnchor, bodyFatPercent: 18.0 },
            { measuredOn: secondAnchor, bodyFatPercent: 16.9 },
          ],
        });
      }
      if (url.includes("/api/v1/model/history")) {
        modelUrls.push(url);
        return Response.json({
          days: [
            { date: firstAnchor, fatMassKg: 16.0, endWeightKg: 80 }, // 20.0%
            { date: dayMinus(4), fatMassKg: 15.6, endWeightKg: 80 }, // 19.5% -> 18.0 - 0.5 = 17.5%
            { date: dayMinus(3), fatMassKg: 15.52, endWeightKg: 80 }, // 19.4% -> 17.4%
            { date: dayMinus(2), fatMassKg: 15.44, endWeightKg: 80 }, // 19.3% -> 17.3%
            { date: secondAnchor, fatMassKg: 15.2, endWeightKg: 80 }, // anchored at 16.9%
          ],
        });
      }
      if (url.includes("/api/v1/profile/nutrition-goals")) return Response.json({ goals: null, targets: null });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return Response.json({
        today: { date: today, weightKg: 84.8, bodyFatPercent: 21.0 },
        todayTrainingDay: emptyTrainingDayFact(today),
        recentDays: [{ date: today, weightKg: 84.8, bodyFatPercent: 21.0 }],
        recentTrainingDays: [emptyTrainingDayFact(today)],
        hasToday: true,
        lastSync: { at: null, status: null },
        restingHeartRate: { latestBpm: null, timestamp: null },
        sleep: null,
      });
    }));

    render(<DashboardClient />);
    const fatRow = () => within(screen.getByLabelText("Body")).getByText("Body fat").closest("div");
    await waitFor(() => expect(fatRow()?.querySelector("strong")?.textContent).toBe(formatMetric(16.9, "en-US")));
    expect(modelUrls.some((url) => url.includes(`from=${expectedFrom}`))).toBe(true);
    // Sparkline must contain all 4 modeled days in the 7-day window (not just 1 dot for secondAnchor)
    const bodyCard = screen.getByLabelText("Body");
    const fatSparkline = bodyCard.querySelector('svg[aria-label="7-day trend: Body fat"]');
    expect(fatSparkline).not.toBeNull();
    expect(fatSparkline?.querySelectorAll('g[role="button"]').length).toBeGreaterThanOrEqual(4);
    expect(fatSparkline?.querySelector("polyline")).not.toBeNull();
    expect(bodyCard.textContent).not.toContain("InBody");
  });

  it("falls back to scale body fat and scale sparkline when no InBody measurements exist", async () => {
    const today = todayInCalendarTimeZone();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) {
        return Response.json({ measurements: [] });
      }
      if (url.includes("/api/v1/profile/nutrition-goals")) return Response.json({ goals: null, targets: null });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return Response.json({
        today: { date: today, weightKg: 82.4, bodyFatPercent: 24.5 },
        todayTrainingDay: emptyTrainingDayFact(today),
        recentDays: [
          { date: today, weightKg: 82.4, bodyFatPercent: 24.5 },
          { date: yesterday, weightKg: 82.6, bodyFatPercent: 24.8 },
        ],
        recentTrainingDays: [emptyTrainingDayFact(today), emptyTrainingDayFact(yesterday)],
        hasToday: true,
        lastSync: { at: null, status: null },
        restingHeartRate: { latestBpm: null, timestamp: null },
        sleep: null,
      });
    }));

    render(<DashboardClient />);
    const fatRow = () => within(screen.getByLabelText("Body")).getByText("Body fat").closest("div");
    await waitFor(() => expect(fatRow()?.querySelector("strong")?.textContent).toBe(formatMetric(24.5, "en-US")));
    expect(screen.queryByText("No InBody")).toBeNull();
    const bodyCard = screen.getByLabelText("Body");
    const fatSparkline = bodyCard.querySelector('svg[aria-label="7-day trend: Body fat"]');
    expect(fatSparkline).not.toBeNull();
    expect(fatSparkline?.querySelectorAll('g[role="button"]').length).toBeGreaterThanOrEqual(2);
    expect(fatSparkline?.querySelector("polyline")).not.toBeNull();
  });

  it("hides both body fat row and sparkline when bodyFatTracking is disabled", async () => {
    const today = todayInCalendarTimeZone();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) {
        return Response.json({ measurements: [{ measuredOn: yesterday, bodyFatPercent: 16.9 }] });
      }
      if (url.includes("/api/v1/model/history")) {
        return Response.json({ days: [{ date: yesterday, fatMassKg: 14.0, endWeightKg: 82.4 }] });
      }
      if (url.includes("/api/v1/profile/nutrition-goals")) return Response.json({ goals: null, targets: null });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return Response.json({
        today: { date: today, weightKg: 82.4, bodyFatPercent: 24.5 },
        todayTrainingDay: emptyTrainingDayFact(today),
        recentDays: [{ date: today, weightKg: 82.4, bodyFatPercent: 24.5 }],
        recentTrainingDays: [emptyTrainingDayFact(today)],
        hasToday: true,
        lastSync: { at: null, status: null },
        restingHeartRate: { latestBpm: null, timestamp: null },
        sleep: null,
        healthSyncPreferences: {
          bodyFatTracking: false,
        },
      });
    }));

    render(<DashboardClient />);
    await waitFor(() => expect(within(screen.getByLabelText("Body")).getByText("Weight")).toBeTruthy());
    await waitFor(() => expect(within(screen.getByLabelText("Body")).queryByText("Body fat")).toBeNull());
    const bodyCard = screen.getByLabelText("Body");
    expect(bodyCard.querySelector('svg[aria-label="7-day trend: Body fat"]')).toBeNull();
  });

  it("shows walking-speed fallback without extra labels when today has no speed record", async () => {
    const today = todayInCalendarTimeZone();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: { date: today, weightKg: 86.2, bodyFatPercent: null, averageWalkingSpeedKmh: null },
          todayTrainingDay: emptyTrainingDayFact(today),
          recentDays: [],
          recentTrainingDays: [],
          hasToday: true,
          lastSync: { at: null, status: null },
          restingHeartRate: { latestBpm: null, timestamp: null },
          sleep: null,
          walkingSpeedFallbackKmh: 5.15,
        });
      }
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response(null, { status: 404 });
    }));

    render(<DashboardClient demoMode />);
    await screen.findByText("No work intervals recorded today.");
    const speedRow = screen.getByText("Average Walking Speed").closest("div");
    expect(speedRow?.querySelector("strong")?.textContent).toBe(formatMetric(5.15, "en-US", 1));
    expect(speedRow?.querySelector("span")?.textContent).toBe("km/h");
  });

  it("lets the user stop waiting for Garmin from the Dashboard", async () => {
    const requests: Array<{ url: string; method: string; body: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null });
      if (url.includes("/api/v1/dashboard")) return Response.json({
        today: null,
        todayTrainingDay: emptyTrainingDayFact(todayInCalendarTimeZone()),
        recentDays: [],
        recentTrainingDays: [],
        hasToday: false,
        lastSync: { at: null, status: null },
        restingHeartRate: { latestBpm: null, timestamp: null },
        sleep: null,
      });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [{
        id: 21,
        status: "COMPLETED",
        entryMode: "LIVE",
        programId: 7,
        programName: "Full body A",
        webStartedAt: "2026-12-01T10:00:00.000Z",
        webEndedAt: "2026-12-01T11:00:00.000Z",
        occurrenceAt: "2026-12-01T10:00:00.000Z",
        matchStatus: "PENDING",
        matchMethod: null,
        matchedWorkoutId: null,
      }], totalCount: 1 });
      if (url.includes("/sessions/21/match")) return Response.json({ session: { matchStatus: "UNMATCHED" } });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response("not found", { status: 404 });
    }));

    const user = userEvent.setup();
    render(<DashboardClient />);
    const stopButton = await screen.findByRole("button", { name: "Stop waiting for Garmin" });
    await user.click(stopButton);

    expect(await screen.findByRole("dialog", { name: "Are you sure?" })).toBeTruthy();
    expect(requests.some(({ method }) => method === "POST")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Stop waiting for Garmin" })).toBeTruthy();
    expect(requests.some(({ method }) => method === "POST")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Stop waiting for Garmin" }));
    await user.click(await screen.findByRole("button", { name: "Yes, stop waiting" }));

    expect(await screen.findByRole("dialog", { name: "Done" })).toBeTruthy();
    expect(screen.getByText("Garmin wait stopped. Recorded sets are preserved.")).toBeTruthy();
    expect(screen.getByText("Full body A")).toBeTruthy();
    expect(requests.find(({ method }) => method === "POST")).toMatchObject({
      url: "/api/v1/training/sessions/21/match",
      body: JSON.stringify({ workoutId: null }),
    });
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByText("Full body A")).toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows a centered error dialog and keeps the Dashboard attention item after a failed stop", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/dashboard")) return Response.json({
        today: null,
        todayTrainingDay: emptyTrainingDayFact(todayInCalendarTimeZone()),
        recentDays: [], recentTrainingDays: [], hasToday: false,
        lastSync: { at: null, status: null }, restingHeartRate: { latestBpm: null, timestamp: null }, sleep: null,
      });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [{
        id: 21, status: "COMPLETED", entryMode: "LIVE", programId: 7, programName: "Full body A",
        webStartedAt: "2026-12-01T10:00:00.000Z", webEndedAt: "2026-12-01T11:00:00.000Z",
        occurrenceAt: "2026-12-01T10:00:00.000Z", matchStatus: "PENDING", matchMethod: null, matchedWorkoutId: null,
      }], totalCount: 1 });
      if (url.includes("/sessions/21/match")) return new Response("failed", { status: 500 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response("not found", { status: 404 });
    }));

    const user = userEvent.setup();
    render(<DashboardClient />);
    await user.click(await screen.findByRole("button", { name: "Stop waiting for Garmin" }));
    await user.click(await screen.findByRole("button", { name: "Yes, stop waiting" }));

    expect(await screen.findByRole("dialog", { name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("Could not stop waiting for Garmin. Please try again.")).toBeTruthy();
    expect(screen.getByText("Full body A")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("Full body A")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("switches dashboard measurements when clicking a recent-day row and renders sparklines, nutrition goals, and sleep bar", async () => {
    const today = todayInCalendarTimeZone();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const todayRow = {
      date: today,
      updatedAt: `${today}T09:00:00.000Z`,
      weightKg: 82.4,
      bodyFatPercent: null,
      caloriesKcal: 2100,
      proteinG: 160,
      fatG: 70,
      carbsG: 205,
      steps: 8500,
      activeEnergyKcal: null,
      averageWalkingSpeedKmh: 5.1,
      walkingDistanceKm: null,
      strengthTrainingMinutes: null,
      workouts: [],
      totalWorkoutMinutes: 0,
      workoutSource: "none",
    };
    const yesterdayRow = {
      ...todayRow,
      date: yesterday,
      weightKg: 82.9,
      caloriesKcal: 2450,
      proteinG: 175,
      steps: 11200,
    };
    let dashboardCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/dashboard")) {
        dashboardCalls += 1;
        return Response.json({
          today: todayRow,
          todayTrainingDay: emptyTrainingDayFact(today),
          recentDays: [todayRow, yesterdayRow],
          recentTrainingDays: [emptyTrainingDayFact(today), emptyTrainingDayFact(yesterday)],
          hasToday: true,
          lastSync: { at: `${today}T09:00:00.000Z`, status: null },
          restingHeartRate: { latestBpm: 56, timestamp: `${today}T08:00:00.000Z` },
          sleep: {
            sleepDate: today,
            totalSleepMinutes: 450,
            timeInBedMinutes: 480,
            deepMinutes: 95,
            remMinutes: 110,
            awakeMinutes: 30,
          },
          healthSyncPreferences: { healthSyncEnabled: true, watchForStrengthTraining: true, bodyFatTracking: true, sleepDuration: true, sleepPhases: true, restingHeartRate: true },
        });
      }
      if (url.includes("/api/v1/profile/nutrition-goals")) {
        return Response.json({ goals: { mode: "percent" }, targets: { calorieKcal: 2500, proteinG: 170, fatG: 75, carbsG: 280 } });
      }
      if (url.includes("/api/v1/profile/body-composition-reference-measurements")) return Response.json({ measurements: [] });
      if (url.includes("/sessions/active")) return Response.json({ session: null });
      if (url.includes("/sessions/match-attention")) return Response.json({ sessions: [], totalCount: 0 });
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response(null, { status: 404 });
    }));

    const user = userEvent.setup();
    render(<DashboardClient />);

    expect(await screen.findByTestId("dashboard-nutrition-visual")).toBeTruthy();
    expect(screen.getByTestId("dashboard-sleep-bar")).toBeTruthy();
    expect(screen.getByText("Asleep 94%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next day" }).hasAttribute("disabled")).toBe(true);
    expect(within(screen.getByLabelText("Nutrition")).getByRole("link", { name: "Diary →" }).getAttribute("href")).toBe(`/calorie-diary?date=${today}`);

    // Tap the date trigger to open the mini-calendar and select yesterday — switches snapshot immediately without refetching /api/v1/dashboard
    await user.click(screen.getByRole("button", { name: `Pick date (${formatCalendarDay(today, "en-US")})` }));
    expect(screen.getByRole("dialog", { name: "Date picker calendar" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: formatCalendarDay(yesterday, "en-US") }));
    expect(screen.queryByRole("dialog", { name: "Date picker calendar" })).toBeNull();
    expect(screen.getByText(`Record for ${formatCalendarDay(yesterday, "en-US")}`)).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get("date")).toBe(yesterday);
    expect(screen.getByRole("button", { name: "Back to today" })).toBeTruthy();
    // Yesterday had no own sleep/RHR on the row -> must show empty instead of leaking today's latest
    expect(screen.getByText("No sleep data")).toBeTruthy();
    expect(screen.getByLabelText("Resting Heart Rate").textContent).toContain("No data");
    expect(screen.queryByText("Last 7 days")).toBeNull();
    expect(dashboardCalls).toBe(1);

    // Return to today -> restores today's latest sleep and RHR and clears ?date from URL
    await user.click(screen.getByRole("button", { name: "Back to today" }));
    expect(screen.getByText("Today’s record")).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get("date")).toBeNull();
    expect(screen.getByText("Asleep 94%")).toBeTruthy();
    expect(screen.getByLabelText("Resting Heart Rate").textContent).toContain("56 bpm");

    // Manual refresh reloads dashboard
    await user.click(screen.getByRole("button", { name: "Refresh measurements" }));
    await waitFor(() => expect(dashboardCalls).toBe(2));
  });

  it("hides cards, sparklines, sleep phases, and table columns when profile preferences are switched off", async () => {
    const today = todayInCalendarTimeZone();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const makeRow = (date: string) => ({
      date,
      updatedAt: `${date}T09:00:00.000Z`,
      weightKg: 82.4,
      bodyFatPercent: 24.5,
      caloriesKcal: 2100,
      proteinG: 160,
      fatG: 70,
      carbsG: 205,
      steps: 8500,
      activeEnergyKcal: null,
      averageWalkingSpeedKmh: 5.1,
      walkingDistanceKm: null,
      strengthTrainingMinutes: null,
      workouts: [],
      totalWorkoutMinutes: 40,
      workoutSource: "none",
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/dashboard")) {
        return Response.json({
          today: makeRow(today),
          todayTrainingDay: emptyTrainingDayFact(today),
          recentDays: [makeRow(today), makeRow(yesterday)],
          recentTrainingDays: [emptyTrainingDayFact(today), emptyTrainingDayFact(yesterday)],
          hasToday: true,
          lastSync: { at: null, status: null },
          restingHeartRate: { latestBpm: 54, timestamp: `${today}T08:00:00.000Z` },
          sleep: {
            sleepDate: today,
            totalSleepMinutes: 450,
            timeInBedMinutes: 480,
            deepMinutes: 95,
            remMinutes: 110,
            awakeMinutes: 30,
          },
          healthSyncPreferences: {
            healthSyncEnabled: false,
            weightTracking: false,
            bodyFatTracking: false,
            nutritionTracking: false,
            stepsTracking: true,
            walkingSpeedSync: false,
            trainingTracking: false,
            watchForStrengthTraining: false,
            stepperSync: false,
            heartRate: false,
            restingHeartRate: false,
            sleepDuration: true,
            sleepPhases: false,
            walkingDistance: false,
          },
        });
      }
      if (url.includes("/api/v1/work-intervals")) return Response.json({ intervals: [] });
      return new Response(null, { status: 404 });
    }));

    render(<DashboardClient demoMode />);

    await screen.findByText("No work intervals recorded today.");
    const grid = document.querySelector("[role='group'][aria-label='Daily measurements']")!;
    expect(grid.getAttribute("data-partial")).toBe("true");
    expect(screen.queryByLabelText("Body")).toBeNull();
    expect(screen.queryByLabelText("Nutrition")).toBeNull();
    expect(screen.queryByLabelText("Resting Heart Rate")).toBeNull();
    expect(screen.getByLabelText("Movement")).toBeTruthy();
    expect(screen.getByLabelText("Sleep")).toBeTruthy();
    expect(screen.queryByTestId("dashboard-sleep-bar")).toBeNull();
    expect(screen.queryByText("Average Walking Speed")).toBeNull();
    expect(screen.queryByText("Today’s workouts")).toBeNull();
    expect(screen.queryByText("Last 7 days")).toBeNull();
  });
});
