import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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

function composeServiceBlock(compose: string, serviceName: string): string {
  const lines = compose.replace(/\r\n/g, "\n").split("\n");
  const start = lines.indexOf(`  ${serviceName}:`);
  if (start < 0) throw new Error(`Compose service ${serviceName} is missing.`);
  const nextService = lines.findIndex((line, index) => index > start && /^  [\w-]+:\s*$/.test(line));
  return lines.slice(start, nextService < 0 ? lines.length : nextService).join("\n");
}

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

  it("keeps web and profiled worker services on the private backend", () => {
    const candidateText = readFileSync(resolve("docker-compose.candidate.prod.yml"), "utf8");
    const productionText = readFileSync(resolve("docker-compose.prod.yml"), "utf8");
    const candidate = composeServiceBlock(candidateText, "app-candidate");
    const app = composeServiceBlock(productionText, "app");
    const worker = composeServiceBlock(productionText, "app-worker");

    expect(candidate).toContain('BODYCAST_DISABLE_BACKGROUND_WORKERS: "1"');
    expect(app).toContain("BODYCAST_DISABLE_BACKGROUND_WORKERS:");
    expect(worker).toContain("container_name: bodycast-app-worker-prod");
    expect(worker).toContain('profiles: ["worker"]');
    expect(worker).toContain('BODYCAST_DISABLE_BACKGROUND_WORKERS: "0"');
    expect(worker).toContain("condition: service_healthy");
    expect(worker).toContain("- backend");
    expect(worker).not.toContain("shared-proxy");
    expect(worker).not.toMatch(/^\s+ports:/m);
    expect(worker).not.toMatch(/^\s+expose:/m);
  });
});
