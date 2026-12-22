"use client";

import { memo } from "react";
import styles from "./dashboard-icons.module.css";

/** Animated bathroom scale dial with a lively sweeping & settling needle (1:1 24px viewBox). */
export const BodyScaleIcon = memo(function BodyScaleIcon({ title }: { title?: string } = {}) {
  return (
    <span className={`${styles.iconShell} ${styles.bodyIcon}`} title={title} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="color-mix(in srgb, currentColor 9%, transparent)" />
        {/* Dial window centered around (12, 12) */}
        <path d="M6.2 12a5.8 5.8 0 0 1 11.6 0" strokeWidth="1.75" opacity="0.8" />
        <line x1="7.2" y1="9.2" x2="8.2" y2="9.8" strokeWidth="1.3" opacity="0.55" />
        <line x1="12" y1="6.4" x2="12" y2="7.7" strokeWidth="1.4" opacity="0.7" />
        <line x1="16.8" y1="9.2" x2="15.8" y2="9.8" strokeWidth="1.3" opacity="0.55" />
        <g className={styles.scaleNeedleGroup}>
          <line x1="12" y1="12" x2="12" y2="6.8" stroke="#8ff0ca" strokeWidth="2.1" />
        </g>
        <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
        <line x1="7.5" y1="16.8" x2="16.5" y2="16.8" strokeWidth="1.6" opacity="0.45" />
      </svg>
    </span>
  );
});

/** Continuously, perfectly centered spinning glazed donut with colorful sprinkles (1:1 24px viewBox). */
export const NutritionDonutIcon = memo(function NutritionDonutIcon({ title }: { title?: string } = {}) {
  return (
    <span className={`${styles.iconShell} ${styles.nutritionIcon}`} title={title} aria-hidden="true">
      <svg className={styles.donutSvg} viewBox="0 0 24 24" width="24" height="24" fill="none">
        {/* Dough ring centered at exact (12, 12) */}
        <circle cx="12" cy="12" r="9.2" fill="color-mix(in srgb, #d4a017 22%, transparent)" stroke="#d4a017" strokeWidth="1.6" />
        {/* Glaze wave */}
        <path
          d="M3.4 11.2c1.2 1.8 2.6 1.8 3.8 0s2.7-1.7 4 0 2.8 1.8 4.2 0 2.7-1.5 5.2.3A9.2 9.2 0 0 0 3.4 11.2Z"
          fill="color-mix(in srgb, #e07a2f 42%, transparent)"
          stroke="#e07a2f"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        {/* Sprinkles */}
        <line x1="7.5" y1="6.8" x2="9.1" y2="6.1" stroke="#63c7a2" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="14.2" y1="5.7" x2="15.8" y2="6.8" stroke="#eef2f0" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="17.1" y1="9.6" x2="18.3" y2="10.9" stroke="#68b4c2" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="6.4" y1="14.8" x2="7.9" y2="16.1" stroke="#e07a2f" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="14.5" y1="17.4" x2="16.3" y2="16.6" stroke="#63c7a2" strokeWidth="1.6" strokeLinecap="round" />
        {/* Center hole at exact (12, 12) */}
        <circle cx="12" cy="12" r="3.1" fill="var(--surface-1, #151a1b)" stroke="#d4a017" strokeWidth="1.5" />
      </svg>
    </span>
  );
});

/** Expressive animated barbell overhead press icon with locked shoulder-to-bar kinematics (1:1 24px viewBox). */
export const MovementBarbellIcon = memo(function MovementBarbellIcon({ title }: { title?: string } = {}) {
  return (
    <span className={`${styles.iconShell} ${styles.movementIcon}`} title={title} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        {/* Arms pinned to shoulders (y=15.0) and barbell grip (y=10.2); scales 1 -> 2 in lockstep with translateY(0 -> -4.8px) */}
        <g className={styles.lifterArms}>
          <path d="M8.6 15 Q6.2 13.2 7.5 10.2" strokeWidth="1.85" vectorEffect="non-scaling-stroke" />
          <path d="M15.4 15 Q17.8 13.2 16.5 10.2" strokeWidth="1.85" vectorEffect="non-scaling-stroke" />
        </g>
        {/* Moving barbell + grip points centered at y=10.2 */}
        <g className={styles.barbellGroup}>
          <line x1="2.2" y1="10.2" x2="21.8" y2="10.2" stroke="#c3caff" strokeWidth="2" />
          <rect x="3.5" y="7.5" width="2.3" height="5.4" rx="0.8" fill="currentColor" stroke="none" />
          <rect x="18.2" y="7.5" width="2.3" height="5.4" rx="0.8" fill="currentColor" stroke="none" />
          <rect x="1.5" y="8.5" width="1.5" height="3.4" rx="0.6" fill="currentColor" stroke="none" opacity="0.78" />
          <rect x="21" y="8.5" width="1.5" height="3.4" rx="0.6" fill="currentColor" stroke="none" opacity="0.78" />
          <circle cx="7.5" cy="10.2" r="1.15" fill="#c3caff" stroke="none" />
          <circle cx="16.5" cy="10.2" r="1.15" fill="#c3caff" stroke="none" />
        </g>
        {/* Lifter head, shoulders (y=15.0), torso, and legs */}
        <circle cx="12" cy="12.5" r="1.65" fill="currentColor" stroke="none" />
        <line x1="8.6" y1="15" x2="15.4" y2="15" strokeWidth="2" />
        <line x1="12" y1="15" x2="12" y2="18.8" strokeWidth="2" />
        <path d="M9.6 22 12 18.8 14.4 22" strokeWidth="1.85" />
      </svg>
    </span>
  );
});

/** Alternating animated walking footprints icon for Steps (1:1 24px viewBox). */
export const StepsFootprintsIcon = memo(function StepsFootprintsIcon({ title }: { title?: string } = {}) {
  return (
    <span className={`${styles.iconShell} ${styles.stepsIcon}`} title={title} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" stroke="none">
        {/* Left footprint */}
        <g className={styles.stepLeft}>
          <ellipse cx="8.1" cy="11.2" rx="2.35" ry="3.7" transform="rotate(-11 8.1 11.2)" />
          <ellipse cx="8.9" cy="16.9" rx="1.65" ry="2.05" transform="rotate(-8 8.9 16.9)" opacity="0.88" />
        </g>
        {/* Right footprint (slightly ahead) */}
        <g className={styles.stepRight}>
          <ellipse cx="15.9" cy="7.9" rx="2.35" ry="3.7" transform="rotate(11 15.9 7.9)" />
          <ellipse cx="15.1" cy="13.6" rx="1.65" ry="2.05" transform="rotate(8 15.1 13.6)" opacity="0.88" />
        </g>
      </svg>
    </span>
  );
});

/** Animated briefcase with a ticking clock badge for Work activity (1:1 24px viewBox). */
export const WorkBriefcaseIcon = memo(function WorkBriefcaseIcon({ title }: { title?: string } = {}) {
  return (
    <span className={`${styles.iconShell} ${styles.workIcon}`} title={title} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {/* Handle */}
        <path d="M9 7V5.4c0-.8.6-1.4 1.4-1.4h3.2c.8 0 1.4.6 1.4 1.4V7" />
        {/* Briefcase body */}
        <rect x="3" y="7" width="18" height="13" rx="2.6" fill="color-mix(in srgb, currentColor 12%, transparent)" />
        {/* Mid clasp line */}
        <path d="M3 12.2h18" opacity="0.55" />
        {/* Animated center badge / clock hand */}
        <circle cx="12" cy="12.2" r="2.6" fill="var(--surface-2, #171d1b)" stroke="currentColor" strokeWidth="1.4" />
        <g className={styles.workClockHand}>
          <line x1="12" y1="12.2" x2="12" y2="10.4" stroke="#8ad8d6" strokeWidth="1.5" />
        </g>
        <line x1="12" y1="12.2" x2="13.2" y2="12.2" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </span>
  );
});

/** Gently rocking crescent moon with rising animated Zzz letters and sparkling star (1:1 24px viewBox). */
export const SleepMoonIcon = memo(function SleepMoonIcon({ title }: { title?: string } = {}) {
  return (
    <span className={`${styles.iconShell} ${styles.sleepIcon}`} title={title} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path
          className={styles.moonBody}
          d="M15.6 15.2A6.2 6.2 0 0 1 8.8 8.4a6.5 6.5 0 1 0 6.8 6.8Z"
          fill="color-mix(in srgb, currentColor 24%, transparent)"
        />
        {/* Rising Z letters */}
        <path className={styles.sleepZ1} d="M14.2 8.2h2.7l-2.7 3h2.7" stroke="#c0b6ff" strokeWidth="1.5" />
        <path className={styles.sleepZ2} d="M17.4 4.2h3.1l-3.1 3.4h3.1" stroke="#a699f5" strokeWidth="1.5" />
      </svg>
    </span>
  );
});

/** Bold, unmistakable lub-dub beating heart synced to resting BPM + live ECG wave trace. */
export const BeatingHeartIcon = memo(function BeatingHeartIcon({ bpm, title }: { bpm: number | null; title?: string }) {
  const clampedBpm = typeof bpm === "number" && Number.isFinite(bpm)
    ? Math.min(100, Math.max(45, bpm))
    : 60;
  const periodSec = Number((60 / clampedBpm).toFixed(2));
  const active = bpm !== null;

  return (
    <span
      className={`${styles.iconShell} ${styles.heartIcon}`}
      data-beating={active ? "true" : undefined}
      style={{ ["--beat-duration" as string]: `${periodSec}s` }}
      title={title}
      aria-hidden="true"
    >
      <span className={styles.heartWaveRing} />
      <svg className={styles.heartSvg} viewBox="0 0 28 28" width="28" height="28" fill="currentColor">
        <path d="M14 24.4c-.36 0-.72-.14-.98-.38C8.1 19.6 4.4 16.1 4.4 11.1c0-3.35 2.6-5.9 5.85-5.9 1.8 0 3.45.85 3.75 2.1.3-1.25 1.95-2.1 3.75-2.1 3.25 0 5.85 2.55 5.85 5.9 0 5-3.7 8.5-8.62 12.92-.26.24-.62.38-.98.38Z" />
      </svg>
    </span>
  );
});

/** Subtle animated ECG heartbeat trace line for the Resting Heart Rate card. */
export const HeartEcgTrace = memo(function HeartEcgTrace({ bpm, title }: { bpm: number | null; title?: string }) {
  if (bpm === null) return null;
  const clampedBpm = Math.min(100, Math.max(45, bpm));
  const periodSec = Number((60 / clampedBpm).toFixed(2));
  return (
    <svg
      className={styles.ecgSvg}
      viewBox="0 0 96 28"
      width="96"
      height="28"
      fill="none"
      aria-hidden="true"
      style={{ ["--beat-duration" as string]: `${periodSec}s` }}
    >
      {title && <title>{title}</title>}
      <path
        className={styles.ecgBaseline}
        d="M2 15h24l5-4 4 9 6-17 5 22 4-10h44"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.2"
      />
      <path
        className={styles.ecgPulse}
        d="M2 15h24l5-4 4 9 6-17 5 22 4-10h44"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});
