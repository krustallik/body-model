/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HeartRateDayChart } from "@/app/history/heart-rate-day-chart";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div data-testid="hr-chart">{children}</div>,
  LineChart: ({ children, data }: { children: React.ReactNode; data: unknown }) => (
    <div data-chart={JSON.stringify(data)}>{children}</div>
  ),
  Line: (props: Record<string, unknown>) => <div data-line={String(props.dataKey)} />,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
}));

vi.mock("@/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", intlLocale: "uk-UA", setLocale: () => undefined }),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("HeartRateDayChart", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads heart rate and refetches when navigating to the previous day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-17T12:00:00.000Z"));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("date=2026-09-16")) {
        return jsonResponse({
          date: "2026-09-16",
          heartRate: {
            sampleCount: 2,
            minBpm: 70,
            maxBpm: 90,
            avgBpm: 80,
            latestBpm: 90,
            latestTimestamp: "2026-09-16T18:00:00.000Z",
            samples: [
              { timestamp: "2026-09-16T08:00:00.000Z", bpm: 70 },
              { timestamp: "2026-09-16T18:00:00.000Z", bpm: 90 },
            ],
          },
        });
      }
      return jsonResponse({
        date: "2026-09-17",
        heartRate: {
          sampleCount: 1,
          minBpm: 62,
          maxBpm: 62,
          avgBpm: 62,
          latestBpm: 62,
          latestTimestamp: "2026-09-17T09:00:00.000Z",
          samples: [{ timestamp: "2026-09-17T09:00:00.000Z", bpm: 62 }],
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<HeartRateDayChart />);

    await waitFor(() => {
      expect(screen.getByText("Пульс за день")).toBeTruthy();
      expect(screen.getByTestId("hr-chart")).toBeTruthy();
    });
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/v1/heart-rate?date=2026-09-17"))).toBe(true);

    await user.click(screen.getByRole("button", { name: "Попередній день" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes("date=2026-09-16"))).toBe(true);
      expect(screen.getByText("80 уд/хв")).toBeTruthy();
      expect(screen.getByText("90 уд/хв")).toBeTruthy();
      expect(screen.getByText("70 уд/хв")).toBeTruthy();
    });
  });

  it("selects today in Bratislava even when the runtime timezone is different", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-24T22:30:00.000Z"));
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ date: "2026-09-25", heartRate: {
      sampleCount: 0, minBpm: null, maxBpm: null, avgBpm: null, latestBpm: null, latestTimestamp: null, samples: [],
    } })));

    render(<HeartRateDayChart />);

    expect(screen.getByRole("button", { name: /25 вер\. 2026/ })).toBeTruthy();
  });

  it("auto-resolves the latest available date when fallbackLatest is enabled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-22T12:00:00.000Z"));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("fallback=latest");
      return jsonResponse({
        date: "2026-09-18",
        resolvedFromFallback: true,
        heartRate: {
          sampleCount: 1,
          minBpm: 64,
          maxBpm: 64,
          avgBpm: 64,
          latestBpm: 64,
          latestTimestamp: "2026-09-18T11:00:00.000Z",
          samples: [{ timestamp: "2026-09-18T11:00:00.000Z", bpm: 64 }],
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<HeartRateDayChart fallbackLatest />);

    await waitFor(() => {
      expect(screen.getByText("Останні дані")).toBeTruthy();
      expect(screen.getByRole("button", { name: /18 вер\. 2026/ })).toBeTruthy();
    });
  });

  it("shows an empty state when the selected day has no samples", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-17T12:00:00.000Z"));
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      date: "2026-09-17",
      heartRate: {
        sampleCount: 0,
        minBpm: null,
        maxBpm: null,
        avgBpm: null,
        latestBpm: null,
        latestTimestamp: null,
        samples: [],
      },
    })));

    render(<HeartRateDayChart />);
    await waitFor(() => {
      expect(screen.getByText("За 17 вер. 2026 р. даних пульсу немає")).toBeTruthy();
    });
  });
});
