import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/auth/access", async () => (await import("./helpers/mock-verified-profile-auth")).mockProfileAuth);

const database = vi.hoisted(() => ({
  transaction: vi.fn(),
  activeEpisode: vi.fn(),
  refreshJob: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: database.transaction,
    modelEpisode: { findFirst: database.activeEpisode },
    trainingRefreshJob: { findUnique: database.refreshJob },
  },
}));

const services = vi.hoisted(() => ({ initializeNewModelEpisode: vi.fn() }));
vi.mock("@/modules/model-episodes/model-episode.service", () => services);
const queue = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@/modules/training/training-refresh-queue", () => ({
  enqueueManualModelRecalculationInTransaction: queue.enqueue,
}));

import { GET, POST } from "@/app/api/forecast/action/route";

function request(action = "recalculate"): Request {
  return new Request("http://localhost/api/forecast/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
}

describe("forecast action durable recalculation route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    database.transaction.mockImplementation(async (callback: (tx: object) => unknown) => callback({}));
    database.activeEpisode.mockResolvedValue({ startDate: "2041-03-01" });
    queue.enqueue.mockResolvedValue(7);
    services.initializeNewModelEpisode.mockResolvedValue({
      id: 41, profileId: 1, modelVersion: "v1", startDate: "2041-03-01",
    });
  });

  it("queues a full refresh against the authenticated profile and returns immediately", async () => {
    const response = await POST(request());
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ status: "queued", generation: 7 });
    expect(database.activeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 1, active: true },
    }));
    expect(queue.enqueue).toHaveBeenCalledWith(expect.any(Object), {
      profileId: 1,
      dirtyFromDate: "2041-03-01",
    });
  });

  it("queues the first model materialization after initialization", async () => {
    const response = await POST(request("initialize"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: "queued", generation: 7, episodeId: 41 });
    expect(services.initializeNewModelEpisode).toHaveBeenCalledWith({ profileId: 1 });
    expect(queue.enqueue).toHaveBeenCalledWith(expect.any(Object), {
      profileId: 1,
      dirtyFromDate: "2041-03-01",
    });
  });

  it("keeps the existing per-process overlap gate while the request is committing", async () => {
    let enterQueue!: () => void;
    let releaseQueue!: () => void;
    const entered = new Promise<void>((resolve) => { enterQueue = resolve; });
    const waiting = new Promise<void>((resolve) => { releaseQueue = resolve; });
    queue.enqueue.mockImplementationOnce(async () => {
      enterQueue();
      await waiting;
      return 7;
    });
    const first = POST(request());
    await entered;
    const overlap = await POST(request());
    releaseQueue();
    expect(overlap.status).toBe(429);
    expect(await first).toHaveProperty("status", 202);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it("exposes a profile-scoped persisted retry status", async () => {
    database.refreshJob.mockResolvedValue({
      requestedGeneration: 8,
      completedGeneration: 7,
      manualRecalculationGeneration: 8,
      lastProgressStage: "retry-wait",
      lastProgressAt: new Date("2041-03-01T10:00:00Z"),
      lastErrorType: "DatabaseError",
      nextAttemptAt: new Date("2041-03-01T10:01:00Z"),
    });
    const response = await GET(new Request("http://localhost/api/forecast/action"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      state: "retry-wait",
      generation: 8,
      completedGeneration: 7,
      manualRecalculationGeneration: 8,
      errorType: "DatabaseError",
      retryAt: "2041-03-01T10:01:00.000Z",
    });
    expect(database.refreshJob).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 1 },
      select: expect.objectContaining({ manualRecalculationGeneration: true }),
    }));
  });

  it("exposes parked insufficient model data as a distinct actionable state", async () => {
    database.refreshJob.mockResolvedValue({
      requestedGeneration: 8,
      completedGeneration: 7,
      manualRecalculationGeneration: 8,
      lastProgressStage: "awaiting-model-data",
      lastProgressAt: new Date("2041-03-01T10:00:00Z"),
      lastErrorType: "EpisodeInitializationError",
      nextAttemptAt: new Date("2041-03-02T10:00:00Z"),
    });
    const response = await GET(new Request("http://localhost/api/forecast/action"));
    await expect(response.json()).resolves.toMatchObject({
      state: "awaiting-model-data",
      error: "insufficient_model_data",
      message: expect.stringContaining("недостатньо даних"),
      errorType: "EpisodeInitializationError",
      retryAt: null,
    });
  });

  it("returns a zero manual generation when no refresh job exists", async () => {
    database.refreshJob.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/forecast/action"));
    await expect(response.json()).resolves.toEqual({
      state: "idle", generation: 0, completedGeneration: 0, manualRecalculationGeneration: 0,
    });
  });
});
