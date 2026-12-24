import type { PrismaClient } from "@prisma/client";
import { isUniqueViolation } from "@/lib/db/unique-violation";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { DEFAULT_TIME_ZONE, localDateTimeToInstant } from "@/model/time-zone";
import { ENTRY_MODE, MATCH_METHOD, MATCH_STATUS, MATCH_THRESHOLDS, SESSION_STATUS, type MatchStatus } from "./training.constants";
import {
  SessionNotEditableError,
  SessionNotFoundError,
  TrainingConcurrentMutationError,
  WorkoutAlreadyMatchedError,
  WorkoutNotEligibleError,
} from "./training.errors";
import { autoMatchExclusionReason, isMatchableStrengthWorkoutType, matchDiaryToWorkouts } from "./training.matcher";
import type { TrainingRepository } from "./training.repository";
import type { ManualMatchInput } from "./training.schema";
import { settledWithoutWatch } from "./watch-match-wait";
import type { TrainingRefreshDeadlineMode } from "./training-refresh-queue";
import type { MatchCandidateDto, StrengthSessionDto } from "./training.types";

/** Which watch workout belongs to which diary session. */
export class TrainingMatchService {
  constructor(private readonly db: PrismaClient, private readonly repo: TrainingRepository) {}

  listMatchAttention(options: { limit?: number; offset?: number; profileId: number }) {
    return this.repo.listMatchAttention({
      profileId: requireProfileId(options.profileId),
      limit: options.limit,
      offset: options.offset,
      longPendingBefore: new Date(Date.now() - MATCH_THRESHOLDS.longPendingMs),
    });
  }

  countMatchAttention(profileId: number) {
    return this.repo.countMatchAttention({
      profileId,
      longPendingBefore: new Date(Date.now() - MATCH_THRESHOLDS.longPendingMs),
    });
  }

  /** Finalize old Garmin waits through the same fenced write path as a manual no-match. */
  async expirePendingMatchWaits(profileId: number, now = new Date(), timeoutMs: number = MATCH_THRESHOLDS.pendingMatchTimeoutMs): Promise<number> {
    profileId = requireProfileId(profileId);
    const before = new Date(now.getTime() - timeoutMs);
    const sessionIds = await this.repo.listExpiredPendingMatchSessionIds(profileId, before);
    let expired = 0;
    for (const sessionId of sessionIds) {
      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: MATCH_METHOD.AUTO,
          matchedWorkoutId: null,
          matchedAt: now,
          expectedCurrentMatch: {
            matchStatus: MATCH_STATUS.PENDING,
            matchMethod: null,
            matchedWorkoutId: null,
          },
          pendingMatchExpiryBefore: before,
        });
        await this.repo.materializeAccounting({ sessionId, profileId, mode: "ordinary" });
        expired += 1;
      } catch (error) {
        // A late Garmin match or user action won the profile-locked race.
        if (error instanceof TrainingConcurrentMutationError) continue;
        throw error;
      }
    }
    return expired;
  }

  async listMatchCandidates(
    sessionId: number,
    profileId: number,
  ): Promise<MatchCandidateDto[]> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    // Retrospective sessions have no live interval to search around; their
    // workout link is chosen explicitly, so there are no fuzzy candidates.
    if (session.webStartedAt === null) return [];
    const startAt = new Date(session.webStartedAt);
    const endAt = new Date(session.webEndedAt ?? session.webStartedAt);
    const rows = await this.repo.findWorkoutsNearInterval({
      profileId,
      startAt,
      endAt,
      padMs: MATCH_THRESHOLDS.maxStartDeltaMs,
    });
    return this.repo
      .toMatchCandidateDtos(rows, sessionId)
      .filter((candidate) => isMatchableStrengthWorkoutType(candidate.type))
      .filter((candidate) => candidate.id !== session.matchedWorkoutId)
      .filter((candidate) => !candidate.alreadyMatched);
  }

  async manualMatch(
    sessionId: number,
    input: ManualMatchInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    if (session.status !== SESSION_STATUS.COMPLETED) {
      throw new SessionNotFoundError();
    }
    if ("action" in input) {
      if (input.action !== "resume-pending"
          || session.entryMode !== ENTRY_MODE.LIVE
          || session.matchStatus !== MATCH_STATUS.UNMATCHED
          || session.matchMethod !== MATCH_METHOD.MANUAL
          || session.matchedWorkoutId !== null) {
        throw new SessionNotEditableError();
      }
      await this.repo.applyMatchResult({
        profileId,
        sessionId,
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedWorkoutId: null,
        matchedAt: null,
        expectedCurrentMatch: {
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: MATCH_METHOD.MANUAL,
          matchedWorkoutId: null,
        },
      });
    } else if (input.workoutId === null) {
      await this.repo.applyMatchResult({
        profileId,
        sessionId,
        matchStatus: MATCH_STATUS.UNMATCHED,
        matchMethod: MATCH_METHOD.MANUAL,
        matchedWorkoutId: null,
        matchedAt: new Date(),
      });
    } else {
      const workout = await this.repo.findWorkoutById(input.workoutId, profileId);
      if (!workout) throw new WorkoutNotEligibleError("workout not found");
      if (!isMatchableStrengthWorkoutType(workout.type)) {
        throw new WorkoutNotEligibleError();
      }
      if (workout.matchedDiarySession && workout.matchedDiarySession.id !== sessionId) {
        throw new WorkoutAlreadyMatchedError();
      }

      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.MATCHED,
          matchMethod: MATCH_METHOD.MANUAL,
          matchedWorkoutId: workout.id,
          matchedAt: new Date(),
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new WorkoutAlreadyMatchedError();
        throw error;
      }
    }

    await this.repo.materializeAccounting({ sessionId, profileId, mode: "ordinary" });
    const refreshed = await this.repo.getSession(sessionId, profileId);
    if (!refreshed) throw new SessionNotFoundError();
    return refreshed;
  }

  /**
   * After health sync for a calendar day, attempt auto-match for overlapping
   * completed PENDING sessions. Skips MANUAL sticky matches. Failures are
   * caller-owned (service throws; health sync should catch/log).
   */
  async afterHealthSyncMatch(
    date: string,
    options: { profileId: number; timezone?: string },
  ): Promise<boolean> {
    const profileId = requireProfileId(options.profileId);
    const timezone = options.timezone ?? DEFAULT_TIME_ZONE;
    const windowStart = localDateTimeToInstant(date, "00:00", timezone);
    const nextDay = new Date(windowStart.getTime() + 24 * 60 * 60_000);
    // Inclusive local day: [00:00, next 00:00)
    const windowEnd = nextDay;
    const sessions = await this.repo.findPendingCompletedSessionsOverlapping({
      profileId,
      windowStart,
      windowEnd,
    });

    for (const session of sessions) {
      if (session.matchMethod === MATCH_METHOD.MANUAL) continue;
      if (session.matchMethod === MATCH_METHOD.DIRECT_BACKFILL) continue;
      if (session.entryMode === ENTRY_MODE.RETROSPECTIVE) continue;
      if (session.webStartedAt === null) continue;
      await this.tryAutoMatchSession(session.id, profileId, "health-fast");
    }
    // applyMatchResult writes Training invalidation and its durable debounce
    // job atomically. Dependent shadows belong to that job, never this Health
    // request/worker callback.
    return true;
  }

  /** A watch workout of this session's time arrived after the 24-hour wait: link it, or ask. */
  matchLateWatchWorkout(sessionId: number, profileId: number): Promise<void> {
    return this.tryAutoMatchSession(sessionId, requireProfileId(profileId));
  }

  async tryAutoMatchSession(
    sessionId: number,
    profileId: number,
    deadlineMode: TrainingRefreshDeadlineMode = "training-debounce",
  ): Promise<void> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) return;
    if (autoMatchExclusionReason(session) !== null || await settledWithoutWatch(this.db, this.repo, session, profileId, deadlineMode)) return;
    // The eligibility rule above excludes a missing live start; this narrows the type for the interval.
    if (session.webStartedAt === null) return;

    const startAt = new Date(session.webStartedAt);
    const endAt = session.webEndedAt ? new Date(session.webEndedAt) : startAt;
    if (!(endAt > startAt)) return;

    const rows = await this.repo.findWorkoutsNearInterval({
      profileId,
      startAt,
      endAt,
      padMs: MATCH_THRESHOLDS.maxStartDeltaMs,
    });

    const result = matchDiaryToWorkouts(
      { startAt, endAt },
      rows.map((row) => ({
        id: row.id,
        type: row.type,
        startAt: row.startAt,
        endAt: row.endAt,
        alreadyMatched:
          row.matchedDiarySession != null && row.matchedDiarySession.id !== sessionId,
      })),
    );

    /** Writes only while the session is still as it was read: a person or another job that was first wins. */
    const settle = async (matchStatus: MatchStatus, matchedWorkoutId: number | null = null): Promise<void> => {
      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus,
          matchMethod: matchedWorkoutId === null ? null : MATCH_METHOD.AUTO,
          matchedWorkoutId,
          matchedAt: matchedWorkoutId === null ? null : new Date(),
          expectedCurrentMatch: {
            matchStatus: session.matchStatus,
            matchMethod: session.matchMethod,
            matchedWorkoutId: session.matchedWorkoutId,
          },
          deadlineMode,
        });
      } catch (error) {
        if (!(error instanceof TrainingConcurrentMutationError)) throw error;
      }
    };

    if (result.kind === "MATCH" && result.workoutId != null) {
      try {
        await settle(MATCH_STATUS.MATCHED, result.workoutId);
      } catch (error) {
        // Another session took this workout first, so the person has to choose.
        if (!isUniqueViolation(error)) throw error;
        await settle(MATCH_STATUS.AMBIGUOUS);
      }
      return;
    }

    // A session that already stopped waiting never waits again; a shared time asks the person.
    const settled = session.matchStatus === MATCH_STATUS.UNMATCHED;
    if (result.kind === "AMBIGUOUS" || (settled && result.sharesTime)) {
      await settle(MATCH_STATUS.AMBIGUOUS);
      return;
    }

    // Keep the delayed-sync window open; the server worker closes it after 24 hours.
    if (!settled && (session.matchStatus !== MATCH_STATUS.PENDING || session.matchedWorkoutId != null)) {
      await settle(MATCH_STATUS.PENDING);
    }
  }
}
