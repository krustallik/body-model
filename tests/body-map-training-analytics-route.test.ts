import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordRefactorObservation } from "./refactor-comparator/capture";

const authAccess = vi.hoisted(() => ({
  getSessionPrincipal: vi.fn(),
}));
const analyticsRepository = vi.hoisted(() => ({
  readBodyMapTrainingAnalyticsV1: vi.fn(),
  readBodyMapStatsV2: vi.fn(),
}));

vi.mock("@/modules/auth/access", () => authAccess);
vi.mock("@/modules/training/body-map-training-analytics.repository", () => analyticsRepository);

import { GET } from "@/app/api/v1/training/body-map/analytics/route";

const base = "http://localhost/api/v1/training/body-map/analytics";

describe("GET /api/v1/training/body-map/analytics", () => {
  beforeEach(() => {
    authAccess.getSessionPrincipal.mockReset();
    analyticsRepository.readBodyMapTrainingAnalyticsV1.mockReset();
    analyticsRepository.readBodyMapStatsV2.mockReset();
  });

  it("reads only the authenticated profile and requested supported window", async () => {
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 41, userId: "u41", method: "session" });
    const analytics = { contract: "bodycast-body-map-training-analytics-v1" };
    analyticsRepository.readBodyMapTrainingAnalyticsV1.mockResolvedValue(analytics);

    const response = await GET(new Request(`${base}?weeks=12`));
    const body = await response.json();
    recordRefactorObservation("BODYMAP-ANALYTICS-01/authenticated-api", {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      body,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(body).toEqual({ analytics });
    expect(analyticsRepository.readBodyMapTrainingAnalyticsV1).toHaveBeenCalledWith(41, 12, expect.any(Date), undefined);
  });

  it("maps calendar month windows onto the backwards-compatible weeks argument", async () => {
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 41, userId: "u41", method: "session" });
    analyticsRepository.readBodyMapTrainingAnalyticsV1.mockResolvedValue({ contract: "bodycast-body-map-training-analytics-v1" });

    const response = await GET(new Request(`${base}?months=6`));

    expect(response.status).toBe(200);
    expect(analyticsRepository.readBodyMapTrainingAnalyticsV1).toHaveBeenCalledWith(41, 24, expect.any(Date), 6);
  });

  it("rejects unsupported windows without querying the diary", async () => {
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 41, userId: "u41", method: "session" });

    const response = await GET(new Request(`${base}?weeks=6`));

    expect(response.status).toBe(400);
    expect(analyticsRepository.readBodyMapTrainingAnalyticsV1).not.toHaveBeenCalled();
  });

  it("requires a session and does not return cacheable responses", async () => {
    authAccess.getSessionPrincipal.mockResolvedValue(null);

    const response = await GET(new Request(base));

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(analyticsRepository.readBodyMapTrainingAnalyticsV1).not.toHaveBeenCalled();
  });

  it("serves v2 BodyMap stats for 1m/2m/3m/6m/all period queries and rejects invalid periods", async () => {
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 41, userId: "u41", method: "session" });
    const stats = { contract: "bodycast-body-map-stats-v2", requestedPeriod: "all" };
    analyticsRepository.readBodyMapStatsV2.mockResolvedValue(stats);

    const ok = await GET(new Request(`${base}?period=all`));
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toEqual({ stats });
    expect(analyticsRepository.readBodyMapStatsV2).toHaveBeenCalledWith(41, "all", expect.any(Date));

    const bad = await GET(new Request(`${base}?period=99m`));
    expect(bad.status).toBe(400);
  });

  it("serves deterministic demo v2 stats only in explicit local demo mode", async () => {
    vi.stubEnv("BODYCAST_DEMO_MODE", "1");
    try {
      const ok = await GET(new Request(`${base}?period=all`));
      expect(ok.status).toBe(200);
      const body = await ok.json() as { stats: { contract: string; overview: { sessionCount: number } } };
      expect(body.stats.contract).toBe("bodycast-body-map-stats-v2");
      expect(body.stats.overview.sessionCount).toBeGreaterThan(10);
      expect(analyticsRepository.readBodyMapStatsV2).not.toHaveBeenCalled();

      const bad = await GET(new Request(`${base}?period=bad`));
      expect(bad.status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
