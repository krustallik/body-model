import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profileId: 7 as number | null,
  historyPage: vi.fn(),
}));

vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: vi.fn(async () => state.profileId === null ? null : { profileId: state.profileId }),
}));
vi.mock("@/modules/demo/local-demo-mode", () => ({ isLocalDemoMode: () => false }));
vi.mock("@/modules/profile/profile.repository", async () => (await import("./helpers/mock-profile-preferences")).mockProfileRepositoryModule);
vi.mock("@/modules/nutrition-source/nutrition-source.service", async () => (await import("./helpers/mock-profile-preferences")).mockNutritionSourceModule);
vi.mock("@/modules/days/day.repository", () => ({
  DailyMetricRepository: class {
    constructor(readonly profileId: number) {}
    historyPage = (input: unknown) => state.historyPage(this.profileId, input);
  },
}));

import { GET } from "@/app/api/v1/history/route";

describe("GET /api/v1/history", () => {
  beforeEach(() => {
    state.profileId = 7;
    state.historyPage.mockReset();
  });

  it("uses the authenticated profile and returns bounded page metadata", async () => {
    state.historyPage.mockResolvedValue({
      days: [{ date: "2026-04-30" }], trainingDays: [], page: 2, pageCount: 9,
      totalDateKeys: 83, hasPrevious: true, hasNext: true,
    });
    const response = await GET(new Request("http://localhost/api/v1/history?from=2026-01-01&to=2026-04-30&page=2"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ page: 2, pageCount: 9, totalDateKeys: 83 });
    expect(state.historyPage).toHaveBeenCalledWith(7, { from: "2026-01-01", to: "2026-04-30", page: 2 });
  });

  it("rejects profile spoofing and unauthenticated requests", async () => {
    state.profileId = null;
    expect((await GET(new Request("http://localhost/api/v1/history?to=2026-04-30"))).status).toBe(401);
    state.profileId = 7;
    expect((await GET(new Request("http://localhost/api/v1/history?to=2026-04-30&profileId=8"))).status).toBe(400);
    expect(state.historyPage).not.toHaveBeenCalled();
  });
});
