import { selectedHealthSyncStepSnapshotBracketV7, type HealthSyncStepSnapshotV7 } from "@/model/activity/workout-stepper-v7";

/**
 * The phone sends the last days again with every packet. These checks find what
 * is already stored, so a repeated packet does not write it a second time.
 */

/** Rows whose key is not stored yet, without repeats inside the packet itself. */
export function rowsNotStored<TRow, TStored>(
  rows: readonly TRow[],
  stored: readonly TStored[],
  rowKey: (row: TRow | TStored) => string,
): TRow[] {
  const known = new Set<string>(stored.map(rowKey));
  return rows.filter((row) => {
    const key = rowKey(row);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
}

type RepeatedPayload = { sameAsSnapshotId: number };

/** A snapshot whose packet repeats an earlier one for the same day keeps a reference to it instead of a copy. */
export function repeatedSnapshotPayload(snapshotId: number): RepeatedPayload {
  return { sameAsSnapshotId: snapshotId };
}

export function repeatedSnapshotId(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const entries = Object.entries(payload);
  const [first] = entries;
  return entries.length === 1 && first![0] === "sameAsSnapshotId" && Number.isSafeInteger(first![1]) ? first![1] as number : null;
}

type Bracketed = { startAt: Date; endAt: Date };

/**
 * Workouts whose nearest step readings before the start or after the end change
 * once `added` is stored. Only a workout next to the new reading can change, so
 * the exact selection runs on those workouts and on the readings around it.
 */
export function workoutsWithNewStepBracket<TWorkout extends Bracketed>(
  workouts: readonly TWorkout[],
  stored: readonly HealthSyncStepSnapshotV7[],
  /** The stored readings together with the new one, in selection order. */
  withAdded: readonly HealthSyncStepSnapshotV7[],
  added: HealthSyncStepSnapshotV7,
): TWorkout[] {
  if (workouts.length === 0) return [];
  const timeOf = (snapshot: HealthSyncStepSnapshotV7) => Date.parse(snapshot.syncedAt ?? snapshot.receivedAt);
  const addedTime = timeOf(added);
  let previousTime = Number.NEGATIVE_INFINITY;
  let nextTime = Number.POSITIVE_INFINITY;
  for (const snapshot of stored) {
    const time = timeOf(snapshot);
    if (time < addedTime && time > previousTime) previousTime = time;
    if (time > addedTime && time < nextTime) nextTime = time;
  }
  const candidates = workouts.filter(({ startAt, endAt }) => (endAt.getTime() > previousTime && endAt.getTime() <= addedTime)
    || (startAt.getTime() >= addedTime && startAt.getTime() < nextTime));
  if (candidates.length === 0) return [];
  const near = (snapshot: HealthSyncStepSnapshotV7) => {
    const time = timeOf(snapshot);
    return time >= previousTime && time <= nextTime;
  };
  const before = stored.filter(near);
  const after = withAdded.filter(near);
  return candidates.filter((workout) => {
    const range = { startAt: workout.startAt.toISOString(), endAt: workout.endAt.toISOString() };
    const previous = selectedHealthSyncStepSnapshotBracketV7({ ...range, snapshots: before });
    const next = selectedHealthSyncStepSnapshotBracketV7({ ...range, snapshots: after });
    return previous.before?.snapshotId !== next.before?.snapshotId || previous.after?.snapshotId !== next.after?.snapshotId;
  });
}
