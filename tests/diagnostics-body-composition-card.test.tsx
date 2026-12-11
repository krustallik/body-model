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
import type { DiagnosticsDto } from "@/modules/model-diagnostics/model-diagnostics.types";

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
  usePathname: () => "/diagnostics",
}));

vi.mock("@/components/app-nav", () => ({
  AppNav: () => <nav data-testid="app-nav" />,
}));

vi.mock("@/components/help-tip", () => ({
  HelpTip: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="help">{children}</span>
  ),
}));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA", setLocale: () => undefined }),
}));

import { DiagnosticsClient } from "@/app/diagnostics/diagnostics-client";

function diagnosticsDto(): DiagnosticsDto {
  return {
    episode: {
      id: 1,
      modelVersion: "test",
      timezone: "Europe/Bratislava",
      startDate: "2026-01-01",
      latestModeledDate: "2026-09-18",
      updatedAt: "2026-09-18T12:00:00.000Z",
    },
    currentState: {
      level: "good",
      status: "available",
      source: "deterministic",
      predictedWeightKg: 89.4,
      filteredWeightKg: 89.2,
      fatMassKg: 24.4,
      leanTissueKg: 44.7,
      glycogenAndExtracellularFluidMassKg: 20.3,
      dynamicRmrKcalPerDay: 1800,
      modeledTdeeKcalPerDay: 3053,
    },
    experimentalEnergySummary: {
      restingRmrKcalPerDay: 1800,
      recentTypicalMaintenanceKcalPerDay: 2900,
      todayEstimatedExpenditureKcalPerDay: 3053,
      latestModeledExpenditureKcalPerDay: 3053,
      typicalMaintenanceEligibleDays: 22,
      typicalMaintenanceWindowDays: 28,
    },
    energyHistory: {
      latestModeledDay: { date: "2026-09-18", status: "complete", expenditureKcalPerDay: 3053 },
      previousCompletedDays: [
        { date: "2026-09-11", expenditureKcalPerDay: null },
        { date: "2026-09-12", expenditureKcalPerDay: null },
        { date: "2026-09-13", expenditureKcalPerDay: null },
        { date: "2026-09-14", expenditureKcalPerDay: null },
        { date: "2026-09-15", expenditureKcalPerDay: null },
        { date: "2026-09-16", expenditureKcalPerDay: null },
        { date: "2026-09-17", expenditureKcalPerDay: 3020 },
      ],
    },
    dataContinuity: {
      level: "good",
      recentWindowDays: 28,
      windowStartDate: "2026-08-21",
      windowEndDate: "2026-09-18",
      modeledDayCount: 28,
      completeDayCount: 28,
      incompleteDayCount: 0,
      nutrition: { observedDayCount: 28, imputedDayCount: 0, unresolvedDayCount: 0 },
      weightObservationCount: 20,
      fullHistory: {
        startDate: "2026-07-23", endDate: "2026-09-18", calendarDayCount: 58,
        modeledDayCount: 56, completeDayCount: 54, incompleteDayCount: 2,
        unmodeledCalendarDayCount: 2, observedNutritionDayCount: 48,
        imputedNutritionDayCount: 6, unresolvedNutritionDayCount: 2, weightObservationCount: 39,
      },
      unknownIntervalCount: 0,
      unresolvedDayCount: 0,
      noWorkIntervalSemantics: "zero-occupational-work-not-missing",
    },
    personalization: {
      level: "limited",
      status: "insufficient-history",
      accepted: false,
      activeParameters: [],
      calibrationDecision: { attemptEligibility: "ineligible", outcome: "not-attempted", validation: "not-run", reasons: [] },
      personalOffsetKcalPerDay: 0,
      activityCalibration: 1,
      initialization: {
        estimatedCorrectionKcalPerDay: 0,
        confidence: "insufficient",
        appliedCorrectionKcalPerDay: 0,
        applied: false,
        explanation: "not applied",
      },
      evidence: {
        completeDayCount: 28,
        observationCount: 10,
        observationSpanDays: 20,
        activityStandardDeviationKcalPerDay: 40,
        activityCoefficientOfVariation: 0.1,
      },
      gates: [],
      nextGate: null,
      warnings: [],
    },
    recovery: {
      level: "good",
      status: "not-required",
      usableForForecast: true,
      observationCount: null,
      validParticleFraction: null,
      normalizedEffectiveSampleSize: null,
      maximumWeight: null,
      algorithmVersion: null,
      qualityReasons: [],
      supportWarnings: [],
      gaps: [],
    },
    forecastReadiness: {
      level: "good",
      allowed: true,
      initialStateSource: "deterministic",
      reasons: [],
    },
    limitations: [
      { id: "latent-state-not-scale-reading", scope: "current-state" },
      { id: "hold-ecf", scope: "model" },
    ],
  };
}

describe("DiagnosticsClient body-composition card", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(diagnosticsDto())));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders Hall compartments that reconcile to estimated weight without FFM mislabel", async () => {
    render(<DiagnosticsClient />);
    await waitFor(() => {
      expect(screen.getByText("Що модель оцінює зараз")).toBeTruthy();
    });
    expect(screen.getByText("Нежирова тканина (без глікогену й ECF)")).toBeTruthy();
    expect(screen.getByText("Глікоген, вода й ECF")).toBeTruthy();
    expect(screen.queryByText("М’язи й інше без жиру")).toBeNull();
    expect(screen.getByText("89.4 kg")).toBeTruthy();
    expect(screen.getByText("24.4 kg")).toBeTruthy();
    expect(screen.getByText("44.7 kg")).toBeTruthy();
    expect(screen.getByText("20.3 kg")).toBeTruthy();
    expect(screen.getByText("3053 kcal")).toBeTruthy();
  });

  it("separates full modeled history from the rolling 28-day window and forecast accuracy", async () => {
    render(<DiagnosticsClient />);
    expect(await screen.findByText("54/56 повних модельних днів")).toBeTruthy();
    expect(screen.getByText(/58 календарних днів/)).toBeTruthy();
    expect(screen.getByText(/2 без модельного дня/)).toBeTruthy();
    expect(screen.getByText("Харчування · до 28 календарних днів")).toBeTruthy();
    expect(screen.getByText(/Точність прогнозу ще недостатньо перевірена/)).toBeTruthy();
  });

  it("shows the persisted parameter-bound rejection instead of generic lack of improvement", async () => {
    const dto = diagnosticsDto();
    dto.personalization.status = "defaults-retained";
    dto.personalization.calibrationDecision = {
      attemptEligibility: "full", outcome: "rejected", validation: "not-run", reasons: ["parameter-at-bound"],
    };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(dto)));
    render(<DiagnosticsClient />);
    expect(await screen.findByText("Кандидат уперся в межу параметра; типові налаштування залишено.")).toBeTruthy();
    expect(screen.getByText(/Виконані технічні критерії для спроби повного калібрування/)).toBeTruthy();
    expect(screen.getByText(/Результат: кандидат відхилено/)).toBeTruthy();
    expect(screen.queryByText(/не покращило перевірку/)).toBeNull();
  });

  it("recovers pending diagnostics automatically without posting a recalculation", async () => {
    let diagnosticsReads = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      expect(init?.method).toBeUndefined();
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? { refreshPending: true } : diagnosticsDto());
      }
      if (path === "/api/forecast/action") return Response.json({ state: "complete" });
      if (path === "/api/forecast/recent-habits") return Response.json({ error: "no_active_episode" }, { status: 404 });
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(await screen.findByText("89.4 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(diagnosticsReads).toBe(2);
    expect(fetch.mock.calls.map(([input]) => String(input)).filter((path) => path !== "/api/forecast/recent-habits")).toEqual([
      "/api/diagnostics", "/api/forecast/action", "/api/diagnostics",
    ]);
  }, 6000);

  it("hides prior diagnostics through queued refresh and retry-wait while keeping retry actions available", async () => {
    let resolveRefreshStatus: ((response: Response) => void) | undefined;
    let statusReads = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") return Response.json(diagnosticsDto());
      if (path === "/api/forecast/action" && init?.method === "POST") return Response.json({ status: "queued" });
      if (path === "/api/forecast/action") {
        statusReads += 1;
        if (statusReads === 1) return Response.json({ state: "complete", generation: 4, completedGeneration: 4, manualRecalculationGeneration: 4 });
        return await new Promise<Response>((resolve) => { resolveRefreshStatus = resolve; });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText(/Перераховуємо модель/)).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(screen.queryByText("54/56 повних модельних днів")).toBeNull();

    await waitFor(() => expect(resolveRefreshStatus).toBeTypeOf("function"), { timeout: 3000 });
    await act(async () => { resolveRefreshStatus!(Response.json({ state: "retry-wait", generation: 5, completedGeneration: 4, manualRecalculationGeneration: 5 })); });
    expect(await screen.findByText("Діагностика недоступна")).toBeTruthy();
    expect(screen.getByText("Останній перерахунок не завершився. Чинною лишається попередня збережена модель; наступна спроба буде пізніше.")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(screen.getByRole("button", { name: "Повторити перевірку" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Перерахувати модель" })).toBeTruthy();
  }, 6000);

  it("keeps prior diagnostics hidden until a queued refresh completes and fresh diagnostics load", async () => {
    let resolveRefreshStatus: ((response: Response) => void) | undefined;
    let diagnosticsReads = 0;
    let statusReads = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? diagnosticsDto() : fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") return Response.json({ status: "queued" });
      if (path === "/api/forecast/action") {
        statusReads += 1;
        if (statusReads === 1) return Response.json({ state: "complete", generation: 4, completedGeneration: 4, manualRecalculationGeneration: 4 });
        return await new Promise<Response>((resolve) => { resolveRefreshStatus = resolve; });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText(/Перераховуємо модель/)).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();

    await waitFor(() => expect(resolveRefreshStatus).toBeTypeOf("function"), { timeout: 3000 });
    await act(async () => { resolveRefreshStatus!(Response.json({ state: "complete", generation: 5, completedGeneration: 5, manualRecalculationGeneration: 5 })); });
    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
  }, 7000);

  it("reconciles an accepted refresh whose POST response is lost before showing fresh diagnostics", async () => {
    let diagnosticsReads = 0;
    let refreshStatusReads = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? diagnosticsDto() : fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") {
        throw new TypeError("Failed to fetch");
      }
      if (path === "/api/forecast/action") {
        refreshStatusReads += 1;
        return Response.json({
          state: refreshStatusReads === 1 ? "complete" : refreshStatusReads === 2 ? "queued" : "complete",
          generation: refreshStatusReads === 1 ? 1 : 2,
          completedGeneration: refreshStatusReads === 1 ? 1 : refreshStatusReads === 2 ? 1 : 2,
          manualRecalculationGeneration: refreshStatusReads === 1 ? 1 : 2,
          stage: "queued",
        });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();

    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(refreshStatusReads).toBe(3);
    expect(diagnosticsReads).toBe(2);
  }, 7000);

  it("waits for a newer generation when reconciliation first sees the previous completed generation", async () => {
    let diagnosticsReads = 0;
    let statusReads = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? diagnosticsDto() : fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") {
        return new Response(JSON.stringify({ error: "operation_in_progress" }), { status: 429 });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        const status = statusReads <= 2
          ? { state: "complete", generation: 8, completedGeneration: 8, manualRecalculationGeneration: 8 }
          : statusReads === 3
            ? { state: "queued", generation: 9, completedGeneration: 8, manualRecalculationGeneration: 9, stage: "queued" }
            : { state: "complete", generation: 9, completedGeneration: 9, manualRecalculationGeneration: 9 };
        return Response.json(status);
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();

    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(statusReads).toBe(4);
    expect(diagnosticsReads).toBe(2);
  }, 7000);

  it("joins the same manual generation when an ambiguous retry-wait submission resets it to queued", async () => {
    let diagnosticsReads = 0;
    let statusReads = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? diagnosticsDto() : fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") {
        return new Response(JSON.stringify({ error: "operation_in_progress" }), { status: 429 });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        const status = statusReads === 1
          ? { state: "retry-wait", generation: 5, completedGeneration: 4, manualRecalculationGeneration: 5 }
          : statusReads === 2
            ? { state: "queued", generation: 5, completedGeneration: 4, manualRecalculationGeneration: 5, stage: "queued" }
            : { state: "complete", generation: 5, completedGeneration: 5, manualRecalculationGeneration: 5 };
        return Response.json(status);
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(statusReads).toBe(3);
  }, 7000);

  it("does not treat a source-only retry-wait completion as a manual refresh", async () => {
    let diagnosticsReads = 0;
    let statusReads = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsDto());
      }
      if (path === "/api/forecast/action" && init?.method === "POST") {
        return new Response(JSON.stringify({ error: "operation_in_progress" }), { status: 429 });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        if (statusReads === 1) return Response.json({
          state: "retry-wait", generation: 10, completedGeneration: 9, manualRecalculationGeneration: 9,
        });
        if (statusReads === 2) return Response.json({
          state: "complete", generation: 10, completedGeneration: 10, manualRecalculationGeneration: 9,
        });
        return Response.json({ error: "status-unavailable" }, { status: 503 });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(await screen.findByText("Не вдалося підтвердити запуск перерахунку. Перевіряємо його стан.", {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(diagnosticsReads).toBe(1);
  }, 7000);

  it("joins a pre-existing queued generation without posting another refresh", async () => {
    let diagnosticsReads = 0;
    let statusReads = 0;
    let posts = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? diagnosticsDto() : fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") {
        posts += 1;
        return Response.json({ status: "queued" });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        return Response.json(statusReads === 1
          ? { state: "queued", generation: 9, completedGeneration: 8, manualRecalculationGeneration: 9, stage: "queued" }
          : { state: "complete", generation: 9, completedGeneration: 9, manualRecalculationGeneration: 9 });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(posts).toBe(0);
  }, 7000);

  it("submits a manual refresh when preflight finds only source work pending", async () => {
    let diagnosticsReads = 0;
    let statusReads = 0;
    let posts = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return Response.json(diagnosticsReads === 1 ? diagnosticsDto() : fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") {
        posts += 1;
        return Response.json({ status: "queued", generation: 10 });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        return Response.json(statusReads === 1
          ? { state: "running", generation: 9, completedGeneration: 8, manualRecalculationGeneration: 8, stage: "claimed" }
          : statusReads === 2
            ? { state: "queued", generation: 10, completedGeneration: 8, manualRecalculationGeneration: 10, stage: "queued" }
            : { state: "complete", generation: 10, completedGeneration: 10, manualRecalculationGeneration: 10 });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(posts).toBe(1);
  }, 7000);

  it("times out a stalled preflight status read and restores current diagnostics without posting", async () => {
    let posts = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") return Response.json(diagnosticsDto());
      if (path === "/api/forecast/action" && init?.method === "POST") {
        posts += 1;
        return Response.json({ status: "queued" });
      }
      if (path === "/api/forecast/action") {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    const { container } = render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Model refresh status request timed out", {}, { timeout: 7000 })).toBeTruthy();
    expect(screen.getByText("89.4 kg")).toBeTruthy();
    expect(container.querySelector("main")?.getAttribute("aria-busy")).toBe("false");
    expect(posts).toBe(0);
  }, 8000);

  it("times out a stalled poll status read and keeps old diagnostics hidden", async () => {
    let statusReads = 0;
    let posts = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") return Response.json(diagnosticsDto());
      if (path === "/api/forecast/action" && init?.method === "POST") {
        posts += 1;
        return Response.json({ status: "queued" });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        if (statusReads === 1) return Response.json({
          state: "queued", generation: 12, completedGeneration: 11, manualRecalculationGeneration: 12, stage: "queued",
        });
        return { ok: true, json: () => new Promise<never>(() => undefined) } as unknown as Response;
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    const { container } = render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(await screen.findByText("Model refresh status request timed out", {}, { timeout: 7000 })).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(container.querySelector("main")?.getAttribute("aria-busy")).toBe("false");
    expect(posts).toBe(0);
  }, 8000);

  it("times out a stalled manual POST and reconciles without remaining busy", async () => {
    let statusReads = 0;
    let posts = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") return Response.json(diagnosticsDto());
      if (path === "/api/forecast/action" && init?.method === "POST") {
        posts += 1;
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      }
      if (path === "/api/forecast/action") {
        statusReads += 1;
        if (statusReads === 1) return Response.json({
          state: "idle", generation: 0, completedGeneration: 0, manualRecalculationGeneration: 0,
        });
        if (statusReads === 2) return Response.json({
          state: "idle", generation: 0, completedGeneration: 0, manualRecalculationGeneration: 0,
        });
        return Response.json({ error: "status-unavailable" }, { status: 503 });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    const { container } = render(<DiagnosticsClient />);
    expect(await screen.findByText("89.4 kg")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Перерахувати модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(await screen.findByText("Не вдалося підтвердити запуск перерахунку. Перевіряємо його стан.", {}, { timeout: 7000 })).toBeTruthy();
    expect(screen.queryByText("89.4 kg")).toBeNull();
    expect(container.querySelector("main")?.getAttribute("aria-busy")).toBe("false");
    expect(posts).toBe(1);
  }, 8000);

  it("clears no-active-model after an ambiguous initialization completes and current diagnostics load", async () => {
    let diagnosticsReads = 0;
    let statusReads = 0;
    const fresh = diagnosticsDto();
    fresh.currentState.predictedWeightKg = 90;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/diagnostics") {
        diagnosticsReads += 1;
        return diagnosticsReads === 1
          ? Response.json({ error: "no_active_episode" }, { status: 404 })
          : Response.json(fresh);
      }
      if (path === "/api/forecast/action" && init?.method === "POST") throw new TypeError("Failed to fetch");
      if (path === "/api/forecast/action") {
        statusReads += 1;
        return Response.json(statusReads === 1
          ? { state: "idle", generation: 0, completedGeneration: 0, manualRecalculationGeneration: 0 }
          : statusReads === 2
            ? { state: "queued", generation: 1, completedGeneration: 0, manualRecalculationGeneration: 1, stage: "queued" }
            : { state: "complete", generation: 1, completedGeneration: 1, manualRecalculationGeneration: 1 });
      }
      throw new Error(`Unexpected diagnostics request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    render(<DiagnosticsClient />);
    expect(await screen.findByText("Модель ще не створена")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Запустити модель" })[0]!);
    expect(await screen.findByText("Перераховуємо модель")).toBeTruthy();
    expect(await screen.findByText("90.0 kg", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("Модель ще не створена")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Перерахувати модель" }).length).toBeGreaterThan(0);
  }, 7000);

  it("explains modeled expenditure periods, completion status, and omits the misleading today estimate", async () => {
    render(<DiagnosticsClient />);
    expect(await screen.findByText("Енерговитрати останнього змодельованого дня")).toBeTruthy();
    expect(screen.getByText("Типова підтримка · середнє за 28 днів")).toBeTruthy();
    expect(screen.getByText("22/28 придатних модельних днів")).toBeTruthy();
    expect(screen.getByText("Сім календарних днів перед останнім змодельованим днем")).toBeTruthy();
    expect(screen.getByText(/Стан на останній змодельований день · розрахунок повний/)).toBeTruthy();
    expect(screen.getByText("Енерговитрати останнього змодельованого дня").parentElement?.parentElement?.textContent).toContain("18 вер. 2026 р.");
    expect(screen.getByText("17 вер. 2026 р.")).toBeTruthy();
    expect(screen.getAllByText("немає актуальної оцінки")).toHaveLength(6);
    expect(screen.getAllByText("оцінка моделі")).toHaveLength(7);
    expect(screen.getByText(/Значення останнього дня може відрізнятися/i)).toBeTruthy();
    expect(screen.queryByText("Сьогодні")).toBeNull();
  });

  it("shows every prior calendar date as unavailable when none has a current estimate", async () => {
    const dto = diagnosticsDto();
    dto.energyHistory.previousCompletedDays = dto.energyHistory.previousCompletedDays.map((day) => ({
      ...day,
      expenditureKcalPerDay: null,
    }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(dto)));

    const { container } = render(<DiagnosticsClient />);
    expect(await screen.findByText("Сім календарних днів перед останнім змодельованим днем")).toBeTruthy();
    expect(container.querySelectorAll("time[datetime]")).toHaveLength(7);
    expect(screen.getByText("Енерговитрати останнього змодельованого дня")).toBeTruthy();
    expect(screen.getAllByText("немає актуальної оцінки")).toHaveLength(7);
    expect(screen.queryByText("Актуальної енерговитрати за попередні дні немає.")).toBeNull();
  });

  it("keeps the seven-day calendar visible when the optional experimental summary is absent", async () => {
    const dto = diagnosticsDto();
    delete dto.experimentalEnergySummary;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(dto)));

    const { container } = render(<DiagnosticsClient />);
    expect(await screen.findByText("Сім календарних днів перед останнім змодельованим днем")).toBeTruthy();
    expect(container.querySelectorAll("time[datetime]")).toHaveLength(7);
    expect(screen.getByText("Енерговитрати останнього змодельованого дня")).toBeTruthy();
    expect(screen.queryByText("Типова підтримка · середнє за 28 днів")).toBeNull();
  });

  it("does not show a prior available expenditure as the latest day's missing estimate", async () => {
    const dto = diagnosticsDto();
    dto.experimentalEnergySummary = { ...dto.experimentalEnergySummary!, latestModeledExpenditureKcalPerDay: 3333 };
    dto.energyHistory.latestModeledDay = { date: "2026-09-18", status: "incomplete", expenditureKcalPerDay: null };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(dto));
    render(<DiagnosticsClient />);
    expect(await screen.findAllByText("немає оцінки")).toHaveLength(1);
    expect(screen.getAllByText("немає актуальної оцінки")).toHaveLength(6);
    expect(screen.queryByText("3333 kcal")).toBeNull();
  });

  it("says modeled days need refreshing when the current estimate is unavailable", async () => {
    const stale = diagnosticsDto();
    stale.episode.latestModeledDate = "2026-06-10";
    stale.dataContinuity.modeledDayCount = 4;
    stale.dataContinuity.completeDayCount = 4;
    stale.currentState.status = "unavailable";
    stale.currentState.predictedWeightKg = null;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(stale)));

    render(<DiagnosticsClient />);
    expect(await screen.findByText("Є пораховані дні, але поточна оцінка потребує оновлення")).toBeTruthy();
    expect(screen.queryByText("Порахованих днів ще немає")).toBeNull();
  });

  it("keeps the no-modeled-days message when coverage is zero", async () => {
    const empty = diagnosticsDto();
    empty.episode.latestModeledDate = null;
    empty.dataContinuity.modeledDayCount = 0;
    empty.dataContinuity.completeDayCount = 0;
    empty.currentState.status = "unavailable";
    empty.currentState.predictedWeightKg = null;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(empty)));

    render(<DiagnosticsClient />);
    expect(await screen.findByText("Порахованих днів ще немає")).toBeTruthy();
  });
});
