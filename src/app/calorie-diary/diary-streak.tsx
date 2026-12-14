import type { CSSProperties } from "react";
import { ukDayCount, type StreakState } from "./diary-shared";
import { flameLook } from "./diary-streak-flame";
import styles from "./diary.module.css";

// The flame icon has an outer body and an inner core, colored separately so the streak can change color by level.
const FLAME_OUTER = "M13.5.67s.74 2.65.74 4.8c0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14c0 4.42 3.58 8 8 8s8-3.58 8-8C20 8.61 17.41 3.8 13.5.67z";

const FLAME_INNER = "M11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.29.59 2.65.59 4.04 0 2.65-2.15 4.8-4.8 4.8z";

/** A sad face with tears, drawn over the flame while the streak is alive but nothing was logged today. */
function CryingFace() {
  return (
    <g>
      <path className={styles.flameBrow} d="M7.4 10.9 10.6 9.7M16.6 10.9 13.4 9.7" />
      <ellipse cx="9.4" cy="12.6" rx="1.6" ry="1.9" fill="#fff" />
      <ellipse cx="14.6" cy="12.6" rx="1.6" ry="1.9" fill="#fff" />
      <circle cx="9.4" cy="13.2" r=".85" fill="#2a1410" />
      <circle cx="14.6" cy="13.2" r=".85" fill="#2a1410" />
      <path className={styles.flameMouth} d="M9.6 18.4q2.4-2.5 4.8 0" />
      <path className={styles.tear} d="M8.3 14.6q.9 1.5 0 2.2-.9-.7 0-2.2z" />
      <path className={`${styles.tear} ${styles.tearLate}`} d="M15.7 14.6q.9 1.5 0 2.2-.9-.7 0-2.2z" />
    </g>
  );
}

/** A charred, burnt-out flame with a little smoke and a few dying embers. */
function BurntFlame() {
  return (
    <g>
      <path className={`${styles.smoke}`} d="M12 3.2q-1.6-1.2 0-2.6t0-2.4" />
      <path className={`${styles.smoke} ${styles.smokeLate}`} d="M15.4 4.4q-1.4-1 0-2.2t0-2.2" />
      <g transform="translate(2.4 3.2) scale(.8)">
        <path d={FLAME_OUTER} fill="#2b2523" />
        <path d={FLAME_INNER} fill="#3d3532" />
        <path d="M9 13.5 11 16M15.5 12.2 14 15.6" stroke="#171211" strokeWidth=".7" strokeLinecap="round" fill="none" />
      </g>
      <ellipse cx="12" cy="22.2" rx="7.4" ry="1.5" fill="#403a37" />
      <circle className={styles.ember} cx="9.6" cy="20.9" r=".55" />
      <circle className={`${styles.ember} ${styles.emberLate}`} cx="14.6" cy="21.2" r=".45" />
    </g>
  );
}

function streakText(streak: number, state: StreakState, idleDays: number | null, uk: boolean): { title: string; hint: string } {
  const days = uk ? `${streak} ${ukDayCount(streak)} поспіль` : `${streak} ${streak === 1 ? "day" : "days"} in a row`;
  if (state === "burnt") {
    return {
      title: uk ? "Серія згоріла" : "The streak burned out",
      hint: uk ? "Два дні без записів. Запишіть щось, щоб почати нову серію." : "Two days without entries. Log something to start a new streak.",
    };
  }
  if (state === "crying") {
    return {
      title: days,
      hint: idleDays !== null && idleDays >= 2
        ? (uk ? "Вогник плаче: вже два дні без записів. Запишіть щось сьогодні, інакше він згорить." : "The flame is crying: two days without entries. Log something today or it burns out.")
        : (uk ? "Вогник сумує: сьогодні ще немає записів. Запишіть щось, поки він не згорів." : "The flame is sad: nothing logged today yet. Log something before it burns out."),
    };
  }
  if (state === "none" || streak === 0) {
    return { title: days, hint: uk ? "Внесіть хоча б одну страву сьогодні, щоб почати серію." : "Log at least one food today to start a streak." };
  }
  return {
    title: days,
    hint: uk ? "Кожен день із записами додає одиницю. Вогник росте й червоніє кожні 10 днів, до 100." : "Each day with entries adds one. Every 10 days the flame grows and turns redder, up to 100 days.",
  };
}

export function StreakBadge({ streak, state, idleDays, uk }: { streak: number; state: StreakState; idleDays: number | null; uk: boolean }) {
  const crying = state === "crying";
  const burnt = state === "burnt";
  const look = flameLook(burnt ? 0 : streak);
  const { title, hint } = streakText(streak, state, idleDays, uk);
  const style = {
    width: `${burnt ? 3 : look.sizeRem}rem`,
    height: `${burnt ? 3 : look.sizeRem}rem`,
    "--flame-outer": look.outer,
    "--flame-inner": look.inner,
    "--flame-glow": crying || burnt ? 0 : look.glow,
  } as CSSProperties;
  return (
    <div className={styles.streak} data-state={state} title={hint}>
      <span className={styles.flame} data-tier={look.tier} data-state={state} data-flicker={(!crying && !burnt && look.flicker) || undefined} style={style} aria-hidden="true">
        <svg viewBox="0 0 24 24" focusable="false">
          {burnt ? <BurntFlame /> : (
            <>
              <path className={styles.flameOuter} d={FLAME_OUTER} />
              <path className={styles.flameInner} d={FLAME_INNER} />
              {crying && <CryingFace />}
            </>
          )}
        </svg>
        {!crying && !burnt && <span className={styles.flameCount}>{streak}</span>}
      </span>
      <div className={styles.streakText}>
        <strong>{title}</strong>
        <span>{hint}</span>
      </div>
    </div>
  );
}
