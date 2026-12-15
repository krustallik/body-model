import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import {
  enqueueManualModelRecalculationInTransaction,
  enqueueTrainingSourceChangeInTransaction,
  isTrainingRefreshPending,
  readActiveEnergyConvergenceVisibilityFence,
  readTrainingRefreshVisibilityFence,
  readTrainingSourceChanges,
  trainingRefreshFenceChanged,
  trainingRefreshWorkerOwnsGeneration,
} from "@/modules/training/training-refresh-queue";
import { runWithTrainingRefreshWorkerLease } from "@/modules/training/training-refresh-worker-context";

type ExecuteRawArguments = [Prisma.Sql] | [TemplateStringsArray, ...unknown[]];

function isPrismaSql(value: unknown): value is Prisma.Sql {
  return typeof value === "object" && value !== null && "sql" in value && "values" in value;
}

function sqlFromMockCall(call: readonly unknown[]): Prisma.Sql {
  const [query, ...values] = call;
  if (isPrismaSql(query)) return query;
  if (Array.isArray(query)) return Prisma.sql(query as unknown as TemplateStringsArray, ...values);
  throw new Error("Expected a Prisma SQL query mock call");
}

function boundSqlValues(query: Prisma.Sql): unknown[] {
  return query.values.flatMap((value) => isPrismaSql(value) ? boundSqlValues(value) : [value]);
}

function transactionMock(queryResults: unknown[] = []) {
  const queryRaw = vi.fn(async (_query: Prisma.Sql) => {
    void _query;
    return queryResults.shift() ?? [];
  });
  const executeRaw = vi.fn(async (..._args: ExecuteRawArguments) => {
    void _args;
    return 1;
  });
  const createSourceChange = vi.fn(async (_args: Prisma.TrainingSourceChangeCreateArgs) => {
    void _args;
    return {};
  });
  return {
    client: {
      $queryRaw: queryRaw,
      $executeRaw: executeRaw,
      trainingSourceChange: { create: createSourceChange },
      modelEpisode: { findFirst: vi.fn(async () => null) },
      profile: { findUnique: vi.fn(async () => ({ healthSyncPreferences: null })) },
    } as never,
    queryRaw,
    executeRaw,
    createSourceChange,
  };
}

describe("training source change queue evidence", () => {
  it("normalizes evidence and uses the Training debounce for ordinary edits", async () => {
    const tx = transactionMock([[{ requestedGeneration: 9 }]]);

    await expect(enqueueTrainingSourceChangeInTransaction(tx.client, {
      profileId: 17,
      operationKind: "set-updated",
      affectedSessionIds: [8, 3, 8],
      affectedExerciseIds: [7, 7, 2],
      affectedSetIds: [11, 10, 11],
      affectedWorkoutIds: [5, 5],
      publicationBlockSourceKeys: ["z", "a", "z"],
      oldModelDates: ["bad-date", "2026-02-02", "2026-01-01", "2026-01-01"],
      newModelDates: ["2026-03-03", "also-bad"],
      oldSourceIdentity: { id: "old" },
      newSourceIdentity: { id: "new" },
      oldEventInstants: [{ at: "2026-01-01T10:00:00Z" }],
      newEventInstants: [{ at: "2026-01-01T11:00:00Z" }],
    })).resolves.toBe(9);

    expect(tx.createSourceChange.mock.calls[0]?.[0].data).toMatchObject({
      profileId: 17,
      generation: 9,
      operationKind: "set-updated",
      evidenceComplete: true,
      affectedSessionIds: [3, 8],
      affectedExerciseIds: [2, 7],
      affectedSetIds: [10, 11],
      affectedWorkoutIds: [5],
      publicationBlockSourceKeys: ["a", "z"],
      oldModelDates: ["2026-01-01", "2026-02-02", "bad-date"],
      newModelDates: ["2026-03-03", "also-bad"],
      oldSourceIdentity: { id: "old" },
      newSourceIdentity: { id: "new" },
    });
    const queueSql = tx.queryRaw.mock.calls[0]?.[0];
    // Source writes wait for the profile's daily slot; there is no debounce timer.
    expect(queueSql.sql).not.toContain("INTERVAL '120 seconds'");
    expect(queueSql.sql).toContain('"dirtyFromDate" = CASE');
    expect(queueSql.sql).toContain('ELSE LEAST(existing."dirtyFromDate", EXCLUDED."dirtyFromDate")');
    expect(queueSql.sql).toContain('"dirtyToDate" = CASE');
    expect(queueSql.sql).toContain('ELSE GREATEST(existing."dirtyToDate", EXCLUDED."dirtyToDate")');
    expect(queueSql.sql).toContain('"dirtyFromDate", "dirtyToDate", "affectedSessionIds"');
    const queueBoundValues = boundSqlValues(queueSql);
    expect(queueBoundValues[0]).toBe(17);
    expect(queueBoundValues).toEqual(expect.arrayContaining(["2026-01-01", "2026-03-03"]));
    expect(queueBoundValues).not.toContain("bad-date");
    expect(queueBoundValues).not.toContain("also-bad");
  });

  it.each(["health-fast", "stepper-fast"] as const)(
    "ignores the legacy deadline mode %s and waits for the daily slot on conflict",
    async (deadlineMode) => {
      const tx = transactionMock([[{ requestedGeneration: 2 }]]);
      await enqueueTrainingSourceChangeInTransaction(tx.client, {
        profileId: 18,
        operationKind: "linked-health-change",
        affectedSessionIds: [],
        oldModelDates: [],
        evidenceComplete: false,
        deadlineMode,
      });
      const queueSql = tx.queryRaw.mock.calls[0]?.[0];
      expect(queueSql.sql).toContain('WHEN existing."requestedGeneration" > existing."completedGeneration" AND existing."dueAt" IS NOT NULL');
      expect(queueSql.sql).toContain('LEAST(existing."dueAt"');
      expect(queueSql.sql).toContain('ON CONFLICT ("profileId") DO UPDATE SET');
      expect(queueSql.sql).toContain('"dueAt" = CASE');
      expect(queueSql.sql).not.toContain("INTERVAL '120 seconds'");
      expect(boundSqlValues(queueSql)[0]).toBe(18);
      expect(tx.createSourceChange.mock.calls[0]?.[0].data).toMatchObject({
        evidenceComplete: false,
        affectedSessionIds: [],
        affectedExerciseIds: [],
        oldModelDates: [],
        newModelDates: [],
      });
    },
  );

  it("reports a missing generation returned by the source queue upsert", async () => {
    const tx = transactionMock([[]]);
    await expect(enqueueTrainingSourceChangeInTransaction(tx.client, {
      profileId: 19, operationKind: "edit", affectedSessionIds: [], oldModelDates: [],
    })).rejects.toThrow("Training refresh queue upsert returned no generation");
    expect(tx.createSourceChange).not.toHaveBeenCalled();
  });
});

describe("manual model recalculation queue", () => {
  it("reuses an authorized pending generation, wakes it now and resets retry state", async () => {
    const tx = transactionMock([[
      { requestedGeneration: 6, completedGeneration: 4, manualRecalculationGeneration: 6 },
    ]]);
    await expect(enqueueManualModelRecalculationInTransaction(tx.client, {
      profileId: 31, dirtyFromDate: "2026-01-02",
    })).resolves.toBe(6);
    expect(tx.queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.executeRaw).toHaveBeenCalledTimes(2);
    const retryResetSql = sqlFromMockCall(tx.executeRaw.mock.calls[1] ?? []);
    expect(retryResetSql.sql).toContain('"lastProgressStage" = CASE WHEN "lastProgressStage" = \'retry-wait\' THEN \'queued\'');
    expect(retryResetSql.sql).toContain('"attemptCount" = CASE WHEN "lastProgressStage" = \'retry-wait\' THEN 0');
    expect(retryResetSql.sql).toContain('"lastErrorType" = CASE WHEN "lastProgressStage" = \'retry-wait\' THEN NULL');
    expect(retryResetSql.sql).toContain('"dueAt" = CASE WHEN "lastProgressStage" IN (\'retry-wait\', \'awaiting-model-data\', \'queued\') THEN clock_timestamp() ELSE "dueAt" END');
    expect(retryResetSql.sql).toContain('"nextAttemptAt" = CASE WHEN "lastProgressStage" IN (\'retry-wait\', \'awaiting-model-data\', \'queued\') THEN clock_timestamp() ELSE "nextAttemptAt" END');
    expect(retryResetSql.sql).toContain('WHERE "profileId" = ?');
    expect(boundSqlValues(retryResetSql)).toEqual([31]);
    expect(tx.createSourceChange).not.toHaveBeenCalled();
  });

  it("creates a generation when no authorized marker is pending", async () => {
    const tx = transactionMock([[], [{ requestedGeneration: 1 }]]);
    await expect(enqueueManualModelRecalculationInTransaction(tx.client, {
      profileId: 32, dirtyFromDate: "2026-01-02",
    })).resolves.toBe(1);
    expect(tx.queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.executeRaw).toHaveBeenCalledTimes(1);
    const manualInsertSql = tx.queryRaw.mock.calls[1]?.[0];
    expect(manualInsertSql.sql).toContain('"manualRecalculationGeneration"');
    expect(manualInsertSql.sql).toContain('VALUES (\n      ?, 1, 0, 1, clock_timestamp(), ?,');
    expect(manualInsertSql.sql).toContain('"manualRecalculationGeneration" = existing."requestedGeneration" + 1');
    expect(manualInsertSql.sql).toContain('ON CONFLICT ("profileId") DO UPDATE SET');
    expect(manualInsertSql.sql).toContain('"dueAt" = clock_timestamp()');
    // A live worker lease keeps its progress stamps; only an idle job resets them.
    expect(manualInsertSql.sql).toContain('"nextAttemptAt" = CASE WHEN existing."leaseUntil" IS NOT NULL');
    expect(manualInsertSql.sql).toContain('"leaseToken" = CASE WHEN existing."leaseUntil" IS NOT NULL');
    expect(boundSqlValues(manualInsertSql)).toEqual([32, "2026-01-02"]);
  });

  it("rejects a missing generation returned by the manual queue upsert", async () => {
    const tx = transactionMock([[], []]);
    await expect(enqueueManualModelRecalculationInTransaction(tx.client, {
      profileId: 33, dirtyFromDate: "2026-01-02",
    })).rejects.toThrow("Manual model recalculation queue upsert returned no generation");
  });
});

describe("training refresh visibility fences", () => {
  it("returns no convergence fence when the block delegate is unavailable", async () => {
    await expect(readActiveEnergyConvergenceVisibilityFence({} as never, 7)).resolves.toBeNull();
  });

  it("reads the convergence block when lifecycle timing is unavailable", async () => {
    const client = {
      unifiedPublicationBlock: {
        findUnique: vi.fn().mockResolvedValue({ revision: 5, fromDate: "2026-02-01" }),
      },
    };
    await expect(readActiveEnergyConvergenceVisibilityFence(client as never, 7)).resolves.toEqual({
      active: true,
      revision: 5,
      fromDate: "2026-02-01",
      lifecycleUpdatedAt: null,
    });
  });

  it("handles missing delegates, absent jobs, pending state, and generation changes", async () => {
    await expect(readTrainingRefreshVisibilityFence({} as never, 1)).resolves.toBeNull();
    const findUnique = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestedGeneration: 3,
      completedGeneration: 2,
      dirtyFromDate: "2026-01-01",
      dirtyToDate: "2026-01-03",
    }).mockResolvedValueOnce({
      requestedGeneration: 4,
      completedGeneration: 2,
      dirtyFromDate: "2026-01-01",
      dirtyToDate: "2026-01-03",
    });
    const client = { trainingRefreshJob: { findUnique } };
    await expect(readTrainingRefreshVisibilityFence(client as never, 1)).resolves.toBeNull();
    const before = await readTrainingRefreshVisibilityFence(client as never, 1);
    expect(isTrainingRefreshPending(before)).toBe(true);
    // A newly queued request does not rewrite saved rows, so it must not fail a read.
    await expect(trainingRefreshFenceChanged(client as never, 1, before)).resolves.toBe(false);
    const completed = vi.fn().mockResolvedValueOnce({
      requestedGeneration: 3, completedGeneration: 2, dirtyFromDate: null, dirtyToDate: null,
    }).mockResolvedValueOnce({
      requestedGeneration: 3, completedGeneration: 3, dirtyFromDate: null, dirtyToDate: null,
    });
    const completedClient = { trainingRefreshJob: { findUnique: completed } };
    const beforeCompleted = await readTrainingRefreshVisibilityFence(completedClient as never, 1);
    await expect(trainingRefreshFenceChanged(completedClient as never, 1, beforeCompleted)).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { profileId: 1 } }));
  });

  it("recognizes unchanged complete jobs and treats absent before-fences as changed", async () => {
    const complete = { requestedGeneration: 3, completedGeneration: 3, dirtyFromDate: null, dirtyToDate: null };
    const client = { trainingRefreshJob: { findUnique: vi.fn().mockResolvedValue(complete) } };
    await expect(trainingRefreshFenceChanged(client as never, 1, complete)).resolves.toBe(false);
    expect(isTrainingRefreshPending(complete)).toBe(false);
    expect(isTrainingRefreshPending(null)).toBe(false);
    await expect(trainingRefreshFenceChanged(client as never, 1, null)).resolves.toBe(true);
  });

  it("reads only unacknowledged source evidence through the requested generation", async () => {
    const findMany = vi.fn().mockResolvedValue([{ sourceChangeId: "s1" }]);
    await expect(readTrainingSourceChanges({ trainingSourceChange: { findMany } } as never, 12, 7))
      .resolves.toEqual([{ sourceChangeId: "s1" }]);
    expect(findMany).toHaveBeenCalledWith({
      where: { profileId: 12, generation: { lte: 7 }, acknowledgedAt: null },
      orderBy: [{ generation: "asc" }, { createdAt: "asc" }, { sourceChangeId: "asc" }],
    });
  });
});

describe("training worker generation lease", () => {
  const lease = { profileId: 4, requestedGeneration: 8, leaseToken: "lease-8" };

  it("does not query the database when no live request matches the lease", async () => {
    const queryRaw = vi.fn();
    const client = { $queryRaw: queryRaw };
    await expect(trainingRefreshWorkerOwnsGeneration(client as never, 4, 8)).resolves.toBe(false);
    await runWithTrainingRefreshWorkerLease(lease, async () => {
      await expect(trainingRefreshWorkerOwnsGeneration(client as never, 5, 8)).resolves.toBe(false);
      await expect(trainingRefreshWorkerOwnsGeneration(client as never, 4, 7)).resolves.toBe(false);
      await expect(trainingRefreshWorkerOwnsGeneration(client as never, 4, null)).resolves.toBe(false);
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it.each([[{ owned: true }], [{ owned: false }], [undefined]])(
    "checks durable lease ownership and accepts only a true row (%j)",
    async (row) => {
      const queryRaw = vi.fn(async (_query: Prisma.Sql) => {
        void _query;
        return row === undefined ? [] : [row];
      });
      await runWithTrainingRefreshWorkerLease(lease, async () => {
        await expect(trainingRefreshWorkerOwnsGeneration({ $queryRaw: queryRaw } as never, 4, 8))
          .resolves.toBe(row?.owned === true);
      });
      expect(queryRaw).toHaveBeenCalledTimes(1);
      const leaseSql = queryRaw.mock.calls[0]?.[0];
      expect(leaseSql.sql).toContain('"profileId" = ?');
      expect(leaseSql.sql).toContain('"requestedGeneration" = ?');
      expect(leaseSql.sql).toContain('"leaseToken" = ?');
      expect(leaseSql.sql).toContain('"leaseUntil" > clock_timestamp()');
      expect(boundSqlValues(leaseSql)).toEqual([4, 8, "lease-8"]);
    },
  );
});
