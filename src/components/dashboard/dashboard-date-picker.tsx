"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { addCalendarDays } from "@/modules/days/calendar-range";
import { formatCalendarDay } from "@/modules/days/metric-format";
import styles from "./dashboard-date-picker.module.css";

function parseIsoDate(date: string): { year: number; month: number; day: number } {
  const [y, m, d] = date.split("-").map(Number);
  return { year: y || 2026, month: m || 1, day: d || 1 };
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const utc = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1 };
}

type CalendarCell = {
  date: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  disabled: boolean;
};

function buildMonthGrid(year: number, month: number, maxDate: string): CalendarCell[] {
  const firstOfMonth = new Date(Date.UTC(year, month - 1, 1));
  // Monday-first offset: Mon=0 .. Sun=6
  const startOffset = (firstOfMonth.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const cells: CalendarCell[] = [];
  for (let index = 0; index < totalCells; index += 1) {
    const utc = new Date(Date.UTC(year, month - 1, 1 - startOffset + index));
    const y = utc.getUTCFullYear();
    const m = utc.getUTCMonth() + 1;
    const d = utc.getUTCDate();
    const iso = formatIsoDate(y, m, d);
    cells.push({
      date: iso,
      dayNumber: d,
      inCurrentMonth: y === year && m === month,
      disabled: iso > maxDate,
    });
  }
  return cells;
}

const WEEKDAYS_UK = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"] as const;
const WEEKDAYS_EN = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;

export const DashboardDatePicker = memo(function DashboardDatePicker({
  selectedDate,
  todayDate,
  intlLocale,
  uk,
  workoutDates,
  onSelectDate,
}: {
  selectedDate: string;
  todayDate: string;
  intlLocale: string;
  uk: boolean;
  workoutDates?: ReadonlySet<string>;
  onSelectDate: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const initialMonth = parseIsoDate(selectedDate);
  const [viewYear, setViewYear] = useState(initialMonth.year);
  const [viewMonth, setViewMonth] = useState(initialMonth.month);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isViewingToday = selectedDate === todayDate;
  const todayParts = parseIsoDate(todayDate);
  const canGoNextMonth = viewYear < todayParts.year || (viewYear === todayParts.year && viewMonth < todayParts.month);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const monthLabel = useMemo(() => {
    const raw = new Intl.DateTimeFormat(intlLocale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(viewYear, viewMonth - 1, 1)));
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }, [intlLocale, viewMonth, viewYear]);

  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth, todayDate), [todayDate, viewMonth, viewYear]);
  const weekdays = uk ? WEEKDAYS_UK : WEEKDAYS_EN;

  const dayLabel = (date: string) => formatCalendarDay(date, intlLocale);

  const toggleOpen = () => {
    if (!open) {
      const parsed = parseIsoDate(selectedDate);
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
    }
    setOpen((prev) => !prev);
  };

  const pickDate = (date: string) => {
    onSelectDate(date);
    setOpen(false);
  };

  return (
    <div className={styles.wrapper} ref={containerRef}>
      <div className={styles.stepper} role="group" aria-label={uk ? "Вибір дати огляду" : "Choose snapshot date"}>
        <button
          type="button"
          className={styles.stepButton}
          aria-label={uk ? "Попередній день" : "Previous day"}
          title={uk ? `Попередній день (${dayLabel(addCalendarDays(selectedDate, -1))})` : `Previous day (${dayLabel(addCalendarDays(selectedDate, -1))})`}
          onClick={() => onSelectDate(addCalendarDays(selectedDate, -1))}
        >
          ‹
        </button>
        <button
          type="button"
          className={styles.dateTrigger}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={uk ? `Вибрати дату (${dayLabel(selectedDate)})` : `Pick date (${dayLabel(selectedDate)})`}
          title={uk ? `Відкрити календар і вибрати дату (зараз: ${dayLabel(selectedDate)})` : `Open calendar to pick any date (current: ${dayLabel(selectedDate)})`}
          onClick={toggleOpen}
        >
          <svg
            className={styles.calendarIcon}
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="12" height="11" rx="2" />
            <line x1="2" y1="6.5" x2="14" y2="6.5" />
            <line x1="5.2" y1="1.6" x2="5.2" y2="4.2" />
            <line x1="10.8" y1="1.6" x2="10.8" y2="4.2" />
          </svg>
          <time className={styles.dateText} dateTime={selectedDate}>{dayLabel(selectedDate)}</time>
        </button>
        <button
          type="button"
          className={styles.stepButton}
          aria-label={uk ? "Наступний день" : "Next day"}
          title={isViewingToday
            ? (uk ? "Сьогодні — остання доступна дата" : "Today is the latest available date")
            : (uk ? `Наступний день (${dayLabel(addCalendarDays(selectedDate, 1))})` : `Next day (${dayLabel(addCalendarDays(selectedDate, 1))})`)}
          disabled={isViewingToday}
          onClick={() => onSelectDate(addCalendarDays(selectedDate, 1))}
        >
          ›
        </button>
      </div>

      {open && (
        <div
          className={styles.popover}
          role="dialog"
          aria-label={uk ? "Календар вибору дати" : "Date picker calendar"}
        >
          <div className={styles.calHeader}>
            <button
              type="button"
              className={styles.monthNavBtn}
              aria-label={uk ? "Попередній місяць" : "Previous month"}
              title={uk ? "Попередній місяць" : "Previous month"}
              onClick={() => {
                const next = shiftMonth(viewYear, viewMonth, -1);
                setViewYear(next.year);
                setViewMonth(next.month);
              }}
            >
              ‹
            </button>
            <strong className={styles.monthLabel}>{monthLabel}</strong>
            <button
              type="button"
              className={styles.monthNavBtn}
              aria-label={uk ? "Наступний місяць" : "Next month"}
              title={canGoNextMonth ? (uk ? "Наступний місяць" : "Next month") : (uk ? "Поточний місяць — останній доступний" : "Current month is the latest available")}
              disabled={!canGoNextMonth}
              onClick={() => {
                const next = shiftMonth(viewYear, viewMonth, 1);
                setViewYear(next.year);
                setViewMonth(next.month);
              }}
            >
              ›
            </button>
          </div>

          <div className={styles.weekdays} aria-hidden="true">
            {weekdays.map((day) => <span key={day}>{day}</span>)}
          </div>

          <div className={styles.grid}>
            {cells.map((cell) => {
              const isSelected = cell.date === selectedDate;
              const isToday = cell.date === todayDate;
              const hasWorkout = workoutDates?.has(cell.date) ?? false;
              return (
                <button
                  key={cell.date}
                  type="button"
                  className={styles.dayCell}
                  disabled={cell.disabled}
                  data-outside={!cell.inCurrentMonth ? "true" : undefined}
                  data-today={isToday ? "true" : undefined}
                  data-selected={isSelected ? "true" : undefined}
                  title={cell.disabled
                    ? (uk ? `${dayLabel(cell.date)}, майбутня дата` : `${dayLabel(cell.date)}, future date`)
                    : `${dayLabel(cell.date)}${isToday ? (uk ? " · Сьогодні" : " · Today") : ""}${hasWorkout ? (uk ? " · Є тренування" : " · Workout recorded") : ""}`}
                  aria-label={dayLabel(cell.date)}
                  aria-pressed={isSelected}
                  onClick={() => pickDate(cell.date)}
                >
                  <span>{cell.dayNumber}</span>
                  {hasWorkout && <i className={styles.workoutDot} aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          <div className={styles.calFooter}>
            <button
              type="button"
              className={styles.todayBtn}
              disabled={isViewingToday}
              onClick={() => pickDate(todayDate)}
            >
              {uk ? "Сьогодні" : "Today"}
            </button>
            <button
              type="button"
              className={styles.closeBtn}
              onClick={() => setOpen(false)}
            >
              {uk ? "Закрити" : "Close"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
