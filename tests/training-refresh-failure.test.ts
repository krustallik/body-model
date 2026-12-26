import { describe, expect, it, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  executeRaw: vi.fn(async () => 1),
  transaction: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: db.transaction,
  },
}));

vi.mock("@/modules/training/training-refresh-queue", () => ({
  nextDailyModelRefreshSlotInTransaction: vi.fn(async () => new Date("2026-12-11T06:00:00Z")),
  enqueueManualModelRecalculationInTransaction: vi.fn(async () => undefined),
}));

vi.mock("@/modules/model-episodes/model-episode.service", () => ({
  ensureActiveModelEpisode: vi.fn(),
}));

import { EpisodeInitializationError, NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { ensureActiveModelEpisode } from "@/modules/model-episodes/model-episode.service";
import { enqueueManualModelRecalculationInTransaction } from "@/modules/training/training-refresh-queue";
import { onErrorEvent } from "@/lib/logger";
import { ensureModelEpisodeForRefresh, logTrainingRefreshFailure, parkUntilNextSlot, safeErrorType } from "@/modules/training/training-refresh-failure";

const lease = { profileId: 2, leaseToken: "lease-1", attemptCount: 1 };

describe("training refresh failure handling", () => {
  beforeEach(() => {
    db.executeRaw.mockClear();
    db.transaction.mockReset();
    db.transaction.mockImplementation(async (callback: (tx: { $executeRaw: typeof db.executeRaw }) => unknown) => {
      return callback({ $executeRaw: db.executeRaw });
    });
  });

  it("parks a job that is waiting for model data with a quoted stage value", async () => {
    const parked = await parkUntilNextSlot(lease, new NoActiveModelEpisodeError());

    expect(parked).toBe(true);
    expect(db.executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = db.executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join("?");
    expect(values).toContain("awaiting-model-data");
    expect(sql).toContain(`"leaseToken" = ?`);
  });

  it("parks on insufficient baseline data too", async () => {
    const error = new EpisodeInitializationError("insufficient-baseline-data");
    expect(await parkUntilNextSlot(lease, error)).toBe(true);
  });

  it("parks when an attempt finds no modeled output", async () => {
    expect(await parkUntilNextSlot(lease, new EpisodeInitializationError("model-data-unavailable"))).toBe(true);
  });

  it("stops retrying the same failure after the last attempt of a slot", async () => {
    const error = new Error("incomplete coverage");
    expect(await parkUntilNextSlot({ ...lease, attemptCount: 4 }, error)).toBe(false);
    expect(await parkUntilNextSlot({ ...lease, attemptCount: 5 }, error)).toBe(true);
    const [, ...values] = db.executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(values).toContain("retry-wait");
    expect(values).toContainEqual(new Date("2026-12-11T06:00:00Z"));
  });

  it("leaves other failures to the retry path", async () => {
    expect(await parkUntilNextSlot(lease, new Error("database timeout"))).toBe(false);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("sends a letter about a real failure, not about a person whose data cannot start a model yet", () => {
    const letters: string[] = [];
    onErrorEvent((event) => letters.push(event));
    const run = { requestedGeneration: 2, attemptCount: 1 };

    logTrainingRefreshFailure(run, "claimed", new EpisodeInitializationError("insufficient-baseline-data"));
    logTrainingRefreshFailure(run, "claimed", new NoActiveModelEpisodeError());
    expect(letters).toEqual([]);

    logTrainingRefreshFailure(run, "claimed", new EpisodeInitializationError("invalid-initial-state"));
    logTrainingRefreshFailure(run, "claimed", new Error("database timeout"));
    expect(letters).toEqual(["training_refresh_worker_failed", "training_refresh_worker_failed"]);
  });

  it("reports only plain error names and generic text otherwise", () => {
    expect(safeErrorType(new NoActiveModelEpisodeError())).toBe("NoActiveModelEpisodeError");
    expect(safeErrorType("oops")).toBe("UnknownError");
  });

  it("does nothing more when the profile already has an active model", async () => {
    vi.mocked(ensureActiveModelEpisode).mockResolvedValueOnce({ created: false, episode: { startDate: "2026-01-01" } } as never);
    await ensureModelEpisodeForRefresh(2);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("queues a model recalculation from the new episode start when it creates the model", async () => {
    vi.mocked(ensureActiveModelEpisode).mockResolvedValueOnce({ created: true, episode: { startDate: "2026-11-01" } } as never);
    await ensureModelEpisodeForRefresh(2);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(enqueueManualModelRecalculationInTransaction).toHaveBeenCalledWith(expect.anything(), {
      profileId: 2,
      dirtyFromDate: "2026-11-01",
    });
  });
});
