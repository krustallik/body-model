"use client";

import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import hubStyles from "./training.module.css";
import styles from "./training-icons.module.css";

/** Unified brand + navigation row shared across all /training/** subpages. */
export function TrainingSubpageNav({ uk }: { uk: boolean }) {
  return (
    <div className={hubStyles.navRow}>
      <Link
        className={hubStyles.brand}
        href="/dashboard"
        title={uk ? "Перейти на головний огляд BodyCast" : "Open BodyCast Dashboard"}
      >
        BodyCast<span>{uk ? "Панель здоров’я" : "Health console"}</span>
      </Link>
      <AppNav active="training" />
    </div>
  );
}

/** Animated blueprint checklist icon for Program View / New / Edit. */
export function ProgramBlueprintIcon({ title, compact }: { title?: string; compact?: boolean }) {
  return (
    <span
      className={`${styles.iconShell} ${styles.programIcon} ${compact ? styles.iconCompact : ""}`}
      title={title}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5" y="4" width="14" height="17" rx="2.5" />
        <path d="M9 4V2.8A.8.8 0 0 1 9.8 2h4.4a.8.8 0 0 1 .8.8V4" />
        <path className={styles.programCheck} d="M8.5 10.5l1.3 1.3 2.6-2.6" />
        <line className={styles.programBar1} x1="14" y1="10.5" x2="16.2" y2="10.5" />
        <line className={styles.programBar2} x1="8.5" y1="15.5" x2="15.8" y2="15.5" />
      </svg>
    </span>
  );
}

/** Animated ascending stairs + climbing dot icon for Stepper features. */
export function StepperMotionIcon({ title, compact }: { title?: string; compact?: boolean }) {
  return (
    <span
      className={`${styles.iconShell} ${styles.stepperIcon} ${compact ? styles.iconCompact : ""}`}
      title={title}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 19.5h5v-4h5v-4h6" />
        <circle className={styles.stepperDot} cx="6.2" cy="16.2" r="2" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

/** Animated smartwatch sync pulse icon for Garmin Backfill & historical import. */
export function BackfillWatchIcon({ title, compact }: { title?: string; compact?: boolean }) {
  return (
    <span
      className={`${styles.iconShell} ${styles.watchIcon} ${compact ? styles.iconCompact : ""}`}
      title={title}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9.5 3h5l.8 3h-6.6z" />
        <path d="M9.5 21h5l.8-3h-6.6z" />
        <rect x="6.5" y="6" width="11" height="12" rx="3" />
        <circle className={styles.watchPulse} cx="12" cy="12" r="3.2" strokeWidth="1.4" />
        <path d="M12 9.8V12l1.6 1.1" />
      </svg>
    </span>
  );
}

/** Animated calendar icon for Manual Retrospective session logging. */
export function RetroCalendarIcon({ title, compact }: { title?: string; compact?: boolean }) {
  return (
    <span
      className={`${styles.iconShell} ${styles.retroIcon} ${compact ? styles.iconCompact : ""}`}
      title={title}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
        <path d="M8 3v3.5M16 3v3.5M3.5 9.5h17" />
        <path className={styles.retroCheck} d="M9 14.8l2 2 4.2-4.2" strokeWidth="2" />
      </svg>
    </span>
  );
}

/** Animated medal/trophy icon for Completed Strength Sessions. */
export function SessionTrophyIcon({ title, compact }: { title?: string; compact?: boolean }) {
  return (
    <span
      className={`${styles.iconShell} ${styles.trophyIcon} ${compact ? styles.iconCompact : ""}`}
      title={title}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 4h8v5a4 4 0 0 1-8 0V4z" />
        <path d="M8 6H5.5a1.5 1.5 0 0 0 0 3H8M16 6h2.5a1.5 1.5 0 0 1 0 3H16" />
        <path d="M12 13v4M9 20h6M10 17h4" />
        <circle className={styles.trophySpark} cx="18.2" cy="4.2" r="1.15" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

/** Animated pulsing heart icon for Stepper Diagnostic heart-rate card. */
export function HeartPulseInlineIcon() {
  return (
    <span className={styles.hrInlineIcon} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
        <path d="M12 20.6l-1.3-1.2C5.4 14.8 2 11.7 2 7.9 2 4.9 4.4 2.6 7.4 2.6c1.7 0 3.3.8 4.6 2.1 1.3-1.3 2.9-2.1 4.6-2.1 3 0 5.4 2.3 5.4 5.3 0 3.8-3.4 6.9-8.7 11.5L12 20.6z" />
      </svg>
    </span>
  );
}

/** Pulsing LIVE pill or subtle Edit badge in the LIVE/Edit exercise workspace header. */
export function WorkspaceModePill({ mode, uk }: { mode: "live" | "edit"; uk: boolean }) {
  if (mode === "live") {
    return (
      <span className={styles.modePillLive}>
        <span className={styles.modePillDot} aria-hidden="true" />
        LIVE
      </span>
    );
  }
  return (
    <span className={styles.modePillEdit}>
      {uk ? "Редагування" : "Editing"}
    </span>
  );
}

/** Smooth animated progress bar for exercise position & set completion inside LIVE/Edit workspace. */
export function ExerciseProgressTrack({
  exerciseIndex,
  exerciseCount,
  loggedSets,
  plannedSets,
  uk,
}: {
  exerciseIndex: number;
  exerciseCount: number;
  loggedSets: number;
  plannedSets: number;
  uk: boolean;
}) {
  const safeCount = Math.max(1, exerciseCount);
  const percent = Math.min(100, Math.max(4, Math.round(((exerciseIndex + 1) / safeCount) * 100)));
  const hasPlan = plannedSets > 0;
  const exerciseDone = hasPlan && loggedSets >= plannedSets;

  return (
    <div className={styles.progressTrackWrap}>
      <div className={styles.progressTrackBar} aria-hidden="true">
        <div
          className={`${styles.progressTrackFill} ${exerciseDone ? styles.progressTrackFillComplete : ""}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className={styles.progressMetaRow}>
        <span>
          {hasPlan
            ? (uk ? `Підходи цієї вправи: ${loggedSets} / ${plannedSets}` : `Exercise sets: ${loggedSets} / ${plannedSets}`)
            : (uk ? `Підходи цієї вправи: ${loggedSets}` : `Exercise sets: ${loggedSets}`)}
        </span>
        {hasPlan && (
          <span className={`${styles.setGoalBadge} ${exerciseDone ? styles.setGoalBadgeDone : ""}`}>
            {exerciseDone
              ? (uk ? "✓ План виконано" : "✓ Plan complete")
              : (uk ? `Лишилось ${plannedSets - loggedSets}` : `${plannedSets - loggedSets} left`)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Animated horizontal completion bar for completed session summary header. */
export function SessionCompletionBar({ percent }: { percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <div className={styles.progressTrackBar} aria-hidden="true" style={{ maxWidth: "18rem", marginTop: "0.45rem" }}>
      <div
        className={`${styles.progressTrackFill} ${clamped >= 100 ? styles.progressTrackFillComplete : ""}`}
        style={{ width: `${Math.max(4, clamped)}%` }}
      />
    </div>
  );
}
