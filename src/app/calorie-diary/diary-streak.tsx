import { ukDayCount } from "./diary-shared";
import styles from "./diary.module.css";

// The flame icon has an outer body and an inner core, colored separately so the streak can change color by level.
const FLAME_OUTER = "M13.5.67s.74 2.65.74 4.8c0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14c0 4.42 3.58 8 8 8s8-3.58 8-8C20 8.61 17.41 3.8 13.5.67z";

const FLAME_INNER = "M11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.29.59 2.65.59 4.04 0 2.65-2.15 4.8-4.8 4.8z";

const FLAME_SIZES = ["2.1rem", "2.4rem", "2.7rem", "3rem", "3.3rem", "3.6rem"];

// Streak level: the flame grows and changes color as the run of days with entries gets longer.
function flameLevel(streak: number): number {
  if (streak <= 0) return 0;
  if (streak < 3) return 1;
  if (streak < 7) return 2;
  if (streak < 14) return 3;
  if (streak < 30) return 4;
  return 5;
}

export function StreakBadge({ streak, uk }: { streak: number; uk: boolean }) {
  const level = flameLevel(streak);
  const title = uk ? `${streak} ${ukDayCount(streak)} поспіль` : `${streak} ${streak === 1 ? "day" : "days"} in a row`;
  const hint = streak === 0
    ? (uk ? "Внесіть хоча б одну страву сьогодні, щоб почати серію." : "Log at least one food today to start a streak.")
    : (uk ? "Кожен день із записами додає одиницю." : "Each day with entries adds one.");
  return (
    <div className={styles.streak}>
      <span className={styles.flame} data-level={level} style={{ width: FLAME_SIZES[level], height: FLAME_SIZES[level] }} aria-hidden="true">
        <svg viewBox="0 0 24 24" focusable="false">
          <path className={styles.flameOuter} d={FLAME_OUTER} />
          <path className={styles.flameInner} d={FLAME_INNER} />
        </svg>
        <span className={styles.flameCount}>{streak}</span>
      </span>
      <div className={styles.streakText}>
        <strong>{title}</strong>
        <span>{hint}</span>
      </div>
    </div>
  );
}
