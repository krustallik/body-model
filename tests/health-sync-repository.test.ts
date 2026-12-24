import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  listStrengthSessionIdsAffectedByHeartRateSamples,
  PrismaHealthSyncRepository,
} from "@/modules/health/health.repository";
import { currentPhysiologyV7Versions } from "@/modules/model-episodes/physiology-v7-persistence";

const invalidation = vi.hoisted(() => ({
  workout: vi.fn().mockResolvedValue(null),
  mass: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/modules/activity/active-energy-invalidation", () => ({
  invalidateWorkoutEnergyInTransactionV1: invalidation.workout,
  invalidateStepperMassDependenciesInTransactionV1: invalidation.mass,
}));

const trainingQueue = vi.hoisted(() => ({ enqueue: vi.fn().mockResolvedValue(undefined) }));

vi.mock("@/modules/training/training-refresh-queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/training/training-refresh-queue")>()),
  enqueueTrainingSourceChangeInTransaction: trainingQueue.enqueue,
}));

function repositoryFixture(existingDates: string[] = [], existingWorkouts: Array<{
  id: number;
  sourceIdentity: string | null;
  externalId: string | null;
  type: string;
  startAt: Date;
  endAt: Date;
  matchedDiarySession: { id: number } | null;
}> = []) {
  const transaction = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(0),
    physiologyV7Lifecycle: {
      upsert: vi.fn().mockResolvedValue({
        profileId: 1,
        staleFromDate: null,
        currentThroughDate: null,
        productionStaleFromDate: null,
        productionPublishedGeneration: null,
        unifiedPublishedGeneration: null,
        ...currentPhysiologyV7Versions,
      }),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    dailyHealthData: {
      findUnique: vi.fn().mockImplementation(({ where }: { where: { profileId_date: { profileId: number; date: string } } }) => {
        const date = where.profileId_date.date;
        return Promise.resolve(existingDates.includes(date) ? { date, weightKg: null } : null);
      },
      ),
      upsert: vi.fn().mockImplementation(({ where }: { where: { profileId_date: { profileId: number; date: string } } }) =>
        Promise.resolve({ id: where.profileId_date.date === "2026-08-21" ? 21 : 22, weightKg: null }),
      ),
      update: vi.fn().mockResolvedValue({}),
    },
    workout: {
      findMany: vi.fn().mockResolvedValue(existingWorkouts),
      update: vi.fn().mockResolvedValue({}),
      upsert: vi.fn().mockResolvedValue({}),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    heartRateSample: { findMany: vi.fn().mockResolvedValue([]), createManyAndReturn: vi.fn().mockResolvedValue([]) },
    modelEpisode: { findMany: vi.fn().mockResolvedValue([]) },
    restingHeartRateSample: { findMany: vi.fn().mockResolvedValue([]), createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    sleepSegment: { findMany: vi.fn().mockResolvedValue([]), createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    healthSyncSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async ({ data }: { data: { date: string; receivedAt: Date; syncedAt: Date | null; steps: number | null } }) => ({
        id: 1,
        date: data.date,
        receivedAt: data.receivedAt,
        syncedAt: data.syncedAt,
        steps: data.steps,
      })),
    },
    healthMetricSample: {
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn().mockResolvedValue({ id: 1 }),
    },
    strengthDiarySession: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
    healthActivityInterval: {
      findMany: vi.fn().mockResolvedValue([]),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      aggregate: vi.fn().mockImplementation(({ where }: { where: { metric: string } }) => Promise.resolve({
        _sum: { value: where.metric === "steps" ? { toNumber: () => 60 } : 0.5 },
      })),
    },
  };
  const client = {
    $transaction: vi.fn((callback: (tx: typeof transaction) => unknown) => callback(transaction)),
  } as unknown as PrismaClient;
  return { repository: new PrismaHealthSyncRepository(1, client), transaction };
}

describe("Prisma health synchronization repository", () => {
  it("matches only completed session intervals containing exact newly synced HR sample instants", async () => {
    const { transaction } = repositoryFixture();
    transaction.strengthDiarySession.findMany.mockResolvedValue([
      {
        id: 201,
        webStartedAt: new Date("2026-08-21T17:00:00.000Z"),
        webEndedAt: new Date("2026-08-21T18:00:00.000Z"),
        matchedWorkout: null,
      },
      {
        id: 202,
        webStartedAt: null,
        webEndedAt: null,
        matchedWorkout: { startAt: new Date("2026-08-21T19:00:00.000Z"), endAt: new Date("2026-08-21T20:00:00.000Z") },
      },
    ]);
    const instants = [
      new Date("2026-08-21T16:59:59.999Z"),
      new Date("2026-08-21T17:30:00.000Z"),
      new Date("2026-08-21T18:01:00.000Z"),
      new Date("2026-08-21T20:00:00.000Z"),
    ];

    await expect(listStrengthSessionIdsAffectedByHeartRateSamples(transaction as never, 1, instants)).resolves.toEqual({
      sessionIds: [201, 202],
      eventInstants: ["2026-08-21T17:30:00.000Z", "2026-08-21T20:00:00.000Z"],
    });
    expect(transaction.strengthDiarySession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ profileId: 1, status: "COMPLETED" }),
    }));
  });

  it("inserts raw and resting samples with idempotent dedupe semantics", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay({
      date: "2026-08-21",
      bpm: { timestamps: ["2026-08-21T08:00:00+02:00"], bpm: [61] },
      bpminpeace: { timestamps: ["2026-08-21T00:00:00+02:00"], bpminpeace: [57] },
    });
    expect(transaction.heartRateSample.createManyAndReturn).toHaveBeenCalledWith(expect.objectContaining({
      skipDuplicates: true,
      data: [expect.objectContaining({ date: "2026-08-21", bpm: 61, source: "shortcut" })],
    }));
    expect(transaction.restingHeartRateSample.createMany).toHaveBeenCalledWith(expect.objectContaining({
      skipDuplicates: true,
      data: [expect.objectContaining({ date: "2026-08-21", bpm: 57, source: "shortcut" })],
    }));
  });
  it("does not persist an empty resting-HR series", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay({
      date: "2026-08-21",
      bpminpeace: { timestamps: [], bpminpeace: [] },
    });
    expect(transaction.restingHeartRateSample.createMany).not.toHaveBeenCalled();
  });
  it("stores the original parsed day as rawPayload", async () => {
    const { repository, transaction } = repositoryFixture();
    const day = { date: "2026-08-21", weightKg: null, steps: 1234 };
    await repository.syncDay(day);
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ rawPayload: day }) }),
    );
  });

  it("leaves the stored day alone and refers to the stored snapshot when a packet repeats", async () => {
    const { repository, transaction } = repositoryFixture();
    const day = { date: "2026-08-21", weightKg: 89, steps: 1234, walkingDistanceKm: 4.12 };
    transaction.dailyHealthData.findUnique.mockResolvedValue({
      id: 21, date: day.date, bodyFatPercent: null, caloriesKcal: null, proteinG: null, fatG: null, carbsG: null,
      activeEnergyKcal: null, averageWalkingSpeedKmh: null, strengthTrainingMinutes: null, weightKg: 89, steps: 1234, walkingDistanceKm: { toNumber: () => 4.12 }, rawPayload: { ...day },
    } as never);
    transaction.healthSyncSnapshot.findFirst.mockResolvedValue({
      id: 7, receivedAt: new Date("2026-08-21T10:00:00.000Z"), syncedAt: null, steps: 1234, walkingDistanceKm: 4.12, rawPayload: { ...day },
    });
    await repository.syncDay(day);
    expect(transaction.dailyHealthData.upsert).not.toHaveBeenCalled();
    expect(transaction.healthSyncSnapshot.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ dailyHealthDataId: 21, steps: 1234, rawPayload: { sameAsSnapshotId: 7 } }),
    }));

    const changed = { ...day, steps: 1300 };
    await repository.syncDay(changed);
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledTimes(1);
    expect(transaction.healthSyncSnapshot.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rawPayload: changed }),
    }));
  });

  it("stores the original iPhone casing as rawPayload", async () => {
    const { repository, transaction } = repositoryFixture();
    const normalized = { date: "2026-08-21", weightKg: 89 };
    const original = { Date: "2026-08-21", Weightkg: 89 };
    await repository.syncDay(normalized, original);
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ rawPayload: original }) }),
    );
  });

  it("keeps one current timestamped sample per metric and instant", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay(
      { date: "2026-09-17", weightKg: 81.1 },
      { date: "2026-09-17", weightKg: 81.1 },
      undefined,
      [
        { metric: "weight-kg", date: "2026-09-17", timestamp: "2026-09-17T07:00:00+02:00", value: 81.4 },
        { metric: "weight-kg", date: "2026-09-17", timestamp: "2026-09-17T20:00:00+02:00", value: 81.1 },
      ],
    );
    expect(transaction.healthMetricSample.upsert).toHaveBeenCalledTimes(2);
    expect(transaction.healthMetricSample.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId_metric_timestamp: { profileId: 1, metric: "weight-kg", timestamp: new Date("2026-09-17T05:00:00.000Z") } },
      create: expect.objectContaining({
        dailyHealthDataId: 22, date: "2026-09-17", value: 81.4,
        source: "apple-health-shortcut",
      }),
      update: expect.objectContaining({ value: 81.4, source: "apple-health-shortcut" }),
    }));
  });

  it("deduplicates interval step and distance records and derives the daily totals", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay({
      date: "2026-09-19",
      stepIntervals: {
        starts: ["2026-09-19T08:00:00+02:00"],
        ends: ["2026-09-19T08:15:00+02:00"],
        values: [60],
      },
      walkingDistanceIntervals: {
        starts: ["2026-09-19T08:00:00+02:00"],
        ends: ["2026-09-19T08:15:00+02:00"],
        values: [0.5],
      },
    });
    expect(transaction.healthActivityInterval.deleteMany).toHaveBeenCalledWith({
      where: { profileId: 1, date: "2026-09-19", metric: "walking-distance-km" },
    });
    expect(transaction.healthActivityInterval.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ metric: "steps", value: 60, sourceFingerprint: expect.stringContaining("steps|") })],
      skipDuplicates: true,
    });
    expect(transaction.healthActivityInterval.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ metric: "walking-distance-km", value: 0.5 })],
      skipDuplicates: true,
    });
    expect(transaction.dailyHealthData.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId_date: { profileId: 1, date: "2026-09-19" } },
      data: { steps: 60 },
    }));
    expect(transaction.dailyHealthData.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId_date: { profileId: 1, date: "2026-09-19" } },
      data: { walkingDistanceKm: 0.5 },
    }));
  });

  it("keeps only the synced day's walking intervals and replaces prior rows", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay({
      date: "2026-09-19",
      walkingDistanceIntervals: {
        starts: ["2026-09-17T08:00:00+02:00", "2026-09-19T09:00:00+02:00"],
        ends: ["2026-09-17T08:15:00+02:00", "2026-09-19T09:15:00+02:00"],
        values: [12.4, 8.1],
      },
    });
    expect(transaction.healthActivityInterval.deleteMany).toHaveBeenCalledWith({
      where: { profileId: 1, date: "2026-09-19", metric: "walking-distance-km" },
    });
    expect(transaction.healthActivityInterval.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        date: "2026-09-19",
        metric: "walking-distance-km",
        value: 8.1,
      })],
      skipDuplicates: true,
    });
    expect(transaction.dailyHealthData.upsert).not.toHaveBeenCalledWith(expect.objectContaining({
      where: { date: "2026-09-17" },
    }));
  });

  it("does not clear step or distance history when a latest-N interval feed has no rows for this date", async () => {
    const { repository, transaction } = repositoryFixture(["2026-09-19"]);
    await repository.syncDay({
      date: "2026-09-19",
      stepIntervals: {
        starts: ["2026-09-20T08:00:00+02:00"],
        ends: ["2026-09-20T08:15:00+02:00"],
        values: [120],
      },
      walkingDistanceIntervals: {
        starts: ["2026-09-20T08:00:00+02:00"],
        ends: ["2026-09-20T08:15:00+02:00"],
        values: [0.8],
      },
    });
    expect(transaction.healthActivityInterval.deleteMany).not.toHaveBeenCalled();
    expect(transaction.healthActivityInterval.createMany).not.toHaveBeenCalled();
    expect(transaction.dailyHealthData.update).not.toHaveBeenCalled();
  });

  it("appends an immutable cumulative snapshot with timezone metadata", async () => {
    const { repository, transaction } = repositoryFixture();
    const receivedAt = new Date("2026-08-23T08:00:00Z");
    await repository.syncDay(
      { date: "2026-08-23", steps: 0, walkingDistanceKm: null },
      { Date: "2026-08-23", Steps: 0, Walkingdistancekm: "" },
      { timezone: "Europe/Bratislava", receivedAt, syncedAt: "2026-08-23T10:00:00+02:00" },
    );
    expect(transaction.healthSyncSnapshot.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        dailyHealthDataId: 22,
        date: "2026-08-23",
        receivedAt,
        syncedAt: new Date("2026-08-23T08:00:00Z"),
        timezone: "Europe/Bratislava",
        steps: 0,
        walkingDistanceKm: null,
        rawPayload: { Date: "2026-08-23", Steps: 0, Walkingdistancekm: "" },
      }),
      select: { id: true, date: true, receivedAt: true, syncedAt: true, steps: true },
    });
  });

  it("persists workoutFeedObserved=true for valid empty workouts on the sync day", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay(
      { date: "2026-09-16", walkingDistanceKm: 0, workouts: [] },
      { date: "2026-09-16", walkingDistanceKm: 0, workouts: [] },
    );
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          walkingDistanceKm: 0,
          workoutFeedObserved: true,
        }),
        update: expect.objectContaining({
          walkingDistanceKm: 0,
          workoutFeedObserved: true,
        }),
      }),
    );
  });

  it("persists workoutFeedObserved=false when the workout feed is absent", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay(
      { date: "2026-09-16", walkingDistanceKm: 3 },
      { date: "2026-09-16", walkingDistanceKm: 3 },
    );
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ workoutFeedObserved: false }),
      }),
    );
  });

  it("maps the new decimal metrics on create and update", async () => {
    const { repository, transaction } = repositoryFixture(["2026-08-21"]);
    await repository.syncDay({
      date: "2026-08-21",
      bodyFatPercent: 18.73,
      averageWalkingSpeedKmh: null,
      walkingDistanceKm: 8.1234,
    });
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ bodyFatPercent: 18.73, averageWalkingSpeedKmh: null, walkingDistanceKm: 8.12 }),
      update: expect.objectContaining({ bodyFatPercent: 18.73, averageWalkingSpeedKmh: null, walkingDistanceKm: 8.12 }),
    }));
  });

  it("maps strengthTrainingMinutes on create and update", async () => {
    const { repository, transaction } = repositoryFixture(["2026-08-21"]);
    await repository.syncDay({ date: "2026-08-21", strengthTrainingMinutes: 65.5 });
    expect(transaction.dailyHealthData.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ strengthTrainingMinutes: 65.5 }),
      update: expect.objectContaining({ strengthTrainingMinutes: 65.5 }),
    }));
  });

  it("creates workouts with stable sourceIdentity instead of wipe-replace", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay({
        date: "2026-08-21",
        workouts: [
          {
            externalId: "apple-1",
            type: "strength",
            startAt: "2026-08-21T17:00:00+02:00",
            endAt: "2026-08-21T18:00:00+02:00",
            activeEnergyKcal: 340,
          },
        ],
    });
    expect(transaction.workout.findMany).toHaveBeenCalledWith({
      where: { profileId: 1, dailyHealthDataId: 21 },
      select: expect.objectContaining({
        id: true,
        sourceIdentity: true,
        matchedDiarySession: { select: { id: true } },
      }),
    });
    expect(transaction.workout.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        externalId: "apple-1",
        sourceIdentity: "ext:apple-1",
        startAt: new Date("2026-08-21T15:00:00Z"),
        activeEnergyKcal: 340,
        energyKcal: null,
      }),
    }));
    expect(transaction.workout.deleteMany).not.toHaveBeenCalled();
  });

  it("persists null activeEnergyKcal when workout energy is omitted", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay({
      date: "2026-08-21",
      workouts: [{
        type: "strength",
        startAt: "2026-08-21T17:00:00+02:00",
        endAt: "2026-08-21T18:00:00+02:00",
      }],
    });
    expect(transaction.workout.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        activeEnergyKcal: null,
        sourceIdentity: "fp:strength|2026-08-21T15:00:00.000Z|2026-08-21T16:00:00.000Z",
      }),
    }));
  });

  it("drops other-calendar-day workouts before reconciliation", async () => {
    const { repository, transaction } = repositoryFixture();
    await repository.syncDay(
      {
        date: "2026-08-22",
        workouts: [
          {
            externalId: "same-day",
            type: "Stair Climbing",
            startAt: "2026-08-22T07:00:00+02:00",
            endAt: "2026-08-22T07:12:00+02:00",
            activeEnergyKcal: 154,
          },
          {
            externalId: "other-day",
            type: "Traditional Strength Training",
            startAt: "2026-08-21T23:30:00+02:00",
            endAt: "2026-08-22T00:30:00+02:00",
            activeEnergyKcal: 300,
          },
        ],
      },
      undefined,
      {
        timezone: "Europe/Bratislava",
        receivedAt: new Date("2026-08-22T10:00:00Z"),
        syncedAt: null,
      },
    );
    expect(transaction.workout.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ externalId: "same-day", activeEnergyKcal: 154, sourceIdentity: "ext:same-day" }),
    }));
  });

  it("updates existing workouts in place and preserves ids", async () => {
    const { repository, transaction } = repositoryFixture(["2026-08-21"], [{
      id: 77,
      sourceIdentity: "ext:apple-1",
      externalId: "apple-1",
      type: "strength",
      startAt: new Date("2026-08-21T15:00:00Z"),
      endAt: new Date("2026-08-21T16:00:00Z"),
      matchedDiarySession: { id: 1 },
    }]);
    await repository.syncDay({
      date: "2026-08-21",
      workouts: [{
        externalId: "apple-1",
        type: "strength",
        startAt: "2026-08-21T17:00:00+02:00",
        endAt: "2026-08-21T18:10:00+02:00",
        activeEnergyKcal: 360,
      }],
    });
    expect(transaction.workout.update).toHaveBeenCalledWith({
      where: { profileId_id: { profileId: 1, id: 77 } },
      data: expect.objectContaining({
        sourceIdentity: "ext:apple-1",
        activeEnergyKcal: 360,
        endAt: new Date("2026-08-21T16:10:00Z"),
      }),
    });
    expect(transaction.workout.createMany).not.toHaveBeenCalled();
    expect(transaction.workout.deleteMany).not.toHaveBeenCalled();
  });

  it("does not delete workouts when the workout feed is absent", async () => {
    const { repository, transaction } = repositoryFixture(["2026-08-21"], [
      {
        id: 10,
        sourceIdentity: "ext:linked",
        externalId: "linked",
        type: "Traditional Strength Training",
        startAt: new Date("2026-08-21T15:00:00Z"),
        endAt: new Date("2026-08-21T16:00:00Z"),
        matchedDiarySession: { id: 5 },
      },
      {
        id: 11,
        sourceIdentity: "ext:unlinked",
        externalId: "unlinked",
        type: "Stair Climbing",
        startAt: new Date("2026-08-21T06:00:00Z"),
        endAt: new Date("2026-08-21T06:12:00Z"),
        matchedDiarySession: null,
      },
    ]);
    await repository.syncDay({ date: "2026-08-21" });
    // Call 1 is the reconciliation lookup; a second call, when present, is only the
    // post-sync lookup of created Stair Climbing rows for the stepper demand refresh.
    expect(transaction.workout.findMany.mock.calls.length).toBeLessThanOrEqual(2);
    expect(transaction.workout.findMany).toHaveBeenNthCalledWith(1, {
      where: { profileId: 1, hiddenFromHistory: false, type: { equals: "Stair Climbing", mode: "insensitive" } },
      select: { id: true, startAt: true, endAt: true },
    });
    expect(transaction.workout.deleteMany).not.toHaveBeenCalled();
    expect(transaction.workout.createMany).not.toHaveBeenCalled();
  });

  it("does not delete this day's workouts from a latest-N workout list for other dates", async () => {
    const { repository, transaction } = repositoryFixture(["2026-08-21"], [{
      id: 11,
      sourceIdentity: "ext:historical",
      externalId: "historical",
      type: "Stair Climbing",
      startAt: new Date("2026-08-21T06:00:00Z"),
      endAt: new Date("2026-08-21T06:12:00Z"),
      matchedDiarySession: null,
    }]);
    await repository.syncDay(
      { date: "2026-08-21", workouts: [] },
      {
        date: "2026-08-21",
        workouts: [{
          type: "Stair Climbing",
          startAt: "2026-08-22T08:00:00.000Z",
          endAt: "2026-08-22T08:12:00.000Z",
          durationMinutes: 12,
        }],
      },
    );
    // Call 1 is the reconciliation lookup; a second call, when present, is only the
    // post-sync lookup of created Stair Climbing rows for the stepper demand refresh.
    expect(transaction.workout.findMany.mock.calls.length).toBeLessThanOrEqual(2);
    expect(transaction.workout.findMany).toHaveBeenNthCalledWith(1, {
      where: { profileId: 1, hiddenFromHistory: false, type: { equals: "Stair Climbing", mode: "insensitive" } },
      select: { id: true, startAt: true, endAt: true },
    });
    expect(transaction.workout.deleteMany).not.toHaveBeenCalled();
  });

  it("reports whether today's date was updated", async () => {
    const { repository } = repositoryFixture(["2026-08-21"]);
    await expect(repository.syncDay({ date: "2026-08-21" })).resolves.toEqual(
      { date: "2026-08-21", action: "updated", sourceChanged: false },
    );
  });

  it("keeps the model current and queues nothing when a sync repeats stored data", async () => {
    const { repository, transaction } = repositoryFixture(["2026-08-21"]);
    const job = { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({}) };
    Object.assign(transaction, { healthSyncRefreshJob: job });
    transaction.healthSyncSnapshot.findFirst.mockResolvedValue({
      receivedAt: new Date("2026-08-22T08:00:00.000Z"), syncedAt: null, steps: 100, walkingDistanceKm: 2, weightKg: 70.5,
    });
    const metadata = { timezone: "UTC", receivedAt: new Date("2026-08-22T09:00:00.000Z"), syncedAt: null, deferDependentRefresh: true };

    await expect(repository.syncDay({ date: "2026-08-21", weightKg: 70.5 }, {}, metadata))
      .resolves.toMatchObject({ sourceChanged: false });
    expect(transaction.healthSyncSnapshot.create).toHaveBeenCalledTimes(1);
    expect(job.upsert).not.toHaveBeenCalled();

    await expect(repository.syncDay({ date: "2026-08-21", weightKg: 70.9 }, {}, metadata))
      .resolves.toMatchObject({ sourceChanged: true });
    expect(job.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ fromDate: "2026-08-21", toDate: "2026-08-21", sourceDates: ["2026-08-21"] }),
    }));
  });

  it("propagates transaction failures", async () => {
    const client = { $transaction: vi.fn().mockRejectedValue(new Error("rollback")) } as unknown as PrismaClient;
    const repository = new PrismaHealthSyncRepository(1, client);
    await expect(repository.syncDay({ date: "2026-08-21" })).rejects.toThrow("rollback");
  });

  it("does not prune daily rows or snapshots (durable sources)", async () => {
    const healthSyncSnapshot = { deleteMany: vi.fn() };
    const dailyHealthData = { deleteMany: vi.fn() };
    const client = {
      healthSyncSnapshot,
      dailyHealthData,
      $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    } as unknown as PrismaClient;
    const repository = new PrismaHealthSyncRepository(1, client);
    await expect(repository.pruneOlderThan("2026-08-17")).resolves.toEqual({
      cutoffDate: "2026-08-17",
      deletedDays: 0,
      deletedSnapshots: 0,
    });
    expect(healthSyncSnapshot.deleteMany).not.toHaveBeenCalled();
    expect(dailyHealthData.deleteMany).not.toHaveBeenCalled();
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it("queues a stepper demand refresh when a Health sync touches a stair workout", async () => {
    trainingQueue.enqueue.mockClear();
    const { repository } = repositoryFixture(["2026-08-21"], [{
      id: 11,
      sourceIdentity: "ext:stair",
      externalId: "stair",
      type: "Stair Climbing",
      startAt: new Date("2026-08-21T06:00:00Z"),
      endAt: new Date("2026-08-21T06:12:00Z"),
      matchedDiarySession: null,
    }]);
    await repository.syncDay({
      date: "2026-08-21",
      workouts: [{
        externalId: "stair",
        type: "Stair Climbing",
        startAt: "2026-08-21T08:00:00+02:00",
        endAt: "2026-08-21T08:20:00+02:00",
        activeEnergyKcal: 150,
      }],
    });
    // Health owns the source write; the stepper glycogen demand shadow is a Training
    // dependency, so the same transaction must queue it rather than leave it stale.
    expect(trainingQueue.enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      operationKind: "stepper_workout_health_sync",
      affectedWorkoutIds: [11],
      newModelDates: ["2026-08-21"],
    }));
  });
});
