import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { TrainingService } from "@/modules/training/training.service";
import { RESISTANCE } from "@/modules/training/training.constants";

describe("manual retrospective first-set idempotency", () => {
  beforeEach(() => vi.clearAllMocks());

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
});
