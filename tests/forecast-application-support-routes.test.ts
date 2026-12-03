import { beforeEach, describe, expect, it, vi } from "vitest";

const modelServices = vi.hoisted(() => ({
  getModelStatus: vi.fn(),
  getModelHistory: vi.fn(),
  recalculateModelEpisode: vi.fn(),
  initializeNewModelEpisode: vi.fn(),
}));
const authAccess = vi.hoisted(() => ({
  getSessionPrincipal: vi.fn().mockResolvedValue({ profileId: 1, userId: "user-1", method: "session" }),
}));
const recoveryServices = vi.hoisted(() => ({ recoverModelEpisode: vi.fn() }));
const forecastContext = vi.hoisted(() => ({ get: vi.fn() }));
const v7Persistence = vi.hoisted(() => ({
  readDay: vi.fn(),
}));
const unifiedState = vi.hoisted(() => ({ rebuild: vi.fn() }));
const actionDatabase = vi.hoisted(() => ({ transaction: vi.fn(), activeEpisode: vi.fn(), refreshJob: vi.fn() }));
const trainingRefresh = vi.hoisted(() => ({
  enqueueManualModelRecalculationInTransaction: vi.fn(),
  isTrainingRefreshPending: vi.fn(),
  readTrainingRefreshVisibilityFence: vi.fn(),
  trainingRefreshFenceChanged: vi.fn(),
  trainingRefreshWorkerOwnsGeneration: vi.fn(),
}));
vi.mock("@/modules/model-episodes/model-episode.service", () => modelServices);
vi.mock("@/modules/auth/access", () => authAccess);
vi.mock("@/modules/model-recovery/model-recovery.service", () => recoveryServices);
vi.mock("@/modules/model-forecast/model-forecast.service", () => ({ getForecastContext: forecastContext.get }));
vi.mock("@/modules/model-episodes/unified-experimental-physiology-state.service", () => ({
  rebuildUnifiedExperimentalPhysiologyStateV1: unifiedState.rebuild,
}));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/model-episodes/physiology-v7-persistence.repository")>();
  return {
    ...actual,
    ActiveEnergyConvergenceBusyError: actual.ActiveEnergyConvergenceBusyError,
    PhysiologyV7PersistenceRepository: class {
      readDay = v7Persistence.readDay;
    },
  };
});
vi.mock("@/modules/training/training-refresh-queue", () => trainingRefresh);
vi.mock("@/lib/db/prisma", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/prisma")>();
  Object.assign(actual.prisma, { $transaction: actionDatabase.transaction });
  Object.assign(actual.prisma.modelEpisode, { findFirst: actionDatabase.activeEpisode });
  Object.assign(actual.prisma.trainingRefreshJob, { findUnique: actionDatabase.refreshJob });
  return actual;
});

import { GET } from "@/app/api/forecast/context/route";
import { POST } from "@/app/api/forecast/action/route";
import {
  EpisodeInitializationError,
  NoActiveModelEpisodeError,
} from "@/modules/model-episodes/model-episode.errors";
import { ModelRecoveryEvidenceError } from "@/modules/model-recovery/model-recovery.errors";
import { ForecastContextTrainingRefreshPendingError } from "@/modules/model-forecast/model-forecast.errors";

function actionRequest(action: string) {
  return new Request("http://localhost/api/forecast/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
}

describe("forecast context route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 1, userId: "user-1", method: "session" });
    trainingRefresh.readTrainingRefreshVisibilityFence.mockResolvedValue(null);
    trainingRefresh.isTrainingRefreshPending.mockReturnValue(false);
    trainingRefresh.trainingRefreshWorkerOwnsGeneration.mockResolvedValue(false);
    trainingRefresh.trainingRefreshFenceChanged.mockResolvedValue(false);
    trainingRefresh.enqueueManualModelRecalculationInTransaction.mockResolvedValue(1);
    actionDatabase.transaction.mockImplementation(async (callback: (tx: object) => unknown) => callback({}));
    actionDatabase.activeEpisode.mockResolvedValue({ startDate: "2026-09-15" });
    modelServices.getModelStatus.mockResolvedValue({ productionCurrent: false, latestModeledDate: null });
    forecastContext.get.mockResolvedValue({ status: { latestModeledDate: null } });
    v7Persistence.readDay.mockResolvedValue({
      status: "missing",
      date: "2026-08-24",
      resultFingerprint: null,
      result: null,
    });
  });

  it("authenticates, resolves locale, and delegates context assembly", async () => {
    const payload = { status: { latestModeledDate: "2026-08-24" }, history: [] };
    forecastContext.get.mockResolvedValue(payload);
    const response = await GET(new Request("http://localhost/api/forecast/context?locale=uk"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(payload);
    expect(forecastContext.get).toHaveBeenCalledWith({ profileId: 1, locale: "uk" });
  });

  it("does not delegate context assembly without an authenticated principal", async () => {
    authAccess.getSessionPrincipal.mockResolvedValueOnce(null);
    const response = await GET(new Request("http://localhost/api/forecast/context"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(forecastContext.get).not.toHaveBeenCalled();
  });

  it("maps the context currentness fence error to the pending response", async () => {
    forecastContext.get.mockRejectedValue(new ForecastContextTrainingRefreshPendingError());
    const response = await GET(new Request("http://localhost/api/forecast/context"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "training_refresh_pending" });
  });

  it("maps a missing active model and unexpected failures", async () => {
    forecastContext.get.mockRejectedValueOnce(new NoActiveModelEpisodeError());
    expect((await GET(new Request("http://localhost/api/forecast/context"))).status).toBe(404);
    forecastContext.get.mockRejectedValueOnce(new Error("private"));
    const response = await GET(new Request("http://localhost/api/forecast/context"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "context_failed" });
  });
});

describe("forecast recovery and recalculation route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authAccess.getSessionPrincipal.mockResolvedValue({ profileId: 1, userId: "user-1", method: "session" });
    modelServices.getModelStatus.mockResolvedValue({ productionCurrent: false, latestModeledDate: null });
    actionDatabase.transaction.mockImplementation(async (callback: (tx: object) => unknown) => callback({}));
    actionDatabase.activeEpisode.mockResolvedValue({ startDate: "2026-09-15" });
    trainingRefresh.enqueueManualModelRecalculationInTransaction.mockResolvedValue(1);
  });

  it("rejects unknown actions, keeps recovery synchronous, and queues model recalculation", async () => {
    expect((await POST(actionRequest("unknown"))).status).toBe(400);
    recoveryServices.recoverModelEpisode.mockResolvedValue({ quality: "healthy" });
    expect((await POST(actionRequest("recover"))).status).toBe(200);
    expect(recoveryServices.recoverModelEpisode).toHaveBeenCalledWith({ profileId: 1, seed: 20_260_824 });
    const queued = await POST(actionRequest("recalculate"));
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ status: "queued", generation: 1 });
    expect(trainingRefresh.enqueueManualModelRecalculationInTransaction).toHaveBeenCalledWith(expect.any(Object), {
      profileId: 1,
      dirtyFromDate: "2026-09-15",
    });
    expect(recoveryServices.recoverModelEpisode).toHaveBeenCalledTimes(1);
    modelServices.initializeNewModelEpisode.mockResolvedValue({
      id: 12,
      modelVersion: "bodycast-physiology-v5",
      startDate: "2026-09-15",
    });
    const initialized = await POST(actionRequest("initialize"));
    expect(initialized.status).toBe(200);
    expect(await initialized.json()).toEqual({
      status: "queued",
      generation: 1,
      episodeId: 12,
      modelVersion: "bodycast-physiology-v5",
      startDate: "2026-09-15",
    });
    expect(modelServices.initializeNewModelEpisode).toHaveBeenCalledWith({ profileId: 1 });
    expect(trainingRefresh.enqueueManualModelRecalculationInTransaction).toHaveBeenLastCalledWith(expect.any(Object), {
      profileId: 1,
      dirtyFromDate: "2026-09-15",
    });
  });

  it("queues the latest generation after a refresh request", async () => {
    trainingRefresh.enqueueManualModelRecalculationInTransaction.mockResolvedValue(2);
    const response = await POST(actionRequest("recalculate"));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "queued", generation: 2 });
  });

  it("keeps evidence errors actionable and unexpected errors private", async () => {
    recoveryServices.recoverModelEpisode.mockRejectedValueOnce(new ModelRecoveryEvidenceError("Need more observations"));
    const evidence = await POST(actionRequest("recover"));
    expect(evidence.status).toBe(422);
    expect(await evidence.json()).toMatchObject({ error: "insufficient_recovery_evidence", message: "Need more observations" });
    trainingRefresh.enqueueManualModelRecalculationInTransaction.mockRejectedValueOnce(new Error("database secret"));
    const unexpected = await POST(actionRequest("recalculate"));
    expect(unexpected.status).toBe(500);
    expect(await unexpected.json()).toEqual({ error: "recalculation_failed" });
    modelServices.initializeNewModelEpisode.mockRejectedValueOnce(
      new EpisodeInitializationError("insufficient-baseline-data"),
    );
    const initialization = await POST(actionRequest("initialize"));
    expect(initialization.status).toBe(422);
    expect(await initialization.json()).toEqual({
      error: "initialization_failed",
      reason: "insufficient-baseline-data",
      message: "insufficient-baseline-data",
    });
  });
});
