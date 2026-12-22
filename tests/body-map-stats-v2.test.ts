import { describe, expect, it } from "vitest";
import { fmt, fmtRange, fmtShortDate, formatSetBrief } from "@/components/body-map/body-map-stats-panel-v2";
import { BODY_MAP_GROUP_CATALOG_V2 } from "@/modules/training/body-map-catalog-v2";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import { LEGACY_LOAD_CONFIGS_V1 } from "@/modules/training/load-accounting-v1";
import {
  BODY_MAP_COARSE_GROUPS_V2,
  BODY_MAP_STATS_CONTRACT_V2,
  buildBodyMapStatsV2,
  buildV2HeatmapByGroupId,
  coarseGroupById,
  coarseGroupForV2GroupId,
  computeEffectiveSetLoadV2,
  primaryV2GroupIdForCoarseGroup,
  resolveBodyweightForDateV2,
  v2GroupIdsForCoarseGroup,
  type BodyMapStatsSessionInputV2,
} from "@/modules/training/body-map-stats-v2";

function makeSession(input: {
  id: number;
  date: string;
  entryMode?: string;
  exercises: Array<{
    stableKey?: string | null;
    name: string;
    resistanceType?: string;
    loadAccountingConfigSnapshot?: unknown;
    sets: Array<{
      reps: number;
      weightKg?: number | null;
      bandKg?: number | null;
      rir?: number | null;
      loadAccountingOverride?: unknown;
    }>;
  }>;
}): BodyMapStatsSessionInputV2 {
  const at = new Date(`${input.date}T17:00:00.000Z`);
  return {
    id: input.id,
    entryMode: input.entryMode ?? "LIVE",
    trainingLocalDate: input.entryMode === "MANUAL_RETROSPECTIVE" ? input.date : null,
    effectiveAccountingAt: input.entryMode === "MANUAL_RETROSPECTIVE" ? null : at,
    matchedWorkout: null,
    webStartedAt: at,
    createdAt: at,
    accountingTimeZone: "UTC",
    sessionIntent: "regular",
    sessionLoadAssessment: "NOT_LIGHTER",
    trainingBlockLabel: null,
    trainingWeekNumber: null,
    exercises: input.exercises.map((ex, index) => ({
      id: input.id * 10 + index,
      snapshotExerciseName: ex.name,
      sortOrder: index + 1,
      plannedSets: ex.sets.length,
      plannedRepsMin: 8,
      plannedRepsMax: 12,
      plannedRir: 2,
      resistanceType: ex.resistanceType ?? "EXTERNAL_WEIGHT",
      muscleMappingSnapshot: ex.stableKey ? trainingExerciseMappingSnapshotJsonV1(ex.stableKey) : null,
      loadAccountingConfigSnapshot: ex.loadAccountingConfigSnapshot ?? null,
      sourceExerciseCatalog: { stableKey: ex.stableKey ?? null },
      sets: ex.sets.map((s, setIdx) => ({
        id: input.id * 100 + index * 10 + setIdx,
        setNumber: setIdx + 1,
        reps: s.reps,
        weightKg: s.weightKg ?? null,
        bandNominalResistanceKg: s.bandKg ?? null,
        loadAccountingOverride: s.loadAccountingOverride ?? null,
        rir: s.rir === undefined ? 2 : s.rir,
        restBeforeSeconds: null,
        completedAt: at,
      })),
    })),
  };
}

describe("BODY_MAP_COARSE_GROUPS_V2 mapping & 60-exercise audit", () => {
  it("covers every one of the 20 V2 anatomy groups without overlap", () => {
    const mapped = BODY_MAP_COARSE_GROUPS_V2.flatMap((g) => g.v2GroupIds);
    expect(BODY_MAP_COARSE_GROUPS_V2).toHaveLength(12);
    expect(new Set(mapped).size).toBe(BODY_MAP_GROUP_CATALOG_V2.length);
    for (const v2 of BODY_MAP_GROUP_CATALOG_V2) {
      expect(coarseGroupForV2GroupId(v2.id).v2GroupIds).toContain(v2.id);
    }
    expect(primaryV2GroupIdForCoarseGroup("shoulders")).toBe("deltoids");
    expect(v2GroupIdsForCoarseGroup("shoulders")).toEqual(["deltoids", "rotator_cuff"]);
    expect(coarseGroupById("abs").labelUk).toBe("Прес");
  });

  it("maps every canonical exercise to at least one primary coarse group without stabilizer pollution", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    const sessions = CANONICAL_EXERCISE_IDENTITIES.map((identity, idx) =>
      makeSession({
        id: idx + 1,
        date: "2026-12-10",
        exercises: [{
          stableKey: identity.stableKey,
          name: identity.displayName,
          sets: [{ reps: 10, weightKg: 10 }],
        }],
      }),
    );

    const stats = buildBodyMapStatsV2({
      period: "1m",
      now,
      sessions,
      bodyweightByDate: [{ date: "2026-12-01", weightKg: 80 }],
    });

    // Every single one of the 60 canonical exercises must appear as primary in at least one coarse group
    const primaryKeys = new Set(
      stats.groups.flatMap((g) => g.exercises.filter((e) => e.role === "primary").map((e) => e.stableKey)),
    );
    for (const identity of CANONICAL_EXERCISE_IDENTITIES) {
      expect(primaryKeys.has(identity.stableKey), `missing primary coarse group for ${identity.stableKey}`).toBe(true);
    }

    // Triceps extensions must NOT pollute Shoulders via secondary rotator_cuff
    const shouldersKeys = new Set(stats.groups.find((g) => g.groupId === "shoulders")!.exercises.map((e) => e.stableKey));
    expect(shouldersKeys.has("one_arm_cable_triceps_extension")).toBe(false);
    expect(shouldersKeys.has("lying_ez_bar_triceps_extension_flat_0")).toBe(false);
    expect(shouldersKeys.has("pull_up")).toBe(false);
    expect(shouldersKeys.has("band_assisted_pull_up")).toBe(false);

    // Chest presses & shoulder press must NOT pollute Abs via secondary serratus_anterior
    const absKeys = new Set(stats.groups.find((g) => g.groupId === "abs")!.exercises.map((e) => e.stableKey));
    expect(absKeys.has("flat_dumbbell_bench_press")).toBe(false);
    expect(absKeys.has("incline_dumbbell_press_30deg")).toBe(false);
    expect(absKeys.has("pushup_handles")).toBe(false);
    expect(absKeys.has("seated_dumbbell_press")).toBe(false);
    expect(absKeys.has("dumbbell_crunch")).toBe(true);
    expect(absKeys.has("dumbbell_russian_twist")).toBe(true);

    // Goblet squat must NOT pollute Calves via secondary anterior/lateral lower leg
    const calvesKeys = new Set(stats.groups.find((g) => g.groupId === "calves")!.exercises.map((e) => e.stableKey));
    expect(calvesKeys.has("goblet_squat")).toBe(false);
    expect(calvesKeys.has("single_leg_standing_calf_raise")).toBe(true);
    expect(calvesKeys.has("seated_calf_raise")).toBe(true);
  });
});

describe("computeEffectiveSetLoadV2 & bodyweight resolution", () => {
  it("resolves latest bodyweight on or before session date, falling back to earliest after", () => {
    const samples = [
      { date: "2026-11-01", weightKg: 82 },
      { date: "2026-12-01", weightKg: 80 },
      { date: "2026-12-15", weightKg: 79 },
    ];
    expect(resolveBodyweightForDateV2(samples, "2026-12-10")).toBe(80);
    expect(resolveBodyweightForDateV2(samples, "2026-12-15")).toBe(79);
    expect(resolveBodyweightForDateV2(samples, "2026-10-15")).toBe(82);
    expect(resolveBodyweightForDateV2([], "2026-12-15")).toBeNull();
  });

  it("computes barbell (x1), dumbbell pair (x2), unilateral dumbbell (x2), and zero external weight accurately", () => {
    // Barbell complete setup (1x)
    expect(computeEffectiveSetLoadV2({
      stableKey: "romanian_deadlift",
      resistanceType: "EXTERNAL_WEIGHT",
      bodyweightKg: 80,
      set: { reps: 10, weightKg: 70, bandNominalResistanceKg: null },
    })).toEqual({ weightKg: 70, tonnageKg: 700, displayReps: 10, tonnageReps: 10 });

    // Dumbbell pair (per-implement weight, 2 sides)
    expect(computeEffectiveSetLoadV2({
      stableKey: "incline_dumbbell_press_30deg",
      resistanceType: "EXTERNAL_WEIGHT",
      bodyweightKg: 80,
      set: { reps: 10, weightKg: 20, bandNominalResistanceKg: null },
    })).toEqual({ weightKg: 20, tonnageKg: 400, displayReps: 10, tonnageReps: 20 });

    // Unilateral single dumbbell (2 sides)
    expect(computeEffectiveSetLoadV2({
      stableKey: "one_arm_concentration_curl",
      resistanceType: "EXTERNAL_WEIGHT",
      bodyweightKg: 80,
      set: { reps: 12, weightKg: 14, bandNominalResistanceKg: null },
    })).toEqual({ weightKg: 14, tonnageKg: 336, displayReps: 12, tonnageReps: 24 });

    // Zero external load is explicitly allowed and not turned into null
    expect(computeEffectiveSetLoadV2({
      stableKey: "one_arm_lateral_raise",
      resistanceType: "EXTERNAL_WEIGHT",
      bodyweightKg: 80,
      set: { reps: 15, weightKg: 0, bandNominalResistanceKg: null },
    })).toEqual({ weightKg: 0, tonnageKg: 0, displayReps: 15, tonnageReps: 30 });
  });

  it("adds bodyweight + additional load for Bulgarian split squat, lunges, goblet squat, pull-ups, and push-ups", () => {
    // Bulgarian split squat: BW 80 + 16 kg additional, 10 reps/side = 20 reps -> 96 * 20 = 1920 kg
    expect(computeEffectiveSetLoadV2({
      stableKey: "bulgarian_split_squat",
      resistanceType: "BODYWEIGHT",
      bodyweightKg: 80,
      set: { reps: 10, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: 16 } },
    })).toEqual({ weightKg: 96, tonnageKg: 1920, displayReps: 10, tonnageReps: 20 });

    // Bulgarian split squat with 0 additional load -> pure BW (80 kg)
    expect(computeEffectiveSetLoadV2({
      stableKey: "bulgarian_split_squat",
      resistanceType: "BODYWEIGHT",
      bodyweightKg: 80,
      set: { reps: 10, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: 0 } },
    })).toEqual({ weightKg: 80, tonnageKg: 1600, displayReps: 10, tonnageReps: 20 });

    // Legacy EXTERNAL_WEIGHT Bulgarian split squat (2 x 10 kg dumbbells) -> BW 80 + 20 = 100 kg
    expect(computeEffectiveSetLoadV2({
      stableKey: "bulgarian_split_squat",
      resistanceType: "EXTERNAL_WEIGHT",
      configSnapshot: LEGACY_LOAD_CONFIGS_V1.bulgarian_split_squat,
      bodyweightKg: 80,
      set: { reps: 8, weightKg: 10, bandNominalResistanceKg: null },
    })).toEqual({ weightKg: 100, tonnageKg: 1600, displayReps: 8, tonnageReps: 16 });

    // Goblet squat: BW 80 + 20 kg, per-movement (1x) -> 100 * 12 = 1200 kg
    expect(computeEffectiveSetLoadV2({
      stableKey: "goblet_squat",
      resistanceType: "BODYWEIGHT",
      bodyweightKg: 80,
      set: { reps: 12, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: 20 } },
    })).toEqual({ weightKg: 100, tonnageKg: 1200, displayReps: 12, tonnageReps: 12 });

    // Push-ups from handles: 0.65 * 80 = 52 kg + 10 kg vest = 62 kg
    expect(computeEffectiveSetLoadV2({
      stableKey: "pushup_handles",
      resistanceType: "BODYWEIGHT",
      bodyweightKg: 80,
      set: { reps: 15, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: 10 } },
    })).toEqual({ weightKg: 62, tonnageKg: 930, displayReps: 15, tonnageReps: 15 });

    // Missing bodyweight with explicit additional load falls back to additional load (no fabricated BW)
    expect(computeEffectiveSetLoadV2({
      stableKey: "pull_up",
      resistanceType: "BODYWEIGHT",
      bodyweightKg: null,
      set: { reps: 8, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { additionalLoadKg: 10 } },
    })).toEqual({ weightKg: 10, tonnageKg: 80, displayReps: 8, tonnageReps: 8 });
  });

  it("subtracts band assistance for band_assisted_pull_up and never adds assistance as positive weight", () => {
    // Signed v2 override (-15 kg assistance): 80 - 15 = 65 kg effective
    expect(computeEffectiveSetLoadV2({
      stableKey: "band_assisted_pull_up",
      resistanceType: "ASSISTANCE",
      bodyweightKg: 80,
      set: { reps: 8, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -15 } },
    })).toEqual({ weightKg: 65, tonnageKg: 520, displayReps: 8, tonnageReps: 8 });

    // Legacy v1 override (positive magnitude 20 kg): 80 - 20 = 60 kg effective
    expect(computeEffectiveSetLoadV2({
      stableKey: "band_assisted_pull_up",
      resistanceType: "ASSISTANCE",
      bodyweightKg: 80,
      set: { reps: 6, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { assistanceLoadKg: 20 } },
    })).toEqual({ weightKg: 60, tonnageKg: 360, displayReps: 6, tonnageReps: 6 });

    // Zero assistance (0 kg): full bodyweight 80 kg
    expect(computeEffectiveSetLoadV2({
      stableKey: "band_assisted_pull_up",
      resistanceType: "ASSISTANCE",
      bodyweightKg: 80,
      set: { reps: 5, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: 0 } },
    })).toEqual({ weightKg: 80, tonnageKg: 400, displayReps: 5, tonnageReps: 5 });

    // Assistance exceeding bodyweight clamps to 0 (never negative weight)
    expect(computeEffectiveSetLoadV2({
      stableKey: "band_assisted_pull_up",
      resistanceType: "ASSISTANCE",
      bodyweightKg: 50,
      set: { reps: 5, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -60 } },
    })).toEqual({ weightKg: 0, tonnageKg: 0, displayReps: 5, tonnageReps: 5 });

    // Without bodyweight reference, assisted pull-up returns null (never positive +15 kg!)
    expect(computeEffectiveSetLoadV2({
      stableKey: "band_assisted_pull_up",
      resistanceType: "ASSISTANCE",
      bodyweightKg: null,
      set: { reps: 8, weightKg: null, bandNominalResistanceKg: null, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -15 } },
    })).toEqual({ weightKg: null, tonnageKg: null, displayReps: 8, tonnageReps: 8 });
  });

  it("handles cable/band resistance including explicit 0 kg and asymmetric reps", () => {
    expect(computeEffectiveSetLoadV2({
      stableKey: "one_arm_cable_triceps_extension",
      resistanceType: "RESISTANCE_BAND",
      bodyweightKg: 80,
      set: { reps: 12, weightKg: null, bandNominalResistanceKg: 15 },
    })).toEqual({ weightKg: 15, tonnageKg: 180, displayReps: 12, tonnageReps: 12 });

    expect(computeEffectiveSetLoadV2({
      stableKey: "one_arm_cable_triceps_extension",
      resistanceType: "RESISTANCE_BAND",
      bodyweightKg: 80,
      set: { reps: 12, weightKg: null, bandNominalResistanceKg: 0 },
    })).toEqual({ weightKg: 0, tonnageKg: 0, displayReps: 12, tonnageReps: 12 });

    expect(computeEffectiveSetLoadV2({
      stableKey: "flat_dumbbell_bench_press",
      resistanceType: "EXTERNAL_WEIGHT",
      bodyweightKg: 80,
      set: { reps: 10, weightKg: 20, bandNominalResistanceKg: null, loadAccountingOverride: { reps: { kind: "asymmetric-per-side", left: 10, right: 8 } } },
    })).toEqual({ weightKg: 20, tonnageKg: 360, displayReps: 18, tonnageReps: 18 });
  });
});

describe("buildBodyMapStatsV2", () => {
  it("computes per-session top sets, dumbbell-pair tonnage, halves medians, RIR, weekly rhythm, and heatmap for 1m", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    const sessions = [
      makeSession({
        id: 1,
        date: "2026-12-01",
        exercises: [{
          stableKey: "flat_dumbbell_bench_press",
          name: "Dumbbell bench press",
          sets: [
            { reps: 10, weightKg: 30, rir: 3 },
            { reps: 8, weightKg: 35, rir: 1 },
            { reps: 6, weightKg: 35, rir: 0 },
          ],
        }],
      }),
      makeSession({
        id: 2,
        date: "2026-12-08",
        exercises: [{
          stableKey: "flat_dumbbell_bench_press",
          name: "Dumbbell bench press",
          sets: [
            { reps: 10, weightKg: 32, rir: 2 },
            { reps: 9, weightKg: 36, rir: 1 },
          ],
        }],
      }),
      makeSession({
        id: 3,
        date: "2026-12-18",
        exercises: [
          {
            stableKey: "flat_dumbbell_bench_press",
            name: "Dumbbell bench press",
            sets: [
              { reps: 10, weightKg: 34, rir: 4 },
              { reps: 8, weightKg: 40, rir: null },
            ],
          },
          {
            stableKey: "flat_dumbbell_bench_press",
            name: "Dumbbell bench press",
            sets: [{ reps: 10, weightKg: 30, rir: 2 }],
          },
        ],
      }),
    ];

    const stats = buildBodyMapStatsV2({ period: "1m", now, sessions });
    expect(stats.contract).toBe(BODY_MAP_STATS_CONTRACT_V2);
    expect(stats.aggregation).toBe("session");
    expect(stats.effectivePeriod).toEqual({ from: "2026-12-01", to: "2026-12-18", spanDays: 18 });
    expect(stats.overview.sessionCount).toBe(3);
    expect(stats.overview.totalSetCount).toBe(8);
    expect(stats.overview.rirDistribution).toEqual({
      rir01: 3,
      rir23: 3,
      rir4Plus: 1,
      unknown: 1,
      totalSets: 8,
      medianRir: 2,
    });
    expect(stats.overview.weeklyRhythm.length).toBeGreaterThanOrEqual(3);

    const chest = stats.groups.find((g) => g.groupId === "chest")!;
    expect(chest.primarySets).toBe(8);
    expect(chest.heatmapIntensity).toBe(1);
    expect(chest.exercises).toHaveLength(1);
    const bench = chest.exercises[0]!;
    expect(bench.bestSet).toEqual({ date: "2026-12-18", weightKg: 40, reps: 8, rir: null });
    // Session 1 top set tie-break: 35x8 beats 35x6
    expect(bench.topSetSeries[0]).toEqual({ date: "2026-12-01", weightKg: 35, reps: 8, rir: 1, sessionCount: 1 });
    // Session 3 merged two blocks of dumbbell pair: (34*10 + 40*8 + 30*10) * 2 = 1920 kg, 3 sets
    expect(bench.volumeSeries[2]).toEqual({ date: "2026-12-18", tonnageKg: 1920, sets: 3, reps: 28, sessionCount: 1 });
    expect(bench.halves.first.sessionCount).toBe(2);
    expect(bench.halves.second.sessionCount).toBe(1);
    expect(bench.halves.second.medianTonnageKg).toBe(1920);

    const heatmap = buildV2HeatmapByGroupId(stats.groups);
    expect(heatmap.chest).toBe(1);
    expect(heatmap.deltoids).toBeGreaterThan(0);
    expect(heatmap.rotator_cuff).toBe(heatmap.deltoids);
  });

  it("uses highest weight of the week on long periods (>45 days) and supports all-time without errors", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    const sessions = [
      makeSession({
        id: 1,
        date: "2026-09-01",
        entryMode: "MANUAL_RETROSPECTIVE",
        exercises: [{
          stableKey: "flat_dumbbell_bench_press",
          name: "Dumbbell bench press",
          sets: [{ reps: 8, weightKg: 30 }],
        }],
      }),
      makeSession({
        id: 2,
        date: "2026-09-03",
        exercises: [{
          stableKey: "flat_dumbbell_bench_press",
          name: "Dumbbell bench press",
          sets: [{ reps: 6, weightKg: 34 }],
        }],
      }),
      makeSession({
        id: 3,
        date: "2026-12-15",
        exercises: [
          {
            stableKey: "flat_dumbbell_bench_press",
            name: "Dumbbell bench press",
            sets: [{ reps: 8, weightKg: 42 }],
          },
          {
            stableKey: "band_assisted_pull_up",
            name: "Assisted pull-up",
            resistanceType: "ASSISTANCE",
            sets: [{ reps: 8, loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -15 } }],
          },
        ],
      }),
    ];

    const stats = buildBodyMapStatsV2({
      period: "all",
      now,
      sessions,
      bodyweightByDate: [{ date: "2026-09-01", weightKg: 80 }],
    });
    expect(stats.aggregation).toBe("week");
    expect(stats.effectivePeriod.from).toBe("2026-09-01");
    expect(stats.effectivePeriod.to).toBe("2026-12-15");

    const chest = stats.groups.find((g) => g.groupId === "chest")!;
    const bench = chest.exercises[0]!;
    // Week of 2026-08-31 had 30x8 and 34x6 -> highest weight of the week is 34x6
    expect(bench.topSetSeries[0]).toEqual({
      date: "2026-08-31",
      weightKg: 34,
      reps: 6,
      rir: 2,
      sessionCount: 2,
    });
    expect(bench.volumeSeries[0]).toMatchObject({ date: "2026-08-31", sessionCount: 2 });

    // Band assisted pull-up: 80 - 15 = 65 kg effective
    const back = stats.groups.find((g) => g.groupId === "back")!;
    const assisted = back.exercises.find((e) => e.stableKey === "band_assisted_pull_up")!;
    expect(assisted.bestSet).toMatchObject({ weightKg: 65, reps: 8 });
  });

  it("gracefully handles 0 sessions or a single session when 6m is requested", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    const empty = buildBodyMapStatsV2({ period: "6m", now, sessions: [] });
    expect(empty.overview.sessionCount).toBe(0);
    expect(empty.overview.sessionsPerWeek).toBeNull();
    expect(empty.overview.sessionSeries).toEqual([]);
    expect(empty.groups.every((g) => g.heatmapIntensity === 0)).toBe(true);

    const single = buildBodyMapStatsV2({
      period: "6m",
      now,
      sessions: [
        makeSession({
          id: 9,
          date: "2026-12-20",
          exercises: [{ stableKey: "flat_dumbbell_bench_press", name: "Press", sets: [{ reps: 10, weightKg: 25 }] }],
        }),
      ],
    });
    expect(single.aggregation).toBe("session");
    expect(single.effectivePeriod).toEqual({ from: "2026-12-20", to: "2026-12-20", spanDays: 1 });
    expect(single.overview.halves.first.sessionCount).toBe(1);
    expect(single.overview.halves.second.sessionCount).toBe(0);
    expect(single.overview.halves.second.medianTonnageKg).toBeNull();
  });

  it("formats numbers, short dates, date ranges, and set briefs cleanly", () => {
    expect(fmt(null, "en-US")).toBe("—");
    expect(fmt(Number.NaN, "en-US")).toBe("—");
    expect(fmt(1250.5, "en-US")).toBe("1,250.5");
    expect(fmtShortDate("2026-12-20", "en-US")).toContain("20");
    expect(fmtRange("2026-12-20", "2026-12-20", "en-US")).toBe(fmtShortDate("2026-12-20", "en-US"));
    expect(fmtRange("2026-12-01", "2026-12-20", "en-US")).toContain("–");
    expect(formatSetBrief({ weightKg: 0, reps: 12 }, "uk-UA", true)).toBe("0 кг × 12");
    expect(formatSetBrief({ weightKg: null, reps: 8 }, "en-US", false)).toBe("8 reps");
  });
});
