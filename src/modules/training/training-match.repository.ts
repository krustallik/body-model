import { Prisma, type PrismaClient } from "@prisma/client";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { canonicalizeWorkoutType } from "@/model/activity/workout-energy";
import { TRADITIONAL_STRENGTH_TRAINING_TYPE } from "@/modules/health/expand-training-workouts";
import {
  ENTRY_MODE,
  MATCH_METHOD,
  MATCH_STATUS,
  SESSION_STATUS,
  TRAINING_LIMITS,
  type MatchMethod,
  type MatchStatus,
} from "./training.constants";
import { rebaseCurrentAccountingSnapshotTimestamp } from "./rebase-current-accounting-snapshot";
import { TrainingConcurrentMutationError } from "./training.errors";
import { invalidateActiveEnergySourcesInTransactionV1 } from "@/modules/activity/active-energy-invalidation";
import { lockProfileLifecycle } from "@/modules/model-episodes/profile-lifecycle";
import type { TrainingSourceChangeEvidence } from "./training-refresh-queue";
import type { HistoricalStrengthWorkoutDto, MatchCandidateDto, StrengthSessionSummaryDto } from "./training.types";
import { blockCompletedStrengthUnifiedInTransaction } from "./session-source-change";
import { sessionSummarySelect, toSessionSummaryDto, diaryCompletenessOf } from "./session-records";

/** Links between diary sessions and the workouts a watch recorded. */
export class TrainingMatchRepository {
  constructor(private readonly db: PrismaClient) {}

  /** Profiles with completed LIVE diary sessions whose Garmin wait has expired. */
  async listProfilesWithExpiredPendingMatches(before: Date): Promise<number[]> {
    const rows = await this.db.strengthDiarySession.findMany({
      where: {
        status: SESSION_STATUS.COMPLETED,
        entryMode: ENTRY_MODE.LIVE,
        matchStatus: MATCH_STATUS.PENDING,
        matchedWorkoutId: null,
        webEndedAt: { lte: before },
      },
      distinct: ["profileId"],
      select: { profileId: true },
    });
    return rows.map(({ profileId }) => profileId);
  }

  async listExpiredPendingMatchSessionIds(profileId: number, before: Date): Promise<number[]> {
    profileId = requireProfileId(profileId);
    const rows = await this.db.strengthDiarySession.findMany({
      where: {
        profileId,
        status: SESSION_STATUS.COMPLETED,
        entryMode: ENTRY_MODE.LIVE,
        matchStatus: MATCH_STATUS.PENDING,
        matchedWorkoutId: null,
        webEndedAt: { lte: before },
      },
      orderBy: [{ webEndedAt: "asc" }, { id: "asc" }],
      take: 100,
      select: { id: true },
    });
    return rows.map(({ id }) => id);
  }

  async applyMatchResult(input: {
    profileId: number;
    sessionId: number;
    matchStatus: MatchStatus;
    matchMethod: MatchMethod | null;
    matchedWorkoutId: number | null;
    matchedAt: Date | null;
    expectedCurrentMatch?: {
      matchStatus: MatchStatus;
      matchMethod: MatchMethod | null;
      matchedWorkoutId: number | null;
    };
    pendingMatchExpiryBefore?: Date;
    deadlineMode?: TrainingSourceChangeEvidence["deadlineMode"];
  }): Promise<void> {
    const profileId = requireProfileId(input.profileId);
    await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const session = await tx.strengthDiarySession.findFirst({
        where: { id: input.sessionId, profileId },
        select: {
          id: true,
          profileId: true,
          status: true,
          entryMode: true,
          webEndedAt: true,
          effectiveAccountingAt: true,
          accountingTimeZone: true,
          accountingTimeZoneProvenance: true,
          webStartedAt: true,
          createdAt: true,
          matchedWorkoutId: true,
          matchStatus: true,
          matchMethod: true,
          matchedAt: true,
        },
      });
      if (!session) return;
      if (input.expectedCurrentMatch && (
        session.matchStatus !== input.expectedCurrentMatch.matchStatus
        || session.matchMethod !== input.expectedCurrentMatch.matchMethod
        || session.matchedWorkoutId !== input.expectedCurrentMatch.matchedWorkoutId
      )) throw new TrainingConcurrentMutationError();
      if (input.pendingMatchExpiryBefore && (
        session.status !== SESSION_STATUS.COMPLETED
        || session.entryMode !== ENTRY_MODE.LIVE
        || session.matchStatus !== MATCH_STATUS.PENDING
        || session.matchMethod !== null
        || session.matchedWorkoutId !== null
        || session.webEndedAt === null
        || session.webEndedAt > input.pendingMatchExpiryBefore
      )) throw new TrainingConcurrentMutationError();
      const [previousWorkout, workout] = await Promise.all([
        session.matchedWorkoutId === null ? Promise.resolve(null) : tx.workout.findUnique({
          where: { profileId_id: { profileId, id: session.matchedWorkoutId } }, select: { id: true, sourceIdentity: true, startAt: true, endAt: true },
        }),
        input.matchedWorkoutId === null ? Promise.resolve(null) : tx.workout.findUnique({
          where: { profileId_id: { profileId, id: input.matchedWorkoutId } }, select: { id: true, sourceIdentity: true, startAt: true, endAt: true },
        }),
      ]);
      const nextEffectiveAt = workout?.startAt ?? session.webStartedAt ?? session.createdAt;
      const previousEffectiveAt = session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
      const accountingTimeZone = session.accountingTimeZone ?? DEFAULT_TIME_ZONE;
      const accountingTimeZoneProvenance = session.accountingTimeZoneProvenance ?? "legacy-default";
      const previousLocalDate = instantToLocalDateTime(previousEffectiveAt, accountingTimeZone).date;
      const nextLocalDate = instantToLocalDateTime(nextEffectiveAt, accountingTimeZone).date;
      const accountingDateChanged = previousLocalDate !== nextLocalDate;
      const matchChanged = session.matchedWorkoutId !== input.matchedWorkoutId
        || session.matchStatus !== input.matchStatus
        || session.matchMethod !== input.matchMethod
        || session.matchedAt?.getTime() !== input.matchedAt?.getTime();
      if ((matchChanged || previousEffectiveAt.getTime() !== nextEffectiveAt.getTime())
          && session.status === SESSION_STATUS.COMPLETED) {
        // Fence the old matched-workout date before replacing the relation.
        await blockCompletedStrengthUnifiedInTransaction(tx, session.id, undefined, {
          recordSourceChange: false,
        });
      }
      await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: input.sessionId } },
        data: {
          matchStatus: input.matchStatus,
          matchMethod: input.matchMethod,
          matchedWorkoutId: input.matchedWorkoutId,
          matchedAt: input.matchedAt,
          ...(previousEffectiveAt.getTime() === nextEffectiveAt.getTime() ? {} : {
            effectiveAccountingAt: nextEffectiveAt,
            ...(accountingDateChanged ? {
              accountingInputRevision: { increment: 1 },
              currentSnapshotRevision: null,
            } : {}),
          }),
        },
      });
      if (previousEffectiveAt.getTime() !== nextEffectiveAt.getTime() && !accountingDateChanged) {
        await rebaseCurrentAccountingSnapshotTimestamp(tx, {
          sessionId: input.sessionId,
          effectiveAccountingAt: nextEffectiveAt,
          effectiveLocalDate: nextLocalDate,
          timeZone: accountingTimeZone,
          timeZoneProvenance: accountingTimeZoneProvenance,
        });
      }
      if (matchChanged || previousEffectiveAt.getTime() !== nextEffectiveAt.getTime()) {
        const workoutIds = [...new Set([session.matchedWorkoutId, input.matchedWorkoutId]
          .filter((id): id is number => id !== null))];
        await invalidateActiveEnergySourcesInTransactionV1({
          tx,
          profileId: session.profileId,
          aliases: [
            { sourceType: "strength-session", sourceId: String(session.id) },
            ...workoutIds.map((id) => ({ sourceType: "workout", sourceId: String(id) })),
          ],
          affectedInstants: [
            previousWorkout?.startAt ?? previousEffectiveAt,
            previousWorkout?.endAt,
            workout?.startAt ?? nextEffectiveAt,
            workout?.endAt,
          ],
          staleMatchingAliasesOnly: true,
        });
        if (session.status === SESSION_STATUS.COMPLETED) {
          const episodes = await tx.modelEpisode.findMany({
            where: { profileId: session.profileId },
            orderBy: [{ startDate: "asc" }, { id: "asc" }],
            select: { id: true, startDate: true, timezone: true, active: true },
          });
          const oldEventAt = previousWorkout?.startAt ?? previousEffectiveAt;
          const newEventAt = workout?.startAt ?? nextEffectiveAt;
          const oldModelDate = episodeTimeContextForInstantV1(episodes, oldEventAt).date;
          const newModelDate = episodeTimeContextForInstantV1(episodes, newEventAt).date;
          const oldSourceIdentity = {
            sessionId: session.id,
            matchedWorkoutId: session.matchedWorkoutId,
            workoutSourceIdentity: previousWorkout?.sourceIdentity ?? null,
            eventAt: oldEventAt.toISOString(),
            matchStatus: session.matchStatus,
            matchMethod: session.matchMethod,
            matchedAt: session.matchedAt?.toISOString() ?? null,
          } satisfies Prisma.InputJsonObject;
          const newSourceIdentity = {
            sessionId: session.id,
            matchedWorkoutId: input.matchedWorkoutId,
            workoutSourceIdentity: workout?.sourceIdentity ?? null,
            eventAt: newEventAt.toISOString(),
            matchStatus: input.matchStatus,
            matchMethod: input.matchMethod,
            matchedAt: input.matchedAt?.toISOString() ?? null,
          } satisfies Prisma.InputJsonObject;
          await blockCompletedStrengthUnifiedInTransaction(tx, session.id, undefined, {
            operationKind: "training_match_relocated",
            affectedWorkoutIds: workoutIds,
            oldSourceIdentity,
            newSourceIdentity,
            oldEventInstants: [oldEventAt.toISOString()],
            newEventInstants: [newEventAt.toISOString()],
            oldModelDates: [oldModelDate],
            newModelDates: [newModelDate],
            deadlineMode: input.deadlineMode,
          });
        }
      }
    });
  }

  async listMatchAttention(options: {
    profileId: number;
    longPendingBefore?: Date;
    limit?: number;
    offset?: number;
  }): Promise<StrengthSessionSummaryDto[]> {
    const profileId = requireProfileId(options.profileId);
    const longPendingBefore = options.longPendingBefore;
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 100);
    const offset = Math.min(Math.max(options.offset ?? 0, 0), 1_000_000);
    const rows = await this.db.strengthDiarySession.findMany({
      where: {
        profileId,
        status: SESSION_STATUS.COMPLETED,
        OR: [
          { matchStatus: MATCH_STATUS.AMBIGUOUS },
          ...(longPendingBefore
            ? [{
                matchStatus: MATCH_STATUS.PENDING,
                webEndedAt: { lte: longPendingBefore },
              }]
            : []),
        ],
      },
      select: sessionSummarySelect,
      orderBy: [{ webEndedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      take: limit,
      skip: offset,
    });
    return rows.map(toSessionSummaryDto);
  }

  async findPendingCompletedSessionsOverlapping(window: {
    profileId: number;
    windowStart: Date;
    windowEnd: Date;
  }) {
    const profileId = requireProfileId(window.profileId);
    // Retrospective backfills are already linked 1:1 by the user; the fuzzy
    // matcher must never revisit them (and they have no live web interval).
    return this.db.strengthDiarySession.findMany({
      where: {
        profileId,
        status: SESSION_STATUS.COMPLETED,
        matchStatus: MATCH_STATUS.PENDING,
        entryMode: { not: ENTRY_MODE.RETROSPECTIVE },
        webStartedAt: { not: null, lt: window.windowEnd },
        OR: [
          { matchMethod: null },
          { matchMethod: { notIn: [MATCH_METHOD.MANUAL, MATCH_METHOD.DIRECT_BACKFILL] } },
        ],
        AND: [
          {
            OR: [
              { webEndedAt: { gt: window.windowStart } },
              { webEndedAt: null },
            ],
          },
        ],
      },
      select: {
        id: true,
        entryMode: true,
        webStartedAt: true,
        webEndedAt: true,
        matchMethod: true,
        matchedWorkoutId: true,
      },
    });
  }

  async findWorkoutsNearInterval(interval: {
    profileId: number;
    startAt: Date;
    endAt: Date;
    padMs: number;
  }): Promise<Array<{
    id: number;
    type: string;
    startAt: Date;
    endAt: Date;
    durationMinutes: number | null;
    activeEnergyKcal: number | null;
    externalId: string | null;
    matchedDiarySession: { id: number } | null;
  }>> {
    const profileId = requireProfileId(interval.profileId);
    const padStart = new Date(interval.startAt.getTime() - interval.padMs);
    const padEnd = new Date(interval.endAt.getTime() + interval.padMs);
    return this.db.workout.findMany({
      where: {
        profileId,
        hiddenFromHistory: false,
        startAt: { lt: padEnd },
        endAt: { gt: padStart },
      },
      select: {
        id: true,
        type: true,
        startAt: true,
        endAt: true,
        durationMinutes: true,
        activeEnergyKcal: true,
        externalId: true,
        matchedDiarySession: { select: { id: true } },
      },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
    });
  }

  async findWorkoutById(workoutId: number, profileId: number) {
    profileId = requireProfileId(profileId);
    return this.db.workout.findFirst({
        where: { id: workoutId, profileId, hiddenFromHistory: false },
      select: {
        id: true,
        type: true,
        startAt: true,
        endAt: true,
        durationMinutes: true,
        activeEnergyKcal: true,
        externalId: true,
        matchedDiarySession: {
          select: {
            id: true,
            status: true,
            entryMode: true,
            program: { select: { id: true, name: true } },
            exercises: { select: { id: true, _count: { select: { sets: true } } } },
          },
        },
      },
    });
  }

  /**
   * Historical Garmin strength workouts for retrospective backfill.
   * Only canonical Traditional Strength Training is eligible — stepper and
   * other activity types are never diary candidates.
   */
  async listHistoricalStrengthWorkouts(options: {
    profileId: number;
    limit?: number;
    offset?: number;
    cursor?: number;
    onlyMissingDiary?: boolean;
  }): Promise<HistoricalStrengthWorkoutDto[]> {
    const profileId = requireProfileId(options.profileId);
    const limit = options.limit ?? TRAINING_LIMITS.recentSessionsDefaultLimit;
    const rows = await this.db.workout.findMany({
      where: {
        profileId,
        hiddenFromHistory: false,
        type: { equals: TRADITIONAL_STRENGTH_TRAINING_TYPE, mode: "insensitive" },
        ...(options.onlyMissingDiary ? { matchedDiarySession: null } : {}),
      },
      select: {
        id: true,
        type: true,
        startAt: true,
        endAt: true,
        durationMinutes: true,
        activeEnergyKcal: true,
        matchedDiarySession: {
          select: {
            id: true,
            program: { select: { name: true } },
            exercises: { select: { _count: { select: { sets: true } } } },
          },
        },
      },
      orderBy: [{ startAt: "desc" }, { id: "desc" }],
      take: limit,
      ...(options.offset !== undefined
        ? { skip: Math.min(options.offset, 1_000_000) }
        : options.cursor !== undefined
          ? { cursor: { id: options.cursor }, skip: 1 }
          : {}),
    });

    return rows
      .filter((row) =>
        canonicalizeWorkoutType(row.type).classification === "traditional-strength-training"
      )
      .map((row) => {
        const linked = row.matchedDiarySession;
        return {
          workoutId: row.id,
          type: row.type,
          startAt: row.startAt.toISOString(),
          endAt: row.endAt.toISOString(),
          durationMinutes: row.durationMinutes,
          activeEnergyKcal: row.activeEnergyKcal,
          linkedSessionId: linked?.id ?? null,
          linkedProgramName: linked?.program?.name ?? null,
          diaryCompleteness: diaryCompletenessOf(
            linked
              ? {
                exercises: linked.exercises.map((exercise) => ({
                  setCount: exercise._count.sets,
                })),
              }
              : null,
          ),
        };
      });
  }

  countMatchAttention(options: {
    profileId: number;
    longPendingBefore?: Date;
  }): Promise<number> {
    const profileId = requireProfileId(options.profileId);
    return this.db.strengthDiarySession.count({
      where: {
        profileId,
        status: SESSION_STATUS.COMPLETED,
        OR: [
          { matchStatus: MATCH_STATUS.AMBIGUOUS },
          ...(options.longPendingBefore
            ? [{
                matchStatus: MATCH_STATUS.PENDING,
                webEndedAt: { lte: options.longPendingBefore },
              }]
            : []),
        ],
      },
    });
  }

  toMatchCandidateDtos(
    rows: Array<{
      id: number;
      type: string;
      startAt: Date;
      endAt: Date;
      durationMinutes: number | null;
      activeEnergyKcal: number | null;
      externalId: string | null;
      matchedDiarySession: { id: number } | null;
    }>,
    currentSessionId: number,
  ): MatchCandidateDto[] {
    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      durationMinutes: row.durationMinutes,
      activeEnergyKcal: row.activeEnergyKcal,
      externalId: row.externalId,
      alreadyMatched: row.matchedDiarySession != null && row.matchedDiarySession.id !== currentSessionId,
    }));
  }

  countHistoricalStrengthWorkouts(options: {
    profileId: number;
    onlyMissingDiary?: boolean;
  }): Promise<number> {
    const profileId = requireProfileId(options.profileId);
    return this.db.workout.count({
      where: {
        profileId,
        hiddenFromHistory: false,
        type: { equals: TRADITIONAL_STRENGTH_TRAINING_TYPE, mode: "insensitive" },
        ...(options.onlyMissingDiary ? { matchedDiarySession: null } : {}),
      },
    });
  }
}
