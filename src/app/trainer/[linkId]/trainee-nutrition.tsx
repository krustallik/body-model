"use client";

import { useState } from "react";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { isMealSlot, MEAL_SLOT_LABELS, MEAL_SLOTS } from "@/modules/calorie-diary/meal-slots";
import { isUnit, unitLabel } from "@/modules/calorie-diary/units";
import { portionUnitName } from "@/modules/food-catalog/portion-units";
import { averageDailyKcal } from "@/modules/trainer/trainer-nutrition";
import type { SharedNutrients, TraineeFoodEntryDto, TraineeNutritionDayDto, TraineeNutritionDto } from "@/modules/trainer/trainer.contract";
import { countWord, dayText, daysWord, numberText, weekStart } from "../trainer-format";
import { useTrainerRead } from "../use-trainer-read";
import styles from "../trainer.module.css";

type Macro = "proteinG" | "fatG" | "carbsG";
const MACROS: ReadonlyArray<{ key: Macro; kind: string; label: readonly [string, string] }> = [
  { key: "proteinG", kind: "protein", label: ["Білки", "Protein"] },
  { key: "fatG", kind: "fat", label: ["Жири", "Fat"] },
  { key: "carbsG", kind: "carbs", label: ["Вуглеводи", "Carbs"] },
];

/** The share of the goal in percent for a meter, capped at the full width. */
function share(value: number | null, target: number | null): number | null {
  return value === null || target === null || target <= 0 ? null : Math.min(100, Math.round((value / target) * 100));
}

function amountText(entry: TraineeFoodEntryDto, uk: boolean): string {
  if (entry.quick) return uk ? "швидкий запис" : "quick entry";
  const amount = `${numberText(entry.amount, uk, 1)} ${isUnit(entry.unit) ? unitLabel(entry.unit, uk) : entry.unit}`;
  return entry.portionLabel === null || entry.portionCount === null ? amount : `${numberText(entry.portionCount, uk, 1)} × ${portionUnitName(entry.portionLabel, uk)} (${amount})`;
}

export function TraineeNutrition({ base, uk }: { base: string; uk: boolean }) {
  const today = todayInCalendarTimeZone();
  const [from, setFrom] = useState(() => weekStart(today));
  const [picked, setPicked] = useState<string | null>(null);
  const to = addCalendarDays(from, 6);
  const { data, error, loading, reload } = useTrainerRead<TraineeNutritionDto>(`${base}/nutrition?from=${from}&to=${to}`);
  // Like the list page: today is still being filled in, so it does not count towards the average.
  const average = averageDailyKcal(data?.days.flatMap((day) => day.totals && day.date < today ? [day.totals] : []) ?? []);
  // Without a choice the page opens on the latest day that has food.
  const selected = data?.days.find((day) => day.date === picked)
    ?? data?.days.findLast((day) => day.totals !== null)
    ?? data?.days.findLast((day) => day.date <= today);
  const kcal = uk ? "ккал" : "kcal";

  function showWeek(next: string) {
    setFrom(next);
    setPicked(null);
  }

  return (
    <div className={styles.split}>
      <section className={styles.panel} aria-label={uk ? "Тиждень" : "Week"}>
        <div className={styles.period}>
          <button type="button" onClick={() => showWeek(addCalendarDays(from, -7))} aria-label={uk ? "Попередній тиждень" : "Previous week"}>‹</button>
          <strong>{dayText(from, uk, { day: "numeric", month: "short" })} – {dayText(to, uk, { day: "numeric", month: "short" })}</strong>
          <button type="button" disabled={to >= today} onClick={() => showWeek(addCalendarDays(from, 7))} aria-label={uk ? "Наступний тиждень" : "Next week"}>›</button>
        </div>
        {loading && <p className={styles.status} role="status">{uk ? "Завантажуємо харчування…" : "Loading nutrition…"}</p>}
        {error && <p className={styles.error} role="alert">{uk ? "Не вдалося завантажити харчування." : "Could not load the nutrition."} <button type="button" className={styles.textButton} onClick={reload}>{uk ? "Повторити" : "Retry"}</button></p>}
        {data && (
          <>
            <ul className={styles.week}>
              {data.days.map((day) => {
                const calories = day.totals?.caloriesKcal ?? null;
                const filled = share(calories, data.targets.caloriesKcal);
                return (
                  <li key={day.date}>
                    <button type="button" disabled={day.date > today} aria-pressed={day.date === selected?.date} onClick={() => setPicked(day.date)}>
                      <span>{dayText(day.date, uk, { weekday: "short", day: "numeric" })}</span>
                      <span className={styles.meter} aria-hidden="true">{filled !== null && <span style={{ width: `${filled}%` }} />}</span>
                      <span className={styles.weekValue}>{day.totals ? `${numberText(calories, uk)} ${kcal}` : day.date > today ? "" : (uk ? "немає даних" : "no data")}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className={styles.weekAverage}>
              {average.averageKcal === null
                ? (uk ? "Завершених днів із даними про їжу немає." : "No finished day with food data.")
                : uk
                  ? `В середньому ${numberText(average.averageKcal, true)} ккал за ${average.daysWithData} ${countWord(average.daysWithData, true, ["завершений день", "завершені дні", "завершених днів"], ["", ""])}`
                  : `Average ${numberText(average.averageKcal, false)} kcal over ${average.daysWithData} finished ${daysWord(average.daysWithData, false)}`}
              {data.targets.caloriesKcal !== null && (uk ? `, ціль ${numberText(data.targets.caloriesKcal, true)}` : `, goal ${numberText(data.targets.caloriesKcal, false)}`)}
            </p>
          </>
        )}
      </section>
      {data && selected && <DayPanel day={selected} targets={data.targets} uk={uk} />}
    </div>
  );
}

function DayPanel({ day, targets, uk }: { day: TraineeNutritionDayDto; targets: SharedNutrients; uk: boolean }) {
  const slots = [...MEAL_SLOTS, ...new Set(day.entries.map((entry) => entry.mealSlot).filter((slot) => !isMealSlot(slot)))];
  return (
    <section className={styles.list} aria-label={dayText(day.date, uk)}>
      <div className={styles.listHeading}>
        <h2>{dayText(day.date, uk, { weekday: "long", day: "numeric", month: "long" })}</h2>
      </div>
      {day.totals === null
        ? <p className={styles.status}>{uk ? "Немає даних про їжу за цей день." : "No food data for this day."}</p>
        : (
          <div className={styles.metrics}>
            <Metric label={uk ? "Калорії" : "Calories"} value={day.totals.caloriesKcal} target={targets.caloriesKcal} unit={uk ? "ккал" : "kcal"} kind="energy" uk={uk} />
            {MACROS.map((macro) => <Metric key={macro.key} label={macro.label[uk ? 0 : 1]} value={day.totals![macro.key]} target={targets[macro.key]} unit={uk ? "г" : "g"} kind={macro.kind} uk={uk} />)}
          </div>
        )}
      {day.source === "phone" && (
        <p className={styles.sourceNote}>{day.entries.length === 0
          ? (uk ? "Дані з телефона: лише сума за день, без страв." : "From the phone: only the day total, no dishes.")
          : (uk ? "Сума за день узята з телефона. Нижче записи зі щоденника, їхня сума може відрізнятися." : "The day total comes from the phone. The diary entries below may add up to a different sum.")}</p>
      )}
      {slots.map((slot) => {
        const entries = day.entries.filter((entry) => entry.mealSlot === slot);
        if (entries.length === 0) return null;
        return (
          <section key={slot} className={styles.meal}>
            <h3>{isMealSlot(slot) ? MEAL_SLOT_LABELS[slot][uk ? 0 : 1] : slot}</h3>
            <ul>
              {entries.map((entry) => (
                <li key={entry.id}>
                  <span className={styles.food}><strong>{entry.name}</strong><span>{[entry.brand, amountText(entry, uk)].filter(Boolean).join(" · ")}</span></span>
                  <span className={styles.energy}>
                    <strong>{numberText(entry.caloriesKcal, uk)} {uk ? "ккал" : "kcal"}</strong>
                    <span>{uk ? "Б" : "P"} {numberText(entry.proteinG, uk, 1)} · {uk ? "Ж" : "F"} {numberText(entry.fatG, uk, 1)} · {uk ? "В" : "C"} {numberText(entry.carbsG, uk, 1)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </section>
  );
}

function Metric({ label, value, target, unit, kind, uk }: { label: string; value: number | null; target: number | null; unit: string; kind: string; uk: boolean }) {
  const filled = share(value, target);
  return (
    <div className={styles.metric} data-kind={kind}>
      <span>{label}</span>
      <strong>{numberText(value, uk)}{value !== null && <small> {unit}</small>}</strong>
      <span className={styles.meter} aria-hidden="true">{filled !== null && <span style={{ width: `${filled}%` }} />}</span>
      <small>{target === null ? (uk ? "ціль не задана" : "no goal set") : `${uk ? "ціль" : "goal"} ${numberText(target, uk)} ${unit}`}</small>
    </div>
  );
}
