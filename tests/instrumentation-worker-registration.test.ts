import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getEnv: vi.fn(),
  logEvent: vi.fn(),
  startHealthSyncRefreshWorker: vi.fn(),
  startTrainingRefreshWorker: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/logger", () => ({ logEvent: mocks.logEvent }));
vi.mock("@/modules/health/health-sync-refresh-worker", () => ({
  startHealthSyncRefreshWorker: mocks.startHealthSyncRefreshWorker,
}));
vi.mock("@/modules/training/training-refresh-worker", () => ({
  startTrainingRefreshWorker: mocks.startTrainingRefreshWorker,
}));

import { register } from "@/instrumentation";

describe("application worker registration", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("BODYCAST_DISABLE_BACKGROUND_WORKERS", undefined);
    mocks.getEnv.mockReset();
    mocks.logEvent.mockReset();
    mocks.startHealthSyncRefreshWorker.mockReset();
    mocks.startTrainingRefreshWorker.mockReset();
    mocks.getEnv.mockReturnValue({ NODE_ENV: "production" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts both workers once for a default production runtime", async () => {
    await register();

    expect(mocks.startHealthSyncRefreshWorker).toHaveBeenCalledTimes(1);
    expect(mocks.startTrainingRefreshWorker).toHaveBeenCalledTimes(1);
  });

  it("starts neither worker when background workers are disabled", async () => {
    vi.stubEnv("BODYCAST_DISABLE_BACKGROUND_WORKERS", "1");

    await register();

    expect(mocks.startHealthSyncRefreshWorker).not.toHaveBeenCalled();
    expect(mocks.startTrainingRefreshWorker).not.toHaveBeenCalled();
  });

  it("does not start workers outside production", async () => {
    mocks.getEnv.mockReturnValue({ NODE_ENV: "development" });

    await register();

    expect(mocks.startHealthSyncRefreshWorker).not.toHaveBeenCalled();
    expect(mocks.startTrainingRefreshWorker).not.toHaveBeenCalled();
  });

  it("returns before loading runtime configuration outside the Node runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");

    await register();

    expect(mocks.getEnv).not.toHaveBeenCalled();
    expect(mocks.logEvent).not.toHaveBeenCalled();
    expect(mocks.startHealthSyncRefreshWorker).not.toHaveBeenCalled();
    expect(mocks.startTrainingRefreshWorker).not.toHaveBeenCalled();
  });
});
