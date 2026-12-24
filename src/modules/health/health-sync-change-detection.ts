import type { Prisma } from "@prisma/client";
import { localDateTimeToInstant } from "@/model/time-zone";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";

type SnapshotCounters = { steps: number | null; walkingDistanceKm: number | null };

/**
 * Whether a newly received snapshot can change a model result for its own date.
 *
 * Snapshots are stored for every sync, so receiving one is not a change by
 * itself. Two of its values reach the model:
 * - weight: the filter uses the latest non-null weight known per date, so the
 *   same weight received again changes nothing;
 * - cumulative steps and distance: they are interpolated between receipt times,
 *   so equal counters change nothing only when an equal reading already closes
 *   the calendar day. Until then a repeated reading still adds coverage.
 *
 * Stepper workouts bracketed by snapshots are compared separately by the caller.
 */
export function snapshotChangesModelInputs(input: {
  date: string;
  timezone: string;
  next: SnapshotCounters & { weightKg: number | null };
  previous: (SnapshotCounters & { timestamp: Date }) | null;
  previousWeightKg: number | null;
}): boolean {
  if (input.next.weightKg !== null && input.next.weightKg !== input.previousWeightKg) return true;
  if (input.next.steps === null && input.next.walkingDistanceKm === null) return false;
  if (input.previous === null
      || input.previous.steps !== input.next.steps
      || input.previous.walkingDistanceKm !== input.next.walkingDistanceKm) return true;
  const dayEnd = localDateTimeToInstant(addCalendarDays(input.date, 1), "00:00", input.timezone);
  return input.previous.timestamp < dayEnd;
}

/**
 * Dates whose model result can depend on these heart-rate samples. The model
 * reads heart rate only inside workouts and completed strength sessions, so a
 * sample outside them has no date here. One packet carries the whole
 * heart-rate series, so these dates can differ from the day being stored.
 */
export async function listDatesDependingOnHeartRateSamples(
  client: Prisma.TransactionClient,
  profileId: number,
  samples: readonly { timestamp: Date; date: string }[],
): Promise<{ modelDates: string[]; sourceDates: string[] }> {
  if (samples.length === 0) return { modelDates: [], sourceDates: [] };
  const times = samples.map(({ timestamp }) => timestamp.getTime());
  const first = new Date(times.reduce((left, right) => Math.min(left, right)));
  const last = new Date(times.reduce((left, right) => Math.max(left, right)));
  const [workouts, sessions, episodes] = await Promise.all([
    client.workout.findMany({
      where: { profileId, startAt: { lte: last }, endAt: { gte: first } },
      select: { startAt: true, endAt: true, dailyHealthData: { select: { date: true } } },
    }),
    client.strengthDiarySession.findMany({
      where: {
        profileId, status: "COMPLETED", matchedWorkoutId: null,
        webStartedAt: { lte: last }, webEndedAt: { gte: first },
      },
      select: { webStartedAt: true, webEndedAt: true },
    }),
    client.modelEpisode.findMany({
      where: { profileId },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
      select: { startDate: true, timezone: true, active: true },
    }),
  ]);
  const intervals: Array<{ startAt: Date; endAt: Date; storedDate: string | null }> = [
    ...workouts.map(({ startAt, endAt, dailyHealthData }) => ({ startAt, endAt, storedDate: dailyHealthData.date })),
    ...sessions.flatMap(({ webStartedAt, webEndedAt }) => webStartedAt === null || webEndedAt === null
      ? [] : [{ startAt: webStartedAt, endAt: webEndedAt, storedDate: null }]),
  ];
  const modelDates = new Set<string>();
  const sourceDates = new Set<string>();
  for (const { startAt, endAt, storedDate } of intervals) {
    const inside = samples.filter(({ timestamp }) => timestamp >= startAt && timestamp <= endAt);
    if (inside.length === 0) continue;
    modelDates.add(episodeTimeContextForInstantV1(episodes, startAt).date);
    if (storedDate !== null) modelDates.add(storedDate);
    for (const { date } of inside) sourceDates.add(date);
  }
  return { modelDates: [...modelDates].sort(), sourceDates: [...sourceDates].sort() };
}
