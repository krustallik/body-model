import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { readActiveEnergyMassReferencesV1 } from "@/modules/training/session-energy-reader";
import {
  resolveTrainingDayFacts,
  type DiaryFactSource,
  type StrengthSetFactRow,
  type TrainingDayFact,
  type WorkoutFactSource,
} from "./training-day-fact";
import type { StrengthSessionDto } from "@/modules/training/training.types";
import { emptyTrainingDayFact } from "./training-day-fact-empty";
import {
  activeEnergyConvergenceFenceChanged,
  isTrainingRefreshRunning,
  readActiveEnergyConvergenceVisibilityFence,
  readTrainingRefreshVisibilityFence,
  trainingRefreshFenceChanged,
} from "@/modules/training/training-refresh-queue";
import { requireProfileId } from "@/modules/profile/profile-scope";

export type TrainingDayFactRange = { from?: string; to?: string };
export type TrainingDayChartFact = Pick<TrainingDayFact, "date" | "eventCount" | "durationMinutes">;

const DERIVED_TRAINING_ENERGY_FIELDS = [
  "canonicalEnergyResolution",
  "energyShadow",
  "activeEnergyMassReference",
  "estimatorVersion",
] as const;

type SetRow = {
  id: number;
  sessionExerciseId: number;
  completedAt: Date | null;
  reps: number;
  weightKg: Prisma.Decimal | number | null;
  bandNominalResistanceKg: Prisma.Decimal | number | null;
  rir: number | null;
};

function toSetRows(sets: readonly SetRow[], resistanceType?: string | null): StrengthSetFactRow[] {
  return sets.map((set) => ({
    id: set.id,
    sessionExerciseId: set.sessionExerciseId,
    completedAt: set.completedAt?.toISOString() ?? null,
    reps: set.reps,
    weightKg: typeof set.weightKg === "number"
      ? set.weightKg
      : set.weightKg === null
        ? null
        : set.weightKg.toNumber(),
    bandNominalResistanceKg: typeof set.bandNominalResistanceKg === "number"
      ? set.bandNominalResistanceKg
      : set.bandNominalResistanceKg === null
        ? null
        : set.bandNominalResistanceKg.toNumber(),
    rir: set.rir,
    resistanceType: resistanceType ?? null,
  }));
}

function startOfDayMassFor(
  date: string,
  weightsByDate: ReadonlyMap<string, number | null>,
  sortedWeightDates: readonly string[],
): number | null {
  for (let index = sortedWeightDates.length - 1; index >= 0; index -= 1) {
    const candidate = sortedWeightDates[index]!;
    if (candidate >= date) continue;
    const mass = weightsByDate.get(candidate);
    if (mass != null && Number.isFinite(mass) && mass > 0) return mass;
  }
  return null;
}

function workoutSource(
  row: {
    id: number;
    sourceIdentity: string;
    externalId?: string | null;
    type: string;
    startAt: Date;
    endAt: Date;
    modelDate?: string;
    durationMinutes: number | null;
    activeEnergyKcal: number | null;
    hiddenFromHistory: boolean;
    syncProtected?: boolean;
    canonicalEnergyResolution?: { kcal: number | null; source: string; revision: number } | null;
    dailyHealthData?: { date: string; weightKg: number | null; workoutFeedObserved?: boolean | null } | null;
    matchedDiarySession: null | {
      id: number;
      status: string;
      revision: number;
      entryMode: string;
      webStartedAt: Date | null;
      webEndedAt: Date | null;
      program: { name: string } | null;
      exercises: Array<{ resistanceType: string; sets: SetRow[] }>;
      experimentalStrengthEnergyShadow: { result: Prisma.JsonValue; modelRevision: string } | null;
      activeEnergyMassReference?: StrengthSessionDto["activeEnergyMassReference"];
      canonicalEnergyResolution?: { kcal: number | null; source: string; revision: number } | null;
    };
  },
  weightsByDate: ReadonlyMap<string, number | null>,
  sortedWeightDates: readonly string[],
  timeZone: string,
): WorkoutFactSource {
  const exerciseGroups = row.matchedDiarySession === null
    ? []
    : row.matchedDiarySession.exercises.map((exercise) => ({
      resistanceType: exercise.resistanceType,
      sets: toSetRows(exercise.sets, exercise.resistanceType),
    }));
  const sets = exerciseGroups.flatMap((exercise) => exercise.sets);
  const localDate = row.modelDate ?? row.dailyHealthData?.date
    ?? instantToLocalDateTime(row.startAt, timeZone).date;
  const sameDayMassKg = row.dailyHealthData?.weightKg ?? weightsByDate.get(localDate) ?? null;
  const startOfDayMassKg = startOfDayMassFor(localDate, weightsByDate, sortedWeightDates);
  return {
    id: row.id,
    sourceIdentity: row.sourceIdentity,
    externalId: row.externalId ?? null,
    dailyHealthData: row.dailyHealthData ?? null,
    type: row.type,
    startAt: row.startAt,
    endAt: row.endAt,
    modelDate: row.modelDate,
    durationMinutes: row.durationMinutes,
    activeEnergyKcal: row.activeEnergyKcal,
    hiddenFromHistory: row.hiddenFromHistory,
    syncProtected: row.syncProtected,
    canonicalEnergyResolution: row.canonicalEnergyResolution ?? null,
    matchedDiarySession: row.matchedDiarySession === null ? null : {
      id: row.matchedDiarySession.id,
      status: row.matchedDiarySession.status,
      revision: row.matchedDiarySession.revision,
      entryMode: row.matchedDiarySession.entryMode,
      webStartedAt: row.matchedDiarySession.webStartedAt?.toISOString() ?? null,
      webEndedAt: row.matchedDiarySession.webEndedAt?.toISOString() ?? null,
      programName: row.matchedDiarySession.program?.name ?? null,
      loggedSetCount: sets.length,
      energyShadow: row.matchedDiarySession.experimentalStrengthEnergyShadow?.result ?? null,
      activeEnergyMassReference: row.matchedDiarySession.activeEnergyMassReference ?? null,
      sets,
      exercises: exerciseGroups,
      sameDayMassKg,
      startOfDayMassKg,
      estimatorVersion: row.matchedDiarySession.experimentalStrengthEnergyShadow?.modelRevision ?? null,
      canonicalEnergyResolution: row.matchedDiarySession.canonicalEnergyResolution ?? null,
    },
  };
}

function diarySource(
  row: {
    id: number;
    status: string;
    entryMode: string;
    revision: number;
    webStartedAt: Date | null;
    webEndedAt: Date | null;
    modelDate?: string | null;
    program: { name: string } | null;
    exercises: Array<{ resistanceType: string; sets: SetRow[] }>;
    experimentalStrengthEnergyShadow: { result: Prisma.JsonValue; modelRevision: string } | null;
    activeEnergyMassReference?: StrengthSessionDto["activeEnergyMassReference"];
    canonicalEnergyResolution?: { kcal: number | null; source: string; revision: number } | null;
  },
  weightsByDate: ReadonlyMap<string, number | null>,
  sortedWeightDates: readonly string[],
  timeZone: string,
): DiaryFactSource {
  const exerciseGroups = row.exercises.map((exercise) => ({
    resistanceType: exercise.resistanceType,
    sets: toSetRows(exercise.sets, exercise.resistanceType),
  }));
  const sets = exerciseGroups.flatMap((exercise) => exercise.sets);
  const localDate = row.modelDate ?? (row.webStartedAt === null
    ? null
    : instantToLocalDateTime(row.webStartedAt, timeZone).date);
  const sameDayMassKg = localDate === null ? null : weightsByDate.get(localDate) ?? null;
  const startOfDayMassKg = localDate === null
    ? null
    : startOfDayMassFor(localDate, weightsByDate, sortedWeightDates);
  return {
    id: row.id,
    status: row.status,
    entryMode: row.entryMode,
    revision: row.revision,
    webStartedAt: row.webStartedAt,
    webEndedAt: row.webEndedAt,
    modelDate: row.modelDate,
    programName: row.program?.name ?? null,
    loggedSetCount: sets.length,
    energyShadow: row.experimentalStrengthEnergyShadow?.result ?? null,
    activeEnergyMassReference: row.activeEnergyMassReference ?? null,
    sets,
    exercises: exerciseGroups,
    sameDayMassKg,
    startOfDayMassKg,
    estimatorVersion: row.experimentalStrengthEnergyShadow?.modelRevision ?? null,
    canonicalEnergyResolution: row.canonicalEnergyResolution ?? null,
  };
}

export class TrainingDayFactRepository {
  private readonly profileId: number;
  constructor(profileId: number, private readonly client: PrismaClient = prisma) {
    this.profileId = requireProfileId(profileId);
  }

  /** Return event dates without loading exercise, set, or energy-detail payloads. */
  async listDateKeys(range: TrainingDayFactRange = {}): Promise<string[]> {
    const instantRange = {
      ...(range.from ? { gte: new Date(`${addCalendarDays(range.from, -2)}T00:00:00.000Z`) } : {}),
      ...(range.to ? { lt: new Date(`${addCalendarDays(range.to, 3)}T00:00:00.000Z`) } : {}),
    };
    const timeFilter = Object.keys(instantRange).length > 0 ? { startAt: instantRange } : {};
    const diaryTimeFilter = { not: null, ...instantRange };
    const [workouts, diarySessions, episodes] = await Promise.all([
      this.client.workout.findMany({
        where: { profileId: this.profileId, ...timeFilter },
        select: { id: true, sourceIdentity: true, startAt: true, hiddenFromHistory: true, matchedDiarySession: { select: { id: true } } },
        orderBy: { startAt: "asc" },
      }),
      this.client.strengthDiarySession.findMany({
        where: {
          profileId: this.profileId,
          OR: [
            {
              entryMode: "LIVE",
              matchedWorkoutId: null,
              webStartedAt: diaryTimeFilter,
              OR: [
                { status: { in: ["ACTIVE", "COMPLETED"] } },
                { status: "CANCELLED", exercises: { some: { sets: { some: {} } } } },
              ],
            },
            {
              entryMode: "MANUAL_RETROSPECTIVE",
              trainingLocalDate: {
                ...(range.from ? { gte: range.from } : {}),
                ...(range.to ? { lte: range.to } : {}),
              },
            },
          ],
        } satisfies Prisma.StrengthDiarySessionWhereInput,
        select: { entryMode: true, trainingLocalDate: true, webStartedAt: true },
        orderBy: { webStartedAt: "asc" },
      }),
      this.client.modelEpisode.findMany({
        where: { profileId: this.profileId },
        select: { startDate: true, timezone: true, active: true },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
      }),
    ]);

    const canonicalWorkouts = new Map<string, (typeof workouts)[number]>();
    for (const row of workouts) {
      const identity = row.sourceIdentity.trim() || `workout-id:${row.id}`;
      const current = canonicalWorkouts.get(identity);
      if (!current || Number(row.hiddenFromHistory) > Number(current.hiddenFromHistory)
        || (!current.matchedDiarySession && row.matchedDiarySession)) canonicalWorkouts.set(identity, row);
    }
    const dates = new Set<string>();
    for (const row of canonicalWorkouts.values()) {
      const { date } = episodeTimeContextForInstantV1(episodes, row.startAt);
      if ((!range.from || date >= range.from) && (!range.to || date <= range.to)) dates.add(date);
    }
    for (const row of diarySessions) {
      if (row.entryMode === "MANUAL_RETROSPECTIVE" && row.trainingLocalDate !== null) {
        if ((!range.from || row.trainingLocalDate >= range.from) && (!range.to || row.trainingLocalDate <= range.to)) {
          dates.add(row.trainingLocalDate);
        }
        continue;
      }
      if (row.webStartedAt === null) continue;
      const { date } = episodeTimeContextForInstantV1(episodes, row.webStartedAt);
      if ((!range.from || date >= range.from) && (!range.to || date <= range.to)) dates.add(date);
    }
    return [...dates].sort((left, right) => right.localeCompare(left));
  }

  /** Read only the occurrence and duration fields needed by History charts. */
  async listChartFacts(range: TrainingDayFactRange = {}): Promise<TrainingDayChartFact[]> {
    const instantRange = {
      ...(range.from ? { gte: new Date(`${addCalendarDays(range.from, -2)}T00:00:00.000Z`) } : {}),
      ...(range.to ? { lt: new Date(`${addCalendarDays(range.to, 3)}T00:00:00.000Z`) } : {}),
    };
    const timeFilter = Object.keys(instantRange).length > 0 ? { startAt: instantRange } : {};
    const diaryTimeFilter = { not: null, ...instantRange };
    const [workouts, diarySessions, episodes] = await Promise.all([
      this.client.workout.findMany({
        where: { profileId: this.profileId, ...timeFilter },
        select: {
          id: true, sourceIdentity: true, startAt: true, endAt: true,
          durationMinutes: true, hiddenFromHistory: true,
          matchedDiarySession: { select: { id: true } },
        },
        orderBy: { startAt: "asc" },
      }),
      this.client.strengthDiarySession.findMany({
        where: {
          profileId: this.profileId,
          entryMode: "LIVE",
          matchedWorkoutId: null,
          webStartedAt: diaryTimeFilter,
          OR: [
            { status: { in: ["ACTIVE", "COMPLETED"] } },
            { status: "CANCELLED", exercises: { some: { sets: { some: {} } } } },
          ],
        } satisfies Prisma.StrengthDiarySessionWhereInput,
        select: { webStartedAt: true, webEndedAt: true },
        orderBy: { webStartedAt: "asc" },
      }),
      this.client.modelEpisode.findMany({
        where: { profileId: this.profileId },
        select: { startDate: true, timezone: true, active: true },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
      }),
    ]);

    const canonicalWorkouts = new Map<string, (typeof workouts)[number]>();
    for (const row of workouts) {
      const identity = row.sourceIdentity.trim() || `workout-id:${row.id}`;
      const current = canonicalWorkouts.get(identity);
      if (!current || Number(row.hiddenFromHistory) > Number(current.hiddenFromHistory)
        || (!current.matchedDiarySession && row.matchedDiarySession)) canonicalWorkouts.set(identity, row);
    }

    const durationsByDate = new Map<string, Array<number | null>>();
    const hiddenCountsByDate = new Map<string, number>();
    for (const row of canonicalWorkouts.values()) {
      const { date } = episodeTimeContextForInstantV1(episodes, row.startAt);
      if ((range.from && date < range.from) || (range.to && date > range.to)) continue;
      if (row.hiddenFromHistory) {
        hiddenCountsByDate.set(date, (hiddenCountsByDate.get(date) ?? 0) + 1);
        continue;
      }
      const duration = typeof row.durationMinutes === "number" && Number.isFinite(row.durationMinutes) && row.durationMinutes > 0
        ? row.durationMinutes
        : row.endAt !== null && row.endAt > row.startAt
          ? (row.endAt.getTime() - row.startAt.getTime()) / 60_000
          : null;
      durationsByDate.set(date, [...(durationsByDate.get(date) ?? []), duration]);
    }
    for (const row of diarySessions) {
      if (row.webStartedAt === null) continue;
      const { date } = episodeTimeContextForInstantV1(episodes, row.webStartedAt);
      if ((range.from && date < range.from) || (range.to && date > range.to)) continue;
      const duration = row.webEndedAt !== null && row.webEndedAt > row.webStartedAt
        ? (row.webEndedAt.getTime() - row.webStartedAt.getTime()) / 60_000
        : null;
      durationsByDate.set(date, [...(durationsByDate.get(date) ?? []), duration]);
    }

    const dates = new Set([...durationsByDate.keys(), ...hiddenCountsByDate.keys()]);
    return [...dates].sort((left, right) => left.localeCompare(right)).map((date) => {
      const durations = durationsByDate.get(date) ?? [];
      const hiddenCount = hiddenCountsByDate.get(date) ?? 0;
      const eventCount = durations.length + hiddenCount;
      return {
        date,
        eventCount,
        durationMinutes: eventCount === 0 ? 0
          : hiddenCount > 0 || durations.some((duration) => duration === null)
            ? null
            : durations.reduce<number>((sum, duration) => sum + (duration ?? 0), 0),
      };
    });
  }

  async list(range: TrainingDayFactRange = {}): Promise<TrainingDayFact[]> {
    const trainingFence = await readTrainingRefreshVisibilityFence(this.client, this.profileId);
    const convergenceFence = await readActiveEnergyConvergenceVisibilityFence(this.client, this.profileId);
    // Episode timezone can differ from the browser/default timezone. Query a
    // UTC envelope wide enough to include every event whose episode-local
    // date may fall in the requested date-only range, then filter by that
    // authoritative model date after loading the episode map.
    const instantRange = {
      ...(range.from ? { gte: new Date(`${addCalendarDays(range.from, -2)}T00:00:00.000Z`) } : {}),
      ...(range.to ? { lt: new Date(`${addCalendarDays(range.to, 3)}T00:00:00.000Z`) } : {}),
    };
    const timeFilter = Object.keys(instantRange).length > 0 ? { startAt: instantRange } : {};
    const diaryTimeFilter = {
      not: null,
      ...instantRange,
    };
    const dateOnlyFilter = {
      ...(range.from ? { gte: range.from } : {}),
      ...(range.to ? { lte: range.to } : {}),
    };
    const readClient = this.client as unknown as {
      workout?: { findMany?: unknown };
      strengthDiarySession?: { findMany?: unknown };
      dailyHealthData?: { findMany?: unknown };
      modelEpisode?: { findMany?: unknown };
    };

    const [workouts, diarySessions] = await Promise.all([
      readClient.workout?.findMany ? this.client.workout.findMany({
        where: { profileId: this.profileId, ...timeFilter },
        select: {
          id: true,
          sourceIdentity: true,
          externalId: true,
          type: true,
          startAt: true,
          endAt: true,
          durationMinutes: true,
          activeEnergyKcal: true,
          hiddenFromHistory: true,
          syncProtected: true,
          dailyHealthData: { select: { date: true, weightKg: true, workoutFeedObserved: true } },
          matchedDiarySession: {
            select: {
              id: true,
              status: true,
              revision: true,
              entryMode: true,
              webStartedAt: true,
              webEndedAt: true,
              program: { select: { name: true } },
              exercises: {
                select: {
                  resistanceType: true,
                  sets: {
                    select: {
                      id: true,
                      sessionExerciseId: true,
                      completedAt: true,
                      reps: true,
                      weightKg: true,
                      bandNominalResistanceKg: true,
                      rir: true,
                    },
                  },
                },
              },
              experimentalStrengthEnergyShadow: { select: { result: true, modelRevision: true } },
            },
          },
        },
        orderBy: { startAt: "asc" },
      }) : Promise.resolve([]),
      readClient.strengthDiarySession?.findMany ? this.client.strengthDiarySession.findMany({
        where: {
          profileId: this.profileId,
          OR: [
            {
              entryMode: "LIVE",
              matchedWorkoutId: null,
              webStartedAt: diaryTimeFilter,
              OR: [
                { status: { in: ["ACTIVE", "COMPLETED"] } },
                { status: "CANCELLED", exercises: { some: { sets: { some: {} } } } },
              ],
            },
            { entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: dateOnlyFilter },
          ],
        } satisfies Prisma.StrengthDiarySessionWhereInput,
        select: {
          id: true,
          status: true,
          entryMode: true,
          trainingLocalDate: true,
          revision: true,
          webStartedAt: true,
          webEndedAt: true,
          program: { select: { name: true } },
          exercises: {
            select: {
              resistanceType: true,
              sets: {
                select: {
                  id: true,
                  sessionExerciseId: true,
                  completedAt: true,
                  reps: true,
                  weightKg: true,
                  bandNominalResistanceKg: true,
                  rir: true,
                },
              },
            },
          },
          experimentalStrengthEnergyShadow: { select: { result: true, modelRevision: true } },
        },
        orderBy: { webStartedAt: "asc" },
      }) : Promise.resolve([]),
    ]);

    const episodes = readClient.modelEpisode?.findMany
      ? await this.client.modelEpisode.findMany({
        where: { profileId: this.profileId },
        select: { id: true, startDate: true, timezone: true, active: true },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
      })
      : [];

    const energyAliases = workouts.length + diarySessions.length === 0 ? [] : await this.client.activeEnergyEventAlias.findMany({
      where: {
        profileId: this.profileId,
        OR: [
          ...(workouts.length === 0 ? [] : [{ sourceType: "workout", sourceId: { in: workouts.map((row) => String(row.id)) } }]),
          ...(diarySessions.length === 0 ? [] : [{ sourceType: "strength-session", sourceId: { in: diarySessions.map((row) => String(row.id)) } }]),
        ],
      },
      select: {
        sourceType: true, sourceId: true,
        event: { select: { currentKcal: true, currentSource: true, resolutionRevision: true, isStale: true } },
      },
    });
    const activeEnergyByAlias = new Map(energyAliases.map((row) => [`${row.sourceType}:${row.sourceId}`, {
      kcal: row.event.isStale ? null : row.event.currentKcal,
      source: row.event.isStale ? "unavailable" : row.event.currentSource ?? "unavailable",
      revision: row.event.resolutionRevision,
    }]));

    const workoutModelDates = new Map<number, { date: string; timeZone: string }>();
    const diaryModelDates = new Map<number, { date: string; timeZone: string }>();
    const dates = new Set<string>();
    for (const row of workouts) {
      const context = episodeTimeContextForInstantV1(episodes, row.startAt);
      workoutModelDates.set(row.id, { date: context.date, timeZone: context.timeZone });
      dates.add(context.date);
    }
    for (const row of diarySessions) {
      if (row.entryMode === "MANUAL_RETROSPECTIVE" && row.trainingLocalDate) {
        diaryModelDates.set(row.id, { date: row.trainingLocalDate, timeZone: DEFAULT_TIME_ZONE });
        dates.add(row.trainingLocalDate);
        continue;
      }
      if (row.webStartedAt === null) continue;
      const context = episodeTimeContextForInstantV1(episodes, row.webStartedAt);
      diaryModelDates.set(row.id, { date: context.date, timeZone: context.timeZone });
      dates.add(context.date);
    }
    const sortedDates = [...dates].sort();
    const earliest = sortedDates[0];
    const weightRows = readClient.dailyHealthData?.findMany && earliest !== undefined
      ? await this.client.dailyHealthData.findMany({
        where: {
          profileId: this.profileId,
          weightKg: { not: null },
          OR: [
            { date: { in: sortedDates } },
            { date: { lt: earliest } },
          ],
        },
        select: { date: true, weightKg: true },
        orderBy: { date: "asc" },
      })
      : [];
    const weightsByDate = new Map<string, number | null>();
    for (const row of weightRows) weightsByDate.set(row.date, row.weightKg);
    // Ensure same-day rows without a prior weight lookup still see their own scale mass.
    for (const row of workouts) {
      if (row.dailyHealthData && !weightsByDate.has(row.dailyHealthData.date)) {
        weightsByDate.set(row.dailyHealthData.date, row.dailyHealthData.weightKg);
      }
    }
    const sortedWeightDates = [...weightsByDate.keys()].sort();

    const allSessionIds = [
      ...diarySessions.map((row) => row.id),
      ...workouts.flatMap((row) => row.matchedDiarySession ? [row.matchedDiarySession.id] : []),
    ];
    const massReferences = await readActiveEnergyMassReferencesV1(this.client, {
      sessionIds: allSessionIds,
      profileId: this.profileId,
    });

    const facts = resolveTrainingDayFacts({
      workouts: workouts.map((row) => workoutSource(
        {
          ...(row as Parameters<typeof workoutSource>[0]),
          modelDate: workoutModelDates.get(row.id)?.date,
          canonicalEnergyResolution: activeEnergyByAlias.get(`workout:${row.id}`) ?? null,
          matchedDiarySession: row.matchedDiarySession === null ? null : {
            ...row.matchedDiarySession,
            activeEnergyMassReference: massReferences.get(row.matchedDiarySession.id) ?? null,
            canonicalEnergyResolution: activeEnergyByAlias.get(`strength-session:${row.matchedDiarySession.id}`) ?? null,
          },
        },
        weightsByDate,
        sortedWeightDates,
        workoutModelDates.get(row.id)?.timeZone ?? DEFAULT_TIME_ZONE,
      )),
      diarySessions: diarySessions.map((row) => diarySource(
        {
          ...(row as Parameters<typeof diarySource>[0]),
          modelDate: diaryModelDates.get(row.id)?.date ?? null,
          activeEnergyMassReference: row.entryMode === "MANUAL_RETROSPECTIVE" ? null : massReferences.get(row.id) ?? null,
          canonicalEnergyResolution: row.entryMode === "MANUAL_RETROSPECTIVE"
            ? null : activeEnergyByAlias.get(`strength-session:${row.id}`) ?? null,
        },
        weightsByDate,
        sortedWeightDates,
        diaryModelDates.get(row.id)?.timeZone ?? DEFAULT_TIME_ZONE,
      )),
    });
    const visibleFacts = facts.filter(({ date }) => (!range.from || date >= range.from) && (!range.to || date <= range.to));
    const refreshPending = convergenceFence?.active === true
      || isTrainingRefreshRunning(trainingFence)
      || await trainingRefreshFenceChanged(this.client, this.profileId, trainingFence)
      || await activeEnergyConvergenceFenceChanged(this.client, this.profileId, convergenceFence);
    if (!refreshPending) return visibleFacts;
    return visibleFacts.map((fact) => ({
      ...fact,
      events: fact.events.map((event) => {
        const masked = { ...event, activeEnergyKcal: null, energySource: "unavailable" as const };
        const extensible = masked as typeof masked & Record<string, unknown>;
        for (const field of DERIVED_TRAINING_ENERGY_FIELDS) delete extensible[field];
        return masked;
      }),
    }));
  }

  async forDate(date: string): Promise<TrainingDayFact> {
    return (await this.list({ from: date, to: date }))[0] ?? emptyTrainingDayFact(date);
  }
}
