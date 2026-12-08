import { beforeEach, describe, expect, it, vi } from "vitest";

const trainingServiceMocks = vi.hoisted(() => ({
  prisma: { $transaction: vi.fn() },
  enqueueTrainingSourceChangeInTransaction: vi.fn(),
  listExperimentalStrengthEnergySessionsForWeightDate: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: trainingServiceMocks.prisma }));
vi.mock("@/modules/training/training-refresh-queue", () => ({
  enqueueTrainingSourceChangeInTransaction: trainingServiceMocks.enqueueTrainingSourceChangeInTransaction,
}));
vi.mock("@/modules/training/experimental-strength-energy-shadow.service", () => ({
  listExperimentalStrengthEnergySessionsForWeightDate: trainingServiceMocks.listExperimentalStrengthEnergySessionsForWeightDate,
  recordExperimentalStrengthEnergyShadow: vi.fn(),
  recordExperimentalStrengthEnergyShadowBySessionId: vi.fn(),
}));

import { enqueueHealthStrengthRefreshForTraining, TrainingService } from "@/modules/training/training.service";
import { RESISTANCE } from "@/modules/training/training.constants";

describe("manual retrospective first-set idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    trainingServiceMocks.enqueueTrainingSourceChangeInTransaction.mockResolvedValue(undefined);
    trainingServiceMocks.listExperimentalStrengthEnergySessionsForWeightDate.mockResolvedValue([]);
  });

  it("replays the committed entry after its source program version changes", async () => {
    let version = 11;
    const stored = {
      session: { id: 44, exercises: [{ sourceExerciseCatalogId: 3 }] },
      set: { id: 8, sessionExerciseId: 1, setNumber: 1, reps: 8, completedAt: null },
    };
    let firstDigest: string | null = null;
    const repository = {
      resolveManualRetrospectiveFirstSetOperation: vi.fn(async ({ payloadDigest }: { payloadDigest: string }) => {
        if (firstDigest === null) {
          firstDigest = payloadDigest;
          return null;
        }
        expect(payloadDigest).toBe(firstDigest);
        return stored;
      }),
      loadProgramForStart: vi.fn(async () => ({
        id: 7,
        archivedAt: null,
        currentVersionId: version,
        currentVersion: {
          id: version,
          exercises: [{
            exerciseCatalogId: 3,
            sortOrder: 0,
            plannedSets: 3,
            plannedRepsMin: null,
            plannedRepsMax: null,
            plannedRir: null,
            resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
            loadAccountingConfigSnapshot: null,
            exerciseCatalog: { id: 3, name: "Bench press", stableKey: "bench_press" },
          }],
        },
      })),
      createManualRetrospectiveSessionWithFirstSet: vi.fn(async () => stored),
    };
    const service = new TrainingService({} as never, repository as never);
    const input = {
      programId: 7,
      trainingLocalDate: "2026-10-12",
      catalogExerciseId: 3,
      firstSet: { reps: 8, weightKg: 50, rir: null, restBeforeSeconds: null, comment: null },
    };

    await expect(service.createManualRetrospectiveSessionWithFirstSet(input, 1, "a0c3f6b2-7b77-4e8d-a415-4297e6ea6f2a"))
      .resolves.toEqual(stored);
    version = 12;
    await expect(service.createManualRetrospectiveSessionWithFirstSet(input, 1, "a0c3f6b2-7b77-4e8d-a415-4297e6ea6f2a"))
      .resolves.toEqual(stored);

    expect(repository.resolveManualRetrospectiveFirstSetOperation).toHaveBeenCalledTimes(2);
    expect(repository.loadProgramForStart).toHaveBeenCalledTimes(1);
    expect(repository.createManualRetrospectiveSessionWithFirstSet).toHaveBeenCalledTimes(1);
  });

  it("leaves completion time unknown when later sets are added to a date-only session", async () => {
    const repository = {
      resolveSetCreateOperation: vi.fn().mockResolvedValue({ state: "NOT_FOUND" }),
      findSessionExercise: vi.fn().mockResolvedValue({
        id: 12,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { id: 44, status: "COMPLETED", entryMode: "MANUAL_RETROSPECTIVE" },
      }),
      createSet: vi.fn().mockResolvedValue({ id: 19, completedAt: null }),
    };
    const service = new TrainingService({} as never, repository as never);
    await service.createSet(44, 12, { reps: 8, weightKg: 50 }, 1, "a0c3f6b2-7b77-4e8d-a415-4297e6ea6f2a");

    expect(repository.createSet).toHaveBeenCalledWith(expect.objectContaining({ completedAt: null }));
  });

  it("queues explicit sessions and changed-weight dates once in a shared Health generation", async () => {
    trainingServiceMocks.prisma.$transaction.mockImplementation(async (...args: unknown[]) => {
      const callback = args[0] as (tx: unknown) => Promise<void>;
      return callback({ transaction: true });
    });
    trainingServiceMocks.listExperimentalStrengthEnergySessionsForWeightDate
      .mockImplementation(async ({ date }: { date: string }) => date === "2026-10-12" ? [44, 43] : [44]);

    await expect(enqueueHealthStrengthRefreshForTraining({
      dates: [
        { date: "2026-10-13", weightSourceChanged: false },
        { date: "2026-10-12", weightSourceChanged: true },
      ],
      sessionIds: [42, 44],
      eventInstants: ["2026-10-13T10:00:00.000Z", "2026-10-12T10:00:00.000Z", "2026-10-13T10:00:00.000Z"],
      profileId: 7,
    })).resolves.toEqual([42, 43, 44]);

    expect(trainingServiceMocks.listExperimentalStrengthEnergySessionsForWeightDate).toHaveBeenCalledOnce();
    expect(trainingServiceMocks.listExperimentalStrengthEnergySessionsForWeightDate).toHaveBeenCalledWith({
      date: "2026-10-12",
      profileId: 7,
      refreshHistoricalAsOfFallback: true,
    });
    expect(trainingServiceMocks.prisma.$transaction).toHaveBeenCalledOnce();
    expect(trainingServiceMocks.enqueueTrainingSourceChangeInTransaction).toHaveBeenCalledTimes(2);
    expect(trainingServiceMocks.enqueueTrainingSourceChangeInTransaction).toHaveBeenNthCalledWith(1,
      { transaction: true }, expect.objectContaining({
        profileId: 7,
        operationKind: "health-strength-input-refresh",
        affectedSessionIds: [42, 44],
        oldEventInstants: ["2026-10-12T10:00:00.000Z", "2026-10-13T10:00:00.000Z"],
        newEventInstants: ["2026-10-12T10:00:00.000Z", "2026-10-13T10:00:00.000Z"],
        oldModelDates: [],
        newModelDates: [],
        deadlineMode: "health-fast",
      }));
    expect(trainingServiceMocks.enqueueTrainingSourceChangeInTransaction).toHaveBeenNthCalledWith(2,
      { transaction: true }, expect.objectContaining({
        profileId: 7,
        operationKind: "health-strength-input-refresh",
        affectedSessionIds: [44, 43],
        oldModelDates: ["2026-10-12"],
        newModelDates: ["2026-10-12"],
        deadlineMode: "health-fast",
      }));
  });

  it("does not bump Training again when retrying the same Health refresh generation", async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([{
        affectedSessionIds: [42],
        oldEventInstants: ["2026-10-12T10:00:00.000Z"],
        newEventInstants: ["2026-10-12T10:00:00.000Z"],
        oldModelDates: [],
        newModelDates: [],
      }]),
    };
    trainingServiceMocks.prisma.$transaction.mockImplementation(async (...args: unknown[]) => {
      const callback = args[0] as (client: unknown) => Promise<void>;
      return callback(tx);
    });

    const input = {
      dates: [],
      sessionIds: [42],
      eventInstants: ["2026-10-12T10:00:00.000Z"],
      profileId: 7,
      sourceRefreshGeneration: 19,
    };
    await enqueueHealthStrengthRefreshForTraining(input);
    expect(trainingServiceMocks.enqueueTrainingSourceChangeInTransaction).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(tx.$queryRaw).toHaveBeenCalledOnce();

    tx.$queryRaw.mockResolvedValueOnce([]);
    await enqueueHealthStrengthRefreshForTraining({ ...input, sourceRefreshGeneration: 20 });
    expect(trainingServiceMocks.enqueueTrainingSourceChangeInTransaction).toHaveBeenCalledOnce();
    expect(trainingServiceMocks.enqueueTrainingSourceChangeInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({
      newSourceIdentity: { healthSyncRefreshGeneration: 20 },
    }));
  });
});
