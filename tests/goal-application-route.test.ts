import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { buildGoalPlanningRequest, defaultGoalForm } from "@/modules/model-goal-planning/goal-planning-ui";

const services = vi.hoisted(() => ({ solve: vi.fn(), serialize: vi.fn() }));
const authAccess = vi.hoisted(() => ({ getSessionPrincipal: vi.fn() }));
vi.mock("@/modules/auth/access", () => authAccess);
vi.mock("@/modules/model-target-solver/model-target-solver.service", () => ({ solveModelEpisodeTarget: services.solve }));
vi.mock("@/modules/model-goal-planning/goal-planning", async (original) => {
  const actual = await original<typeof import("@/modules/model-goal-planning/goal-planning")>();
  return { ...actual, serializeGoalPlanningResult: services.serialize };
});

import { POST } from "@/app/api/goal/route";

const built = buildGoalPlanningRequest(defaultGoalForm("2026-10-19", 82, "2026-10-19"), "2026-10-19", "2026-10-19");
if (!built.request) throw new Error("expected request");
const validBody = built.request;
function request(body: unknown) { return new Request("http://localhost/api/goal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }

describe("goal planning application route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 1, userId: "user-1", method: "session" });
    services.serialize.mockReturnValue({ status: "solved", forecast: { dates: [] } });
  });

  it("validates and delegates without exposing solver configuration controls", async () => {
    expect((await POST(request({ goal: {} }))).status).toBe(400);
    services.solve.mockResolvedValue({ status: "solved" });
    const response = await POST(request(validBody));
    expect(response.status).toBe(200);
    expect(services.solve).toHaveBeenCalledWith(expect.objectContaining({ goal: validBody.goal, seed: 20_260_824,
      profileId: 1,
      control: { type: "daily-calorie-center", constraints: validBody.constraints,
        nutritionAdjustmentPolicy: { type: "proportional-template" } } }), undefined, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(services.solve.mock.calls[0][0]).not.toHaveProperty("solverConfig");
  });

  it("rejects malformed dates and non-finite JSON values deterministically", async () => {
    expect((await POST(request({ ...validBody, goal: { ...validBody.goal, goalDate: "2026-02-30" } }))).status).toBe(400);
    const invalidTarget = JSON.stringify(validBody).replace(String(validBody.goal.targetValueKg), "null");
    const response = await POST(new Request("http://localhost/api/goal", { method: "POST", headers: { "content-type": "application/json" }, body: invalidTarget }));
    expect(response.status).toBe(400);
  });

  it("maps non-future goal dates and missing models to specific API errors", async () => {
    services.solve.mockRejectedValueOnce(new RangeError("goal date must be after latest date"));
    let response = await POST(request(validBody));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_goal_date" });
    services.solve.mockRejectedValueOnce(new NoActiveModelEpisodeError());
    response = await POST(request(validBody));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no_active_episode" });
  });

  it("does not leak unexpected failures", async () => {
    services.solve.mockRejectedValue(new Error("private database detail"));
    const response = await POST(request(validBody));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "goal_planning_failed" });
  });

  function streamRequest(signal?: AbortSignal) {
    return new Request("http://localhost/api/goal", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/x-ndjson, application/json" },
      body: JSON.stringify(validBody),
      ...(signal ? { signal } : {}),
    });
  }

  it("streams the progress and then the result", async () => {
    services.solve.mockImplementation(async (_input, _client, options: { onProgress: (fraction: number) => void }) => {
      options.onProgress(0.4);
      return { status: "solved" };
    });
    const response = await POST(streamRequest());
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { progress: 0 },
      { progress: 0.4 },
      { status: 200, body: { status: "solved", forecast: { dates: [] } } },
    ]);
  });

  it("stops the calculation and frees the profile when the page is closed", async () => {
    services.solve.mockImplementationOnce((_input, _client, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    const first = await POST(streamRequest());
    expect((await POST(streamRequest())).status).toBe(429);
    await first.body!.cancel();
    services.solve.mockResolvedValue({ status: "solved" });
    await vi.waitFor(async () => expect((await POST(request(validBody))).status).toBe(200));
  });

  it("allows goal solving for different Profiles concurrently", async () => {
    let resolveBothEntered!: () => void;
    let resolveFirstEntered!: () => void;
    const bothEntered = new Promise<void>((resolve) => { resolveBothEntered = resolve; });
    const firstEntered = new Promise<void>((resolve) => { resolveFirstEntered = resolve; });
    const resolvers = new Map<number, (value: { status: string }) => void>();
    services.solve.mockImplementation((input: { profileId: number }) => new Promise((resolve) => {
      resolvers.set(input.profileId, resolve);
      if (resolvers.size === 1) resolveFirstEntered();
      if (resolvers.size === 2) resolveBothEntered();
    }));

    authAccess.getSessionPrincipal.mockResolvedValueOnce({ profileId: 101, userId: "user-a", method: "session" });
    const first = POST(request(validBody));
    await firstEntered;
    authAccess.getSessionPrincipal.mockResolvedValueOnce({ profileId: 202, userId: "user-b", method: "session" });
    const second = POST(request(validBody));
    await bothEntered;
    expect([...resolvers.keys()].sort()).toEqual([101, 202]);
    resolvers.get(101)?.({ status: "solved" });
    resolvers.get(202)?.({ status: "solved" });
    const responses = await Promise.all([first, second]);
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
  });
});
