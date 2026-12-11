import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lockProfile: vi.fn(),
  blockUnifiedPublication: vi.fn(),
  invalidate: vi.fn(),
  reconcile: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class {
    lockProfile = mocks.lockProfile;
    blockUnifiedPublication = mocks.blockUnifiedPublication;
  },
}));
vi.mock("@/modules/activity/active-energy-invalidation", () => ({
  invalidateWorkoutEnergyInTransactionV1: mocks.invalidate,
}));
vi.mock("@/modules/training/stepper-reconciliation.service", () => ({
  persistStepperReconciliationV1: mocks.reconcile,
}));
vi.mock("@/modules/training/training-refresh-queue", () => ({
  enqueueTrainingSourceChangeInTransaction: mocks.enqueue,
  readTrainingRefreshVisibilityFence: vi.fn().mockResolvedValue(null),
  trainingRefreshFenceChanged: vi.fn().mockReturnValue(false),
  readActiveEnergyConvergenceVisibilityFence: vi.fn().mockResolvedValue(null),
  activeEnergyConvergenceFenceChanged: vi.fn().mockReturnValue(false),
  isTrainingRefreshRunning: () => false,
}));

import { StepperWorkoutRepository } from "@/modules/training/stepper-workout.repository";

function workoutRow(manualDeviceWorn: boolean | null) {
  return {
    id: 77,
    type: "Stair Climbing",
    startAt: new Date("2026-12-10T10:00:00.000Z"),
    endAt: new Date("2026-12-10T10:20:00.000Z"),
    durationMinutes: 20,
    activeEnergyKcal: null,
    manualStepCount: 1200,
    manualActiveEnergyKcal: null,
    manualDeviceWorn,
    sourceIdentity: "manual:stepper:test",
    syncProtected: false,
    hiddenFromHistory: false,
    matchedDiarySession: null,
    activeEnergyAliases: [],
  };
}

function buildClient(stored: ReturnType<typeof workoutRow>) {
  const transaction = {
    dailyHealthData: { upsert: vi.fn().mockResolvedValue({ id: 5 }), findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
    workout: {
      create: vi.fn().mockResolvedValue({ id: 77 }),
      findUnique: vi.fn().mockResolvedValue({
        id: 77, dailyHealthData: { date: "2026-12-10" }, type: "Stair Climbing", startAt: stored.startAt, endAt: stored.endAt,
        durationMinutes: 20, energyKcal: null, activeEnergyKcal: null, manualStepCount: 1200, manualActiveEnergyKcal: null,
        manualDeviceWorn: stored.manualDeviceWorn, syncProtected: false, matchedDiarySession: null,
      }),
      update: vi.fn().mockResolvedValue({ id: 77 }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    modelEpisode: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
  };
  const client = {
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(transaction)),
    workout: { findUnique: vi.fn().mockResolvedValue(stored) },
    stepperReconciliationCandidate: { findMany: vi.fn().mockResolvedValue([]) },
  };
  return { client, transaction };
}

describe("Manual stepper device-worn answer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reconcile.mockResolvedValue({ affectedWorkoutIds: [] });
  });

  it("stores the answer and drops the manual kcal on create", async () => {
    const { client, transaction } = buildClient(workoutRow(true));
    const dto = await new StepperWorkoutRepository(client as never).create(1, {
      startAt: "2026-12-10T11:00",
      durationMinutes: 20,
      manualStepCount: 1200,
      manualActiveEnergyKcal: null,
      manualDeviceWorn: true,
    } as never);
    expect(transaction.workout.create.mock.calls[0][0].data).toMatchObject({
      manualStepCount: 1200,
      manualActiveEnergyKcal: null,
      manualDeviceWorn: true,
    });
    expect(dto.manualDeviceWorn).toBe(true);
  });

  it("keeps the answer unknown when none was given", async () => {
    const { client, transaction } = buildClient(workoutRow(null));
    const dto = await new StepperWorkoutRepository(client as never).create(1, {
      startAt: "2026-12-10T11:00",
      durationMinutes: 20,
    } as never);
    expect(transaction.workout.create.mock.calls[0][0].data.manualDeviceWorn).toBeNull();
    expect(dto.manualDeviceWorn).toBeNull();
  });
});
