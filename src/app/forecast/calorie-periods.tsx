import { useId } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import { addCalendarDays, formatDate, formatValue, type PlanValues } from "@/modules/model-forecast/forecast-ui";
import type { RecentIntake } from "@/modules/model-forecast/recent-habits";
import {
  isCaloriePeriodComplete,
  MAX_CALORIE_PERIODS,
  weekAverageKcal,
  type CaloriePeriod,
  type CalorieSchedule,
} from "@/modules/planning-scenario/calorie-schedule";
import { NumberField, OptionalNumberField } from "./number-field";
import styles from "./forecast.module.css";
import own from "./calorie-periods.module.css";

function PeriodRow({ period, index, today, lastDate, uk, onChange, onRemove }: {
  period: CaloriePeriod; index: number; today: string; lastDate: string; uk: boolean;
  onChange: (period: CaloriePeriod) => void; onRemove: () => void;
}) {
  const dateId = useId();
  return <li className={own.period}>
    <div className={styles.formGrid}>
      <div className={styles.field}>
        <div className={styles.fieldLabel}><label htmlFor={dateId}>{uk ? "З дати" : "From"}</label></div>
        <input id={dateId} type="date" value={period.from} min={addCalendarDays(today, 1)} required onChange={(event) => onChange({ ...period, from: event.currentTarget.value })} />
      </div>
      <NumberField label={uk ? "Енергія з цієї дати" : "Energy from this date"} unit={uk ? "ккал" : "kcal"} value={period.caloriesKcal} max={20000} onChange={(caloriesKcal) => onChange({ ...period, caloriesKcal })} />
      <OptionalNumberField label={uk ? "Вихідні з цієї дати" : "Weekends from this date"} unit={uk ? "ккал" : "kcal"} placeholder={uk ? "як у будні" : "same as weekdays"} value={period.weekendCaloriesKcal} max={20000} onChange={(weekendCaloriesKcal) => onChange({ ...period, weekendCaloriesKcal })} />
      <button type="button" className={`${styles.resetButton} ${own.remove}`} aria-label={uk ? `Прибрати період ${index + 1}` : `Remove period ${index + 1}`} onClick={onRemove}>{uk ? "Прибрати" : "Remove"}</button>
    </div>
    {!isCaloriePeriodComplete(period)
      ? <p className={own.note} role="alert">{uk ? "Вкажіть дату й калорії." : "Enter a date and calories."}</p>
      : period.from > lastDate && <p className={own.note}>{uk ? "Починається після кінця прогнозу." : "Starts after the forecast ends."}</p>}
  </li>;
}

/** Weekend calories, later calorie periods, and the plan next to what was really eaten. */
export function CaloriePeriods({ plan, schedule, intake, today, horizonDays, locale, onChange }: {
  plan: PlanValues; schedule: CalorieSchedule; intake: RecentIntake | null; today: string; horizonDays: number;
  locale: Locale; onChange: (schedule: CalorieSchedule) => void;
}) {
  const uk = locale === "uk";
  const lastDate = addCalendarDays(today, horizonDays - 1);
  const setPeriods = (periods: CaloriePeriod[]) => onChange({ ...schedule, periods });
  function addPeriod() {
    const previous = schedule.periods.at(-1);
    const from = addCalendarDays(previous && previous.from >= today ? previous.from : today, 14);
    setPeriods([...schedule.periods, { from, caloriesKcal: previous?.caloriesKcal ?? plan.caloriesKcal, weekendCaloriesKcal: null }]);
  }
  function removePeriod(index: number) {
    const { from } = schedule.periods[index]!;
    const when = from ? formatDate(from, undefined, locale) : "";
    if (!window.confirm(uk ? `Прибрати період калорій ${when ? `з ${when}` : ""}?` : `Remove the calorie period ${when ? `from ${when}` : ""}?`)) return;
    setPeriods(schedule.periods.filter((_, position) => position !== index));
  }
  const planAverage = weekAverageKcal(plan.caloriesKcal, schedule.weekendCaloriesKcal);
  const kcal = (value: number | null) => (value === null || !Number.isFinite(value) ? "—" : formatValue(value, "kcal", locale));
  const gap = intake ? Math.round(intake.averageKcal - planAverage) : 0;
  return <>
    <div className={`${styles.formGrid} ${own.weekend}`}>
      <OptionalNumberField label={uk ? "Енергія у вихідні" : "Weekend energy"} unit={uk ? "ккал" : "kcal"} placeholder={uk ? "як у будні" : "same as weekdays"} help={uk ? "Субота й неділя. Порожнє поле означає ті самі калорії, що й у будні. Макроси змінюються пропорційно." : "Saturday and Sunday. An empty field means the weekday calories. Macros scale with them."} value={schedule.weekendCaloriesKcal} max={20000} onChange={(weekendCaloriesKcal) => onChange({ ...schedule, weekendCaloriesKcal })} />
    </div>
    {schedule.periods.length > 0 && <ol className={own.periods}>
      {schedule.periods.map((period, index) => <PeriodRow key={index} period={period} index={index} today={today} lastDate={lastDate} uk={uk}
        onChange={(next) => setPeriods(schedule.periods.map((current, position) => (position === index ? next : current)))}
        onRemove={() => removePeriod(index)} />)}
    </ol>}
    {schedule.periods.length < MAX_CALORIE_PERIODS && <button type="button" className={`${styles.resetButton} ${own.add}`} onClick={addPeriod}>{uk ? "Додати період з іншими калоріями" : "Add a period with other calories"}</button>}
    {intake && <div className={own.compare}>
      <table>
        <caption>{uk ? `План і факт, ккал на день (факт: останні ${intake.days} повних днів)` : `Plan and actual, kcal per day (actual: last ${intake.days} complete days)`}</caption>
        <thead><tr><td /><th scope="col">{uk ? "План" : "Plan"}</th><th scope="col">{uk ? "Факт" : "Actual"}</th></tr></thead>
        <tbody>
          <tr><th scope="row">{uk ? "Будні" : "Weekdays"}</th><td>{kcal(plan.caloriesKcal)}</td><td>{kcal(intake.weekdayKcal)}</td></tr>
          <tr><th scope="row">{uk ? "Вихідні" : "Weekends"}</th><td>{kcal(schedule.weekendCaloriesKcal ?? plan.caloriesKcal)}</td><td>{kcal(intake.weekendKcal)}</td></tr>
          <tr><th scope="row">{uk ? "Середнє" : "Average"}</th><td>{kcal(planAverage)}</td><td>{kcal(intake.averageKcal)}</td></tr>
        </tbody>
      </table>
      {Math.abs(gap) >= 100 && <p className={own.note}>{uk
        ? `Останнім часом ви їли на ${kcal(Math.abs(gap))} на день ${gap > 0 ? "більше" : "менше"}, ніж у плані. Якщо так триватиме, вага розійдеться з прогнозом.`
        : `Lately you ate ${kcal(Math.abs(gap))} a day ${gap > 0 ? "more" : "less"} than this plan. If that continues, your weight will drift from the forecast.`}</p>}
    </div>}
  </>;
}
