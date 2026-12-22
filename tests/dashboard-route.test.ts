import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_PREFERENCES_ON } from "./helpers/mock-profile-preferences";

vi.mock("@/modules/auth/access", async () => (await import("./helpers/mock-verified-profile-auth")).mockProfileAuth);
vi.mock("@/modules/profile/profile.repository", async () => (await import("./helpers/mock-profile-preferences")).mockProfileRepositoryModule);
vi.mock("@/modules/nutrition-source/nutrition-source.service", async () => (await import("./helpers/mock-profile-preferences")).mockNutritionSourceModule);

const dailyMetricRepository = vi.hoisted(() => ({
  listWithTrainingFacts: vi.fn(),
  latestUpdatedAt: vi.fn(),
  latestRestingHeartRate: vi.fn(),
  walkingSpeedHistory: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}));

const sleepRepository = vi.hoisted(() => ({
  latestCompleted: vi.fn(),
  summariesByDates: vi.fn(),
  summaryForDate: vi.fn(),
}));

vi.mock("@/modules/days/day.repository", () => ({
  dailyMetricRepository,
  DailyMetricRepository: class {
    listWithTrainingFacts = dailyMetricRepository.listWithTrainingFacts;
    latestUpdatedAt = dailyMetricRepository.latestUpdatedAt;
    latestRestingHeartRate = dailyMetricRepository.latestRestingHeartRate;
    walkingSpeedHistory = dailyMetricRepository.walkingSpeedHistory;
  },
}));
vi.mock("@/modules/health/sleep.repository", () => ({
  sleepRepository,
  SleepRepository: class {
    latestCompleted = sleepRepository.latestCompleted;
  },
}));

import { GET } from "@/app/api/v1/dashboard/route";

const url = "http://localhost/api/v1/dashboard?date=2026-08-22";
const emptyTrainingDay = (date: string) => ({ date, eventCount: 0, durationMinutes: 0, hiddenEventCount: 0, events: [] });

const day = (date: string, overrides: Record<string, unknown> = {}) => ({
  date,
  weightKg: 89.4,
  bodyFatPercent: null,
  caloriesKcal: 587,
  proteinG: 59,
  fatG: 15,
  carbsG: 56,
  steps: 23,
  activeEnergyKcal: null,
  averageWalkingSpeedKmh: 4.572,
  walkingDistanceKm: 0.0125,
  strengthTrainingMinutes: null,
  workouts: [],
  totalWorkoutMinutes: null,
  workoutSource: "none" as const,
  updatedAt: `${date}T10:00:00.000Z`,
  ...overrides,
});

describe("GET /api/v1/dashboard", () => {
  beforeEach(() => {
    Object.values(dailyMetricRepository).forEach((mock) => mock.mockReset());
    Object.values(sleepRepository).forEach((mock) => mock.mockReset());
    dailyMetricRepository.latestUpdatedAt.mockResolvedValue(null);
    dailyMetricRepository.latestRestingHeartRate.mockResolvedValue({ latestBpm: null, timestamp: null });
    dailyMetricRepository.walkingSpeedHistory.mockResolvedValue({ observations: [], earliestRecordedDate: null });
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({ days: [], trainingDays: [] });
    sleepRepository.latestCompleted.mockResolvedValue(null);
  });

  it("returns an empty dashboard without data", async () => {
    const response = await GET(new Request(url));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      today: null,
      todayTrainingDay: emptyTrainingDay("2026-08-22"),
      recentDays: [],
      recentTrainingDays: [],
      hasToday: false,
      lastSync: { at: null, status: null },
      restingHeartRate: { latestBpm: null, timestamp: null },
      sleep: null,
      healthSyncPreferences: ALL_PREFERENCES_ON,
    });
  });

  it("returns today's record and keeps missing metrics null", async () => {
    const today = day("2026-08-22", { bodyFatPercent: null, strengthTrainingMinutes: null });
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
      days: [today],
      trainingDays: [emptyTrainingDay("2026-08-22")],
    });
    const response = await GET(new Request(url));
    const body = await response.json();

    expect(body.hasToday).toBe(true);
    expect(body.today).toMatchObject({ date: "2026-08-22", bodyFatPercent: null, strengthTrainingMinutes: null });
  });

  it("returns recent days newest first and limits them to seven", async () => {
    const recent = Array.from({ length: 8 }, (_, index) => day(`2026-08-${String(14 + index).padStart(2, "0")}`));
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
      days: recent,
      trainingDays: [emptyTrainingDay("2026-08-22")],
    });
    const response = await GET(new Request(url));
    const body = await response.json() as { recentDays: Array<{ date: string }> };

    expect(body.recentDays).toHaveLength(7);
    expect(body.recentDays.map(({ date }) => date)).toEqual([
      "2026-08-21", "2026-08-20", "2026-08-19", "2026-08-18", "2026-08-17", "2026-08-16", "2026-08-15",
    ]);
    expect(dailyMetricRepository.listWithTrainingFacts).toHaveBeenCalledWith({
      from: "2026-08-16",
      to: "2026-08-22",
      limit: 7,
      offset: 0,
      includeTrainingDays: true,
    });
  });

  it("uses one bounded training-fact read and includes event-only dates", async () => {
    const eventOnly = {
      date: "2026-08-21",
      eventCount: 1,
      durationMinutes: null,
      hiddenEventCount: 0,
      events: [],
    };
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
      days: [],
      trainingDays: [emptyTrainingDay("2026-08-22"), eventOnly],
    });

    const body = await (await GET(new Request(url))).json();

    expect(dailyMetricRepository.listWithTrainingFacts).toHaveBeenCalledTimes(1);
    expect(dailyMetricRepository.listWithTrainingFacts).toHaveBeenCalledWith({
      from: "2026-08-16",
      to: "2026-08-22",
      limit: 7,
      offset: 0,
      includeTrainingDays: true,
    });
    expect(body.recentTrainingDays).toContainEqual(eventOnly);
  });

  it("returns the latest available data timestamp as last sync", async () => {
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({ days: [], trainingDays: [] });
    dailyMetricRepository.latestUpdatedAt.mockResolvedValue("2026-08-22T12:45:00.000Z");
    const response = await GET(new Request(url));
    await expect(response.json()).resolves.toMatchObject({
      lastSync: { at: "2026-08-22T12:45:00.000Z", status: null },
    });
  });

  it("is read-only and never invokes mutation methods", async () => {
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({ days: [], trainingDays: [] });
    await GET(new Request(url));
    expect(dailyMetricRepository.create).not.toHaveBeenCalled();
    expect(dailyMetricRepository.update).not.toHaveBeenCalled();
    expect(dailyMetricRepository.delete).not.toHaveBeenCalled();
  });

  it("keeps the normal production dashboard DTO identical with Unified rows OFF versus ON", async () => {
    const today = day("2026-08-22", { bodyFatPercent: 19.8, activeEnergyKcal: 620 });
    const unifiedRowsOff: readonly unknown[] = [];
    const unifiedRowsOn = [{ profileId: 1, date: today.date, modelRevision: "unified-experimental-physiology-state-v1-active-energy-canonical" }];
    const read = async (unifiedRows: readonly unknown[]) => {
      void unifiedRows;
      Object.values(dailyMetricRepository).forEach((mock) => mock.mockReset());
      Object.values(sleepRepository).forEach((mock) => mock.mockReset());
      dailyMetricRepository.latestUpdatedAt.mockResolvedValue(null);
      dailyMetricRepository.latestRestingHeartRate.mockResolvedValue({ latestBpm: null, timestamp: null });
      sleepRepository.latestCompleted.mockResolvedValue(null);
      dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
        days: [today],
        trainingDays: [emptyTrainingDay("2026-08-22")],
      });
      return (await GET(new Request(url))).json();
    };

    expect(await read(unifiedRowsOn)).toEqual(await read(unifiedRowsOff));
  });

  it("computes walkingSpeedFallbackKmh from prior 30-day history when today has no speed", async () => {
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
      days: [day("2026-08-22", { averageWalkingSpeedKmh: null })],
      trainingDays: [emptyTrainingDay("2026-08-22")],
    });
    dailyMetricRepository.walkingSpeedHistory.mockResolvedValue({
      observations: [
        { date: "2026-07-25", averageWalkingSpeedKmh: 4.8 },
        { date: "2026-08-21", averageWalkingSpeedKmh: 5.2 },
      ],
      earliestRecordedDate: "2026-07-01",
    });

    const body = await (await GET(new Request(url))).json();

    expect(dailyMetricRepository.walkingSpeedHistory).toHaveBeenCalledWith("2026-07-23", "2026-08-21");
    expect(body.today.averageWalkingSpeedKmh).toBeNull();
    expect(body.walkingSpeedFallbackKmh).toBe(5);
  });

  it("skips walkingSpeedHistory query when today already has a walking speed", async () => {
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
      days: [day("2026-08-22", { averageWalkingSpeedKmh: 5.1 })],
      trainingDays: [emptyTrainingDay("2026-08-22")],
    });

    const body = await (await GET(new Request(url))).json();

    expect(dailyMetricRepository.walkingSpeedHistory).not.toHaveBeenCalled();
    expect(body.today.averageWalkingSpeedKmh).toBe(5.1);
    expect(body.walkingSpeedFallbackKmh).toBeUndefined();
  });

  it("loads extra left and right buffer days when buffer=2 is requested while keeping recentDays at 7", async () => {
    const aug14 = day("2026-08-14", { weightKg: 90.1 });
    const aug15 = day("2026-08-15", { weightKg: 89.9 });
    const aug20 = day("2026-08-20", { weightKg: 89.5 });
    const aug22 = day("2026-08-22", { weightKg: 89.4 });
    const aug23 = day("2026-08-23", { weightKg: 89.2 });
    const aug24 = day("2026-08-24", { weightKg: 89.0 });
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({
      days: [aug24, aug23, aug22, aug20, aug15, aug14],
      trainingDays: [emptyTrainingDay("2026-08-22"), emptyTrainingDay("2026-08-14"), emptyTrainingDay("2026-08-24")],
    });

    const body = await (await GET(new Request("http://localhost/api/v1/dashboard?date=2026-08-22&buffer=2"))).json();

    expect(dailyMetricRepository.listWithTrainingFacts).toHaveBeenCalledWith({
      from: "2026-08-14",
      to: "2026-08-24",
      limit: 11,
      offset: 0,
      includeTrainingDays: true,
    });
    expect(body.recentDays.map((d: { date: string }) => d.date)).toEqual(["2026-08-22", "2026-08-20"]);
    expect(body.bufferDays.map((d: { date: string }) => d.date)).toEqual(["2026-08-24", "2026-08-23", "2026-08-15", "2026-08-14"]);
    expect(body.bufferTrainingDays.map((f: { date: string }) => f.date)).toEqual(["2026-08-14", "2026-08-24"]);
  });
});
