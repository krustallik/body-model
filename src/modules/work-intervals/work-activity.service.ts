import { normalizeDailyMeasurements } from "@/modules/days/measurement-policy";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { splitLongDistanceByStepsV1 } from "@/model/activity/distance-by-steps-v1";
import { calculateAge } from "@/model/age";
import { calculateRmr } from "@/model/rmr";
import {
  calculateHybridOccupationalActivity,
  calculateOverlapAwareActivity,
  type OccupationalCategory,
} from "@/model/occupational-activity";
import {
  estimateDailyWorkWalking,
  type CumulativeSnapshot,
} from "@/model/work-interval-reconstruction";

/** The card is a live estimate, so it uses the walking table of the current model. */
const WALKING_BANDS = "v2" as const;

function decimalToNumber(value: Prisma.Decimal | null): number | null {
  return value === null ? null : value.toNumber();
}

export async function estimateWorkActivityForDay(
  input: {
    profileId: number;
    date: string;
    weightKg: number;
    rmrKcalPerDay: number;
    maxGapMinutes?: number;
  },
  client: PrismaClient = prisma,
) {
  const [profilePrefsRow, rawDay, rawSnapshots, intervals, rawActivityIntervals] = await Promise.all([
    client.profile?.findUnique
      ? client.profile.findUnique({ where: { id: input.profileId }, select: { healthSyncPreferences: true } })
      : Promise.resolve(null),
    client.dailyHealthData.findUnique({
      where: { profileId_date: { profileId: input.profileId, date: input.date } },
      select: {
        walkingDistanceKm: true,
        averageWalkingSpeedKmh: true,
      },
    }),
    client.healthSyncSnapshot.findMany({
      where: { profileId: input.profileId, date: input.date },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      select: {
        receivedAt: true,
        syncedAt: true,
        steps: true,
        walkingDistanceKm: true,
      },
    }),
    client.workInterval.findMany({
      where: { profileId: input.profileId, date: input.date },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
      select: { id: true, startAt: true, endAt: true, category: true, breakMinutes: true },
    }),
    client.healthActivityInterval.findMany({
      where: {
        profileId: input.profileId,
        date: input.date,
        metric: { in: ["steps", "walking-distance-km"] },
      },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
      select: { metric: true, startAt: true, endAt: true, value: true },
    }),
  ]);

  const prefs = resolveHealthSyncPreferences(profilePrefsRow?.healthSyncPreferences);
  const useWalkingDistance = prefs.stepsTracking && prefs.walkingDistance;
  const useWalkingSpeed = prefs.stepsTracking && prefs.walkingSpeedSync;
  const day = rawDay ? normalizeDailyMeasurements(rawDay) : null;
  const snapshots = useWalkingDistance ? rawSnapshots.map(normalizeDailyMeasurements) : [];
  const cumulativeSnapshots: CumulativeSnapshot[] = snapshots.map((snapshot) => ({
    timestamp: snapshot.syncedAt ?? snapshot.receivedAt,
    steps: snapshot.steps,
    walkingDistanceKm: decimalToNumber(snapshot.walkingDistanceKm),
  }));
  const timedValues = (metric: string) => rawActivityIntervals
    .filter((interval) => interval.metric === metric)
    .map((interval) => ({ startAt: interval.startAt, endAt: interval.endAt, value: interval.value.toNumber() }));
  const toActivitySample = (sample: { startAt: Date; endAt: Date; value: number }) => ({
    startTime: sample.startAt,
    endTime: sample.endAt,
    value: sample.value,
  });
  const timedSteps = prefs.stepsTracking ? timedValues("steps") : [];
  const activityIntervals = {
    steps: timedSteps.map(toActivitySample),
    walkingDistanceKm: useWalkingDistance
      ? splitLongDistanceByStepsV1({ distance: timedValues("walking-distance-km"), steps: timedSteps })
        .samples.map(toActivitySample)
      : [],
  };
  const effectiveWalkingDistanceKm = useWalkingDistance ? decimalToNumber(day?.walkingDistanceKm ?? null) : null;
  const effectiveWalkingSpeedKmh = useWalkingSpeed ? decimalToNumber(day?.averageWalkingSpeedKmh ?? null) : null;
  const walking = estimateDailyWorkWalking({
    snapshots: cumulativeSnapshots,
    activityIntervals,
    intervals: intervals.map((interval) => ({
      id: interval.id,
      startTime: interval.startAt,
      endTime: interval.endAt,
    })),
    dailyWalkingDistanceKm: effectiveWalkingDistanceKm,
    maxGapMinutes: input.maxGapMinutes,
  });
  const occupationalIntervals = intervals.map((interval) => {
    const durationHours = (interval.endAt.getTime() - interval.startAt.getTime()) / 3_600_000;
    const workWalkingDistanceKm = walking.intervals.find(({ intervalId }) => (
      intervalId === interval.id
    ))?.estimatedWalkingDistanceKm.value ?? null;
    const estimate = calculateHybridOccupationalActivity({
      category: interval.category as OccupationalCategory,
      durationHours,
      breakDurationHours: interval.breakMinutes === null ? null : interval.breakMinutes / 60,
      workWalkingDistanceKm,
      walkingSpeedKmh: effectiveWalkingSpeedKmh,
      weightKg: input.weightKg,
      rmrKcalPerDay: input.rmrKcalPerDay,
      walkingBands: WALKING_BANDS,
    });
    return {
      id: interval.id,
      ...estimate,
      clockDurationMinutes: estimate.durationHours * 60,
      breakMinutes: interval.breakMinutes,
      activeWorkMinutes: estimate.activeWorkDurationHours * 60,
      walkingMinutes: estimate.walkingDurationHours === null
        ? null
        : estimate.walkingDurationHours * 60,
      residualWorkMinutes: estimate.residualDurationHours === null
        ? null
        : estimate.residualDurationHours * 60,
    };
  });
  const occupationalActivityKcal = occupationalIntervals.reduce(
    (sum, interval) => sum + interval.activityKcal,
    0,
  );
  const activity = calculateOverlapAwareActivity({
    occupationalActivityKcal,
    outsideWorkWalkingDistanceKm: walking.outsideWorkWalkingDistanceKm,
    dailyAverageWalkingSpeedKmh: effectiveWalkingSpeedKmh,
    weightKg: input.weightKg,
    rmrKcalPerDay: input.rmrKcalPerDay,
    walkingBands: WALKING_BANDS,
  });
  return {
    date: input.date,
    snapshotTimestampPolicy: "syncedAt-or-receivedAt" as const,
    walking,
    occupationalIntervals,
    activity,
  };
}

export async function getWorkActivityDiagnosticsForDay(
  date: string,
  profileId: number,
  client: PrismaClient = prisma,
) {
  const [profile, day] = await Promise.all([
    client.profile.findUnique({
      where: { id: profileId },
      select: { sex: true, dateOfBirth: true, heightCm: true },
    }),
    client.dailyHealthData.findUnique({
      where: { profileId_date: { profileId, date } },
      select: { weightKg: true },
    }),
  ]);
  const fallbackWeightRow = (!day?.weightKg && client.dailyHealthData.findFirst)
    ? await client.dailyHealthData.findFirst({
      where: { profileId, date: { lte: date }, weightKg: { not: null, gt: 0 } },
      orderBy: { date: "desc" },
      select: { weightKg: true },
    })
    : null;
  const resolvedWeightKg = day?.weightKg && day.weightKg > 0 ? day.weightKg : fallbackWeightRow?.weightKg ?? null;
  if (!profile || profile.dateOfBirth === null || profile.heightCm === null
      || resolvedWeightKg === null || resolvedWeightKg <= 0) {
    return {
      date,
      diagnostics: null,
      unavailableReason: "profile-physiology-or-weight-missing" as const,
    };
  }
  const ageYears = calculateAge(profile.dateOfBirth.toISOString().slice(0, 10), date);
  const rmrKcalPerDay = calculateRmr({
    sex: profile.sex as "male" | "female",
    weightKg: resolvedWeightKg,
    heightCm: profile.heightCm.toNumber(),
    ageYears,
  });
  return {
    date,
    diagnostics: await estimateWorkActivityForDay({
      profileId,
      date,
      weightKg: resolvedWeightKg,
      rmrKcalPerDay,
    }, client),
    unavailableReason: null,
  };
}

export type WorkActivityDiagnosticsDto = Awaited<ReturnType<typeof estimateWorkActivityForDay>>;
export type WorkActivityResponseDto = Awaited<ReturnType<typeof getWorkActivityDiagnosticsForDay>>;
