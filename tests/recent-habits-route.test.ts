import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";

const auth = vi.hoisted(() => ({ getSessionPrincipal: vi.fn() }));
const service = vi.hoisted(() => ({ getRecentHabits: vi.fn() }));
vi.mock("@/modules/auth/access", () => auth);
vi.mock("@/modules/model-forecast/recent-habits.service", () => service);

import { GET } from "@/app/api/forecast/recent-habits/route";

describe("GET /api/forecast/recent-habits", () => {
  beforeEach(() => {
    auth.getSessionPrincipal.mockReset().mockResolvedValue({ profileId: 7, userId: "u", method: "session" });
    service.getRecentHabits.mockReset();
  });

  it("requires a session", async () => {
    auth.getSessionPrincipal.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/forecast/recent-habits"));
    expect(response.status).toBe(401);
    expect(service.getRecentHabits).not.toHaveBeenCalled();
  });

  it("reads the habits of the signed-in profile only", async () => {
    service.getRecentHabits.mockResolvedValue({ status: "insufficient", eligibleDays: 3, windowDays: 14 });
    const response = await GET(new Request("http://localhost/api/forecast/recent-habits?profileId=99"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "insufficient", eligibleDays: 3, windowDays: 14 });
    expect(service.getRecentHabits).toHaveBeenCalledWith({ profileId: 7 });
  });

  it("maps a missing model and failures to stable errors", async () => {
    service.getRecentHabits.mockRejectedValueOnce(new NoActiveModelEpisodeError());
    expect((await GET(new Request("http://localhost/api/forecast/recent-habits"))).status).toBe(404);
    service.getRecentHabits.mockRejectedValueOnce(new Error("boom"));
    const failure = await GET(new Request("http://localhost/api/forecast/recent-habits"));
    expect(failure.status).toBe(500);
    expect(await failure.json()).toEqual({ error: "recent_habits_failed" });
  });
});
