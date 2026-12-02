import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profileId: 7 as number | null,
  historyChart: vi.fn(),
}));

vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: vi.fn(async () => state.profileId === null ? null : { profileId: state.profileId }),
}));
vi.mock("@/modules/demo/local-demo-mode", () => ({ isLocalDemoMode: () => false }));
vi.mock("@/modules/days/day.repository", () => ({
  DailyMetricRepository: class {
    constructor(readonly profileId: number) {}
    historyChart = (input: unknown) => state.historyChart(this.profileId, input);
  },
}));

import { GET } from "@/app/api/v1/history/chart/route";

describe("GET /api/v1/history/chart", () => {
  beforeEach(() => {
    state.profileId = 7;
    state.historyChart.mockReset();
  });

  it("returns the selected range projection for the authenticated profile", async () => {
    state.historyChart.mockResolvedValue([{ date: "2026-04-30", steps: 5000 }]);
    const response = await GET(new Request("http://localhost/api/v1/history/chart?from=2026-04-01&to=2026-04-30"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ days: [{ date: "2026-04-30", steps: 5000 }] });
    expect(state.historyChart).toHaveBeenCalledWith(7, { from: "2026-04-01", to: "2026-04-30", page: 1 });
  });
});
