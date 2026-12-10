import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/prisma";
import { reconcileLegacyStepperPublicationBlocksForRecovery } from "@/modules/training/training-refresh-worker";
import {
  trainingRefreshJobHasStalledProgress,
  trainingRefreshJobIsStuck,
  trainingRefreshJobShouldRevokeLease,
} from "@/modules/training/training-refresh-stall";

describe("Training refresh liveness age", () => {
  it("detects missing progress after the operational threshold even with a live lease", () => {
    const now = Date.parse("2026-10-16T18:00:00.000Z");
    expect(trainingRefreshJobHasStalledProgress({
      lastProgressAt: new Date(now - 10 * 60_000),
      now,
    })).toBe(true);
  });

  it("does not report recent progress as stuck", () => {
    const now = Date.parse("2026-10-16T18:00:00.000Z");
    expect(trainingRefreshJobHasStalledProgress({
      lastProgressAt: new Date(now - 9 * 60_000),
      now,
    })).toBe(false);
  });

  it("treats a job without a progress timestamp as stuck", () => {
    expect(trainingRefreshJobHasStalledProgress({ lastProgressAt: null, now: Date.now() })).toBe(true);
  });

  it("does not report a future daily slot as stuck before any attempt starts", () => {
    const now = Date.parse("2026-10-16T18:00:00.000Z");
    expect(trainingRefreshJobIsStuck({
      dueAt: new Date(now + 60 * 60_000),
      attemptCount: 0,
      lastProgressAt: null,
      now,
    })).toBe(false);
  });

  it("reports only due work that has started and lacks recent progress", () => {
    const now = Date.parse("2026-10-16T18:00:00.000Z");
    expect(trainingRefreshJobIsStuck({
      dueAt: new Date(now - 60_000),
      attemptCount: 1,
      lastProgressAt: new Date(now - 10 * 60_000),
      now,
    })).toBe(true);
    expect(trainingRefreshJobIsStuck({
      dueAt: new Date(now - 60_000),
      attemptCount: 0,
      lastProgressAt: null,
      now,
    })).toBe(false);
  });

  it("revokes only a live lease whose durable progress is stale", () => {
    const now = Date.parse("2026-10-16T18:00:00.000Z");
    expect(trainingRefreshJobShouldRevokeLease({
      leaseUntil: new Date(now + 60_000),
      lastProgressAt: new Date(now - 10 * 60_000),
      now,
    })).toBe(true);
    expect(trainingRefreshJobShouldRevokeLease({
      leaseUntil: new Date(now + 60_000),
      lastProgressAt: new Date(now - 9 * 60_000),
      now,
    })).toBe(false);
    expect(trainingRefreshJobShouldRevokeLease({
      leaseUntil: new Date(now - 1),
      lastProgressAt: new Date(now - 10 * 60_000),
      now,
    })).toBe(false);
  });

  it("does not revoke a missing or expired lease, even when progress is stale", () => {
    const now = Date.parse("2026-10-16T18:00:00.000Z");
    const staleProgress = new Date(now - 10 * 60_000);

    expect(trainingRefreshJobShouldRevokeLease({
      leaseUntil: null,
      lastProgressAt: staleProgress,
      now,
    })).toBe(false);
    expect(trainingRefreshJobShouldRevokeLease({
      leaseUntil: new Date(now),
      lastProgressAt: staleProgress,
      now,
    })).toBe(false);
  });

  it("uses the current time when deciding whether to revoke a stale live lease", () => {
    const now = Date.now();

    expect(trainingRefreshJobShouldRevokeLease({
      leaseUntil: new Date(now + 60_000),
      lastProgressAt: new Date(now - 11 * 60_000),
    })).toBe(true);
  });
});

describe("legacy Stepper publication recovery", () => {
  it("leaves the database untouched when there are no legacy blocks", async () => {
    const findMany = vi.spyOn(prisma.unifiedPublicationBlock, "findMany").mockResolvedValue([]);

    await reconcileLegacyStepperPublicationBlocksForRecovery();

    expect(findMany).toHaveBeenCalledWith({
      where: { source: "stepper" },
      orderBy: [{ profileId: "asc" }, { createdAt: "asc" }, { sourceKey: "asc" }],
      select: { profileId: true, sourceKey: true, fromDate: true },
    });
  });
});
