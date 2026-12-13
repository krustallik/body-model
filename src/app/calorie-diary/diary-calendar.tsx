import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import styles from "./diary.module.css";

// Day picker popover. Days with at least one entry are marked; days without entries stay plain.
export function DayCalendar({ value, month, logged, loading, uk, intlLocale, onMonthChange, onPick }: {
  value: string; month: string; logged: ReadonlySet<string>; loading: boolean; uk: boolean; intlLocale: string;
  onMonthChange: (month: string) => void; onPick: (date: string) => void;
}) {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  // Weeks start on Monday.
  const leadingBlanks = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
  const today = todayInCalendarTimeZone();
  const monthTitle = new Intl.DateTimeFormat(intlLocale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, monthNumber - 1, 15)));
  const weekdays = uk ? ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"] : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
  const previousMonth = addCalendarDays(`${month}-01`, -1).slice(0, 7);
  const nextMonth = addCalendarDays(`${month}-${String(daysInMonth).padStart(2, "0")}`, 1).slice(0, 7);
  const dayLabel = (iso: string) => new Intl.DateTimeFormat(intlLocale, { dateStyle: "full", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
  const days = Array.from({ length: daysInMonth }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);

  return (
    <div className={styles.calendar} role="dialog" aria-label={uk ? "Календар записів" : "Diary calendar"}>
      <div className={styles.calendarHeader}>
        <button type="button" className={styles.stepButton} onClick={() => onMonthChange(previousMonth)} aria-label={uk ? "Попередній місяць" : "Previous month"}>‹</button>
        <strong className={styles.calendarTitle}>{monthTitle}</strong>
        <button type="button" className={styles.stepButton} onClick={() => onMonthChange(nextMonth)} aria-label={uk ? "Наступний місяць" : "Next month"}>›</button>
      </div>
      <div className={styles.calendarWeekdays} aria-hidden="true">
        {weekdays.map((label) => <span key={label}>{label}</span>)}
      </div>
      <div className={styles.calendarGrid}>
        {Array.from({ length: leadingBlanks }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
        {days.map((iso) => {
          const has = logged.has(iso);
          const selected = iso === value;
          return (
            <button
              key={iso}
              type="button"
              className={styles.calDay}
              data-logged={has || undefined}
              data-today={iso === today || undefined}
              aria-current={selected ? "date" : undefined}
              autoFocus={selected}
              aria-label={`${dayLabel(iso)}${has ? (uk ? ", є записи" : ", has entries") : ""}`}
              onClick={() => onPick(iso)}
            >
              {Number(iso.slice(8))}
            </button>
          );
        })}
      </div>
      <p className={styles.calendarLegend}>
        <span className={styles.legendDot} aria-hidden="true" />
        <span>{uk ? "Крапка — є записи. Рамка — сьогодні." : "Dot — has entries. Frame — today."}</span>
        {loading && <span role="status">{uk ? " Оновлюємо…" : " Updating…"}</span>}
      </p>
    </div>
  );
}
