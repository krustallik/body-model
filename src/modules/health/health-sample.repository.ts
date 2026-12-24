import type { Prisma } from "@prisma/client";
import { offsetMinutesFromIso } from "@/modules/health/sleep-summary";
import { rowsNotStored } from "./health-sync-unchanged";
import type { HealthDayInput, HealthMetricSampleInput } from "./health.types";

export const APPLE_HEALTH_SHORTCUT_SOURCE = "apple-health-shortcut" as const;

type Beat = { timestamp: Date; bpm: number };

const beatKey = ({ timestamp, bpm }: Beat) => `${timestamp.getTime()}|${bpm}`;

function timeRange(times: readonly Date[]): { gte: Date; lte: Date } {
  const milliseconds = times.map((time) => time.getTime());
  return {
    gte: new Date(milliseconds.reduce((left, right) => Math.min(left, right))),
    lte: new Date(milliseconds.reduce((left, right) => Math.max(left, right))),
  };
}

function beatRows(
  profileId: number,
  dailyHealthDataId: number,
  dayDate: string,
  timestamps: readonly string[],
  bpm: readonly number[],
) {
  return timestamps.map((timestamp, index) => ({
    profileId,
    dailyHealthDataId: timestamp.slice(0, 10) === dayDate ? dailyHealthDataId : null,
    date: timestamp.slice(0, 10),
    timestamp: new Date(timestamp),
    bpm: bpm[index]!,
    source: "shortcut",
  }));
}

export async function persistMetricSamples(
  transaction: Prisma.TransactionClient,
  profileId: number,
  dailyHealthDataId: number,
  dayDate: string,
  samples: readonly HealthMetricSampleInput[],
): Promise<void> {
  // A corrected series can repeat a metric/timestamp in one payload. Keep its
  // final occurrence before issuing upserts, so the outcome is deterministic.
  const rowsByIdentity = new Map<string, {
    profileId: number;
    dailyHealthDataId: number;
    date: string;
    metric: HealthMetricSampleInput["metric"];
    source: typeof APPLE_HEALTH_SHORTCUT_SOURCE;
    timestamp: Date;
    value: number;
  }>();
  for (const sample of samples) {
    if (sample.date !== dayDate) continue;
    const timestamp = new Date(sample.timestamp);
    rowsByIdentity.set(`${sample.metric}|${timestamp.toISOString()}`, {
      profileId,
      dailyHealthDataId,
      date: sample.date,
      metric: sample.metric,
      source: APPLE_HEALTH_SHORTCUT_SOURCE,
      timestamp,
      value: sample.value,
    });
  }
  const received = [...rowsByIdentity.values()];
  if (received.length === 0) return;
  const stored = await transaction.healthMetricSample.findMany({
    where: { profileId, timestamp: timeRange(received.map(({ timestamp }) => timestamp)) },
    select: { dailyHealthDataId: true, date: true, metric: true, source: true, timestamp: true, value: true },
  });
  const rows = rowsNotStored(received, stored, (row) => [
    row.metric, row.timestamp.getTime(), row.dailyHealthDataId, row.date, row.source, Number(row.value),
  ].join("|"));
  await Promise.all(rows.map((row) => transaction.healthMetricSample.upsert({
    where: { profileId_metric_timestamp: { profileId, metric: row.metric, timestamp: row.timestamp } },
    create: row,
    update: {
      dailyHealthDataId: row.dailyHealthDataId,
      date: row.date,
      source: row.source,
      value: row.value,
    },
  })));
}

/** Stores the beats that are not stored yet and returns them. Every packet repeats the whole series. */
export async function persistHeartRateSamples(
  transaction: Prisma.TransactionClient,
  profileId: number,
  dailyHealthDataId: number,
  dayDate: string,
  series: HealthDayInput["bpm"],
): Promise<Array<{ timestamp: Date; date: string }>> {
  if (!series || series.timestamps.length === 0) return [];
  const received = beatRows(profileId, dailyHealthDataId, dayDate, series.timestamps, series.bpm);
  const stored = await transaction.heartRateSample.findMany({
    where: { profileId, timestamp: timeRange(received.map(({ timestamp }) => timestamp)) },
    select: { timestamp: true, bpm: true },
  });
  const rows = rowsNotStored(received, stored, beatKey);
  return rows.length === 0 ? [] : transaction.heartRateSample.createManyAndReturn({
    data: rows, skipDuplicates: true, select: { timestamp: true, date: true },
  });
}

export async function persistRestingHeartRateSamples(
  transaction: Prisma.TransactionClient,
  profileId: number,
  dailyHealthDataId: number,
  dayDate: string,
  series: HealthDayInput["bpminpeace"],
): Promise<void> {
  if (!series || series.timestamps.length === 0) return;
  const received = beatRows(profileId, dailyHealthDataId, dayDate, series.timestamps, series.bpminpeace);
  const stored = await transaction.restingHeartRateSample.findMany({
    where: { profileId, timestamp: timeRange(received.map(({ timestamp }) => timestamp)) },
    select: { timestamp: true, bpm: true },
  });
  const rows = rowsNotStored(received, stored, beatKey);
  if (rows.length > 0) await transaction.restingHeartRateSample.createMany({ data: rows, skipDuplicates: true });
}

export async function persistSleepSegments(
  transaction: Prisma.TransactionClient,
  profileId: number,
  segments: HealthDayInput["sleepSegments"],
): Promise<void> {
  if (!segments || segments.length === 0) return;
  const received = segments.map((segment) => ({
    profileId,
    startAt: new Date(segment.startAt),
    endAt: new Date(segment.endAt),
    startOffsetMinutes: offsetMinutesFromIso(segment.startAt),
    endOffsetMinutes: offsetMinutesFromIso(segment.endAt),
    state: segment.state,
    rawState: segment.rawState,
    source: "shortcut",
  }));
  const stored = await transaction.sleepSegment.findMany({
    where: { profileId, startAt: timeRange(received.map(({ startAt }) => startAt)) },
    select: { startAt: true, endAt: true, state: true },
  });
  const rows = rowsNotStored(received, stored, ({ startAt, endAt, state }) => `${startAt.getTime()}|${endAt.getTime()}|${state}`);
  if (rows.length > 0) await transaction.sleepSegment.createMany({ data: rows, skipDuplicates: true });
}
