import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSessionPrincipal: vi.fn(),
  heartRateByDate: vi.fn(),
  summaryForDate: vi.fn(),
}));

vi.mock("@/modules/auth/access", () => ({ getSessionPrincipal: mocks.getSessionPrincipal }));
vi.mock("@/modules/demo/local-demo-mode", () => ({ isLocalDemoMode: () => false }));
vi.mock("@/modules/demo/local-demo-data", () => ({
  localDemoHeartRateForDate: vi.fn(),
  localDemoSleepForDate: vi.fn(),
}));
vi.mock("@/modules/days/day.repository", () => ({
  DailyMetricRepository: class {
    heartRateByDate = mocks.heartRateByDate;
  },
}));
vi.mock("@/modules/health/sleep.repository", () => ({
  SleepRepository: class {
    summaryForDate = mocks.summaryForDate;
  },
}));
vi.mock("@/modules/profile/profile.repository", () => ({
  profileRepository: { getHealthSyncPreferences: vi.fn() },
}));

import { GET as getHeartRate } from "@/app/api/v1/heart-rate/route";
import { GET as getSleep } from "@/app/api/v1/sleep/route";

describe.each([
  ["heart-rate", getHeartRate, "http://localhost/api/v1/heart-rate"],
  ["sleep", getSleep, "http://localhost/api/v1/sleep"],
])("%s route without a session", (_name, GET, url) => {
  beforeEach(() => {
    mocks.getSessionPrincipal.mockReset();
    mocks.getSessionPrincipal.mockResolvedValue(null);
  });

  it("answers 401 before it validates the query, so an anonymous caller learns nothing", async () => {
    for (const query of ["", "?date=not-a-date", "?date=2026-10-06"]) {
      const response = await GET(new Request(`${url}${query}`));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
    expect(mocks.heartRateByDate).not.toHaveBeenCalled();
    expect(mocks.summaryForDate).not.toHaveBeenCalled();
  });

  it("still validates the query for a signed-in caller", async () => {
    mocks.getSessionPrincipal.mockResolvedValue({ profileId: 1, userId: "u1", method: "session" });
    const response = await GET(new Request(url));
    expect(response.status).toBe(400);
  });
});
