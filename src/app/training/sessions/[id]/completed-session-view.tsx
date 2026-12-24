"use client";

import Link from "next/link";
import { useMemo } from "react";
import { summarizeLiveSessionPace } from "@/modules/training/session-pace";
import type { sessionPlanCompletion } from "@/modules/training/session-plan-completion";
import { SESSION_STATUS } from "@/modules/training/training.constants";
import type {
  MatchCandidateDto,
  StrengthSessionDto,
  StrengthSessionExerciseDto,
} from "@/modules/training/training.types";
import { SessionAccountingPanel } from "../../session-accounting-panel";
import { SessionCompletionBar, SessionTrophyIcon, TrainingSubpageNav } from "../../training-icons";
import { formatDateTime, formatDurationMinutes, planCompletionPillClass, trainingSessionTitle } from "../../training-labels";
import styles from "../../training.module.css";
import { SessionExercisesPanel, SessionMatchPanel, SessionSourcesPanel } from "./session-detail-panels";

export type SessionMatchInput = { workoutId: number | null } | { action: "resume-pending" };

/** A finished or cancelled workout: its sources, the watch match, the exercises and the load totals. */
export function CompletedSessionView({
  session, exercises, completion, candidates, watchEnabled, bodyweightHidden, busy, error, energyReadError,
  accountingError, refreshingAccounting, uk, intlLocale, returnHref, editHref,
  onRetryEnergyRead, onMatch, onDelete, onAccounting,
}: {
  session: StrengthSessionDto;
  exercises: StrengthSessionExerciseDto[];
  completion: ReturnType<typeof sessionPlanCompletion>;
  candidates: MatchCandidateDto[];
  watchEnabled: boolean;
  bodyweightHidden: boolean;
  busy: boolean;
  error: string | null;
  energyReadError: string | null;
  accountingError: string | null;
  refreshingAccounting: boolean;
  uk: boolean;
  intlLocale: string;
  returnHref: string;
  editHref: string;
  onRetryEnergyRead: () => void;
  onMatch: (input: SessionMatchInput) => void;
  onDelete: () => void;
  onAccounting: (mode: "materialize" | "refresh") => void;
}) {
  const sessionPace = useMemo(
    () => session.entryMode === "LIVE" && session.status === SESSION_STATUS.COMPLETED
      ? summarizeLiveSessionPace(session.exercises.flatMap((exercise) => exercise.sets))
      : null,
    [session],
  );

  return (
    <main className={`${styles.page} ${styles.sessionDetailPage}`}>
      <TrainingSubpageNav uk={uk} />

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <SessionTrophyIcon title={uk ? "Завершена силова сесія" : "Completed strength session"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Сесія щоденника" : "Diary session"}</p>
            <h1>{trainingSessionTitle(session.programName, uk)}</h1>
            <p className={styles.subpageSubtitle}>
              {session.entryMode === "MANUAL_RETROSPECTIVE"
                ? <span>{session.trainingLocalDate ?? "—"} · {uk ? "дата без часу" : "date only"}</span>
                : <span>
                  {formatDateTime(session.matchedWorkout?.startAt ?? session.webStartedAt, intlLocale)}
                  {" · "}
                  {formatDurationMinutes(
                    session.matchedWorkout?.startAt ?? session.webStartedAt,
                    session.matchedWorkout?.endAt ?? session.webEndedAt,
                    intlLocale,
                    uk,
                  )}
                </span>}
              {completion.percent != null && (
                <span className={planCompletionPillClass(completion.percent, styles)}>
                  {uk
                    ? `${completion.percent}% плану (${completion.loggedSets}/${completion.plannedSets})`
                    : `${completion.percent}% of plan (${completion.loggedSets}/${completion.plannedSets})`}
                </span>
              )}
            </p>
            {completion.percent != null && <SessionCompletionBar percent={completion.percent} />}
          </div>
        </div>
        <div className={styles.rowActions}>
          {(session.status === SESSION_STATUS.COMPLETED || session.status === SESSION_STATUS.CANCELLED) && (
            <Link className={styles.primaryButton} href={editHref}>
              {uk ? "Редагувати" : "Edit"}
            </Link>
          )}
          {session.status === SESSION_STATUS.CANCELLED && (
            <button
              className={styles.dangerButton}
              type="button"
              disabled={busy}
              onClick={onDelete}
            >
              {uk ? "Видалити" : "Delete"}
            </button>
          )}
          <Link className={styles.headerSubtleLink} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
        </div>
      </header>

      {error && <div className={styles.errorBanner} role="alert">{error}</div>}

      <div className={`${styles.stack} ${styles.sessionDetailStack}`}>
        <SessionSourcesPanel
          session={session}
          uk={uk}
          intlLocale={intlLocale}
          sessionPace={sessionPace}
          showWatch={watchEnabled}
          energyReadError={energyReadError}
          onRetryEnergyRead={onRetryEnergyRead}
        />

        <div className={styles.sessionDetailBody}>
        {watchEnabled && <SessionMatchPanel
          session={session}
          candidates={candidates}
          busy={busy}
          uk={uk}
          intlLocale={intlLocale}
          onMatchWorkout={(workoutId) => onMatch({ workoutId })}
          onMarkUnmatched={() => onMatch({ workoutId: null })}
          onResumePending={() => onMatch({ action: "resume-pending" })}
        />}

        <SessionExercisesPanel
          exercises={exercises}
          entryMode={session.entryMode}
          uk={uk}
          intlLocale={intlLocale}
        />
        </div>
        <SessionAccountingPanel
          session={session}
          bodyweightHidden={bodyweightHidden}
          uk={uk}
          onMaterialize={() => onAccounting("materialize")}
          onRefresh={() => onAccounting("refresh")}
          refreshing={refreshingAccounting}
          error={accountingError}
        />
      </div>
    </main>
  );
}
