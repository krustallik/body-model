export const TRAINING_INACTIVITY_TIMEOUT_MS = 30 * 60_000;

/** Prefer source completion instants; createdAt is only for legacy rows missing all completion times. */
export function latestRecordedSetAt(
  sets: Array<{ completedAt: Date | null; createdAt: Date }>,
): Date | null {
  const completed = sets.flatMap((set) => set.completedAt === null ? [] : [set.completedAt]);
  const candidates = completed.length > 0 ? completed : sets.map((set) => set.createdAt);
  return candidates.reduce<Date | null>((latest, candidate) =>
    latest === null || candidate.getTime() > latest.getTime() ? candidate : latest, null);
}

export type InactivityEvaluation =
  | { action: "keep-active"; lastSetAt: Date | null }
  | { action: "finish"; endAt: Date; lastSetAt: Date }
  | { action: "delete-empty"; startedAt: Date };

/** Pure domain rule; callers persist the chosen finish or delete atomically. */
export function evaluateSessionInactivity(input: {
  status: string;
  lastSetAt: Date | null;
  startedAt?: Date | null;
  now: Date;
  timeoutMs?: number;
}): InactivityEvaluation {
  if (input.status !== "ACTIVE") {
    return { action: "keep-active", lastSetAt: input.lastSetAt };
  }
  if (input.lastSetAt === null) {
    const startedAt = input.startedAt ?? null;
    if (startedAt === null) return { action: "keep-active", lastSetAt: null };
    const elapsed = input.now.getTime() - startedAt.getTime();
    return elapsed >= (input.timeoutMs ?? TRAINING_INACTIVITY_TIMEOUT_MS)
      ? { action: "delete-empty", startedAt }
      : { action: "keep-active", lastSetAt: null };
  }
  const elapsed = input.now.getTime() - input.lastSetAt.getTime();
  return elapsed >= (input.timeoutMs ?? TRAINING_INACTIVITY_TIMEOUT_MS)
    ? { action: "finish", endAt: input.lastSetAt, lastSetAt: input.lastSetAt }
    : { action: "keep-active", lastSetAt: input.lastSetAt };
}
