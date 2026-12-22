"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import type { StepperWorkoutDto, StrengthSessionSummaryDto } from "@/modules/training/training.types";
import { TrainingCalendarDayModal } from "./training-calendar-day-modal";
import { trainingSessionTitle } from "./training-labels";
import { updateTrainingSearchParams, useTrainingSearchParam } from "./training-url-state";
import styles from "./training.module.css";

const MAX_CALENDAR_FETCH_PAGES = 3;
const CALENDAR_PAGE_LIMIT = 100;

function monthKeyOf(date: string): { year: number; month: number } {
  const [y, m] = date.split("-").map(Number);
  return { year: y!, month: m! - 1 };
}

function isoDate(year: number, monthIndex: number, day: number): string {
  const y = String(year).padStart(4, "0");
  const m = String(monthIndex + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildMonthCells(year: number, monthIndex: number): Array<string | null> {
  const firstDow = (new Date(Date.UTC(year, monthIndex, 1)).getUTCDay() + 6) % 7; // Mon=0..Sun=6
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: Array<string | null> = [];
  for (let i = 0; i < firstDow; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(isoDate(year, monthIndex, d));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function sessionCalendarDate(session: StrengthSessionSummaryDto): string | null {
  if (session.trainingLocalDate && /^\d{4}-\d{2}-\d{2}$/.test(session.trainingLocalDate)) {
    return session.trainingLocalDate;
  }
  const raw = session.occurrenceAt ?? session.webStartedAt ?? session.webEndedAt;
  if (!raw) return null;
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return null;
  return instantToLocalDateTime(parsed, DEFAULT_TIME_ZONE).date;
}

function stepperCalendarDate(workout: StepperWorkoutDto): string | null {
  const parsed = new Date(workout.startAt);
  if (!Number.isFinite(parsed.getTime())) return null;
  return instantToLocalDateTime(parsed, DEFAULT_TIME_ZONE).date;
}

async function fetchPaginated<T>(
  baseUrl: string,
  field: "sessions" | "workouts",
  signal: AbortSignal,
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 0; page < MAX_CALENDAR_FETCH_PAGES; page += 1) {
    const offset = page * CALENDAR_PAGE_LIMIT;
    const response = await fetch(`${baseUrl}?limit=${CALENDAR_PAGE_LIMIT}&offset=${offset}`, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error(`Failed to load ${field}`);
    const body = await response.json() as Record<string, unknown>;
    const batch = Array.isArray(body[field]) ? body[field] as T[] : [];
    items.push(...batch);
    const totalCount = typeof body.totalCount === "number" ? body.totalCount : batch.length;
    if (batch.length < CALENDAR_PAGE_LIMIT || items.length >= totalCount) break;
  }
  return items;
}

export const TrainingCalendarPanel = memo(function TrainingCalendarPanel({
  uk,
  intlLocale,
  refreshVersion,
  showMatchStatus,
  stepperEnabled,
  stepperAddDisabled,
  stepperBusy,
  busySessionId,
  reconBusyId,
  stepperDrawer,
  onAddStepper,
  onDeleteSession,
  onEditStepper,
  onDeleteStepper,
  onConfirmReconciliation,
  onRejectReconciliation,
}: {
  uk: boolean;
  intlLocale: string;
  refreshVersion: number;
  showMatchStatus: boolean;
  stepperEnabled: boolean;
  stepperAddDisabled: boolean;
  stepperBusy: boolean;
  busySessionId: number | null;
  reconBusyId: number | null;
  stepperDrawer?: React.ReactNode;
  onAddStepper: (date?: string) => void;
  onDeleteSession: (sessionId: number) => void;
  onEditStepper: (workout: StepperWorkoutDto) => void;
  onDeleteStepper: (workout: StepperWorkoutDto) => void;
  onConfirmReconciliation: (workout: StepperWorkoutDto) => void;
  onRejectReconciliation: (workout: StepperWorkoutDto) => void;
}) {
  const today = todayInCalendarTimeZone();
  const todayMonth = useMemo(() => monthKeyOf(today), [today]);
  const [viewMonth, setViewMonth] = useState<{ year: number; month: number }>(todayMonth);
  const { value: dayParam, ready: dayParamReady } = useTrainingSearchParam("day");
  const selectedDay = dayParamReady && dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam) ? dayParam : null;
  const setSelectedDay = (nextDay: string | null) => {
    updateTrainingSearchParams({ day: nextDay }, true);
  };
  const [sessions, setSessions] = useState<StrengthSessionSummaryDto[]>([]);
  const [steppers, setSteppers] = useState<StepperWorkoutDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequenceRef = useRef(0);
  const userNavigatedRef = useRef(false);
  const autoFocusedRef = useRef(false);

  useEffect(() => {
    const requestId = ++sequenceRef.current;
    const controller = new AbortController();
    let active = true;

    void (async () => {
      try {
        const [loadedSessions, loadedSteppers] = await Promise.all([
          fetchPaginated<StrengthSessionSummaryDto>("/api/v1/training/sessions/recent", "sessions", controller.signal),
          fetchPaginated<StepperWorkoutDto>("/api/v1/training/stepper-workouts", "workouts", controller.signal),
        ]);
        if (!active || requestId !== sequenceRef.current) return;
        setSessions(loadedSessions);
        setSteppers(loadedSteppers);
        setError(null);
        setHasLoadedOnce(true);
        if (!userNavigatedRef.current && !autoFocusedRef.current) {
          const allDates: string[] = [];
          for (const s of loadedSessions) {
            const d = sessionCalendarDate(s);
            if (d) allDates.push(d);
          }
          for (const w of loadedSteppers) {
            const d = stepperCalendarDate(w);
            if (d) allDates.push(d);
          }
          if (allDates.length > 0) {
            autoFocusedRef.current = true;
            const todayPrefix = `${String(todayMonth.year).padStart(4, "0")}-${String(todayMonth.month + 1).padStart(2, "0")}`;
            const hasInCurrentMonth = allDates.some((d) => d.startsWith(todayPrefix));
            if (!hasInCurrentMonth) {
              allDates.sort();
              const latest = allDates[allDates.length - 1]!;
              setViewMonth(monthKeyOf(latest));
            }
          }
        }
      } catch {
        if (!active || controller.signal.aborted || requestId !== sequenceRef.current) return;
        setError(uk ? "Не вдалося завантажити календар тренувань." : "Could not load the workout calendar.");
        setHasLoadedOnce(true);
      } finally {
        if (active && requestId === sequenceRef.current) setLoading(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [refreshVersion, todayMonth.month, todayMonth.year, uk]);

  const byDate = useMemo(() => {
    const map = new Map<string, { sessions: StrengthSessionSummaryDto[]; steppers: StepperWorkoutDto[] }>();
    const ensure = (date: string) => {
      let bucket = map.get(date);
      if (!bucket) {
        bucket = { sessions: [], steppers: [] };
        map.set(date, bucket);
      }
      return bucket;
    };
    for (const session of sessions) {
      const date = sessionCalendarDate(session);
      if (date) ensure(date).sessions.push(session);
    }
    for (const workout of steppers) {
      const date = stepperCalendarDate(workout);
      if (date) ensure(date).steppers.push(workout);
    }
    return map;
  }, [sessions, steppers]);

  const cells = useMemo(() => buildMonthCells(viewMonth.year, viewMonth.month), [viewMonth.month, viewMonth.year]);
  const monthPrefix = `${String(viewMonth.year).padStart(4, "0")}-${String(viewMonth.month + 1).padStart(2, "0")}`;

  const monthCounts = useMemo(() => {
    let strengthCount = 0;
    let stepperCount = 0;
    for (const [date, bucket] of byDate.entries()) {
      if (!date.startsWith(monthPrefix)) continue;
      strengthCount += bucket.sessions.length;
      stepperCount += bucket.steppers.length;
    }
    return { strengthCount, stepperCount };
  }, [byDate, monthPrefix]);

  const monthLabel = useMemo(() => {
    const formatted = new Intl.DateTimeFormat(intlLocale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(viewMonth.year, viewMonth.month, 1)));
    return formatted.charAt(0).toUpperCase() + formatted.slice(1);
  }, [intlLocale, viewMonth.month, viewMonth.year]);

  const weekdayLabels = uk
    ? ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"]
    : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

  const isCurrentMonth = viewMonth.year === todayMonth.year && viewMonth.month === todayMonth.month;
  const maxMonth = useMemo(() => {
    let best = todayMonth;
    for (const date of byDate.keys()) {
      const mk = monthKeyOf(date);
      if (mk.year > best.year || (mk.year === best.year && mk.month > best.month)) {
        best = mk;
      }
    }
    return best;
  }, [byDate, todayMonth]);
  const canGoNext = viewMonth.year < maxMonth.year || (viewMonth.year === maxMonth.year && viewMonth.month < maxMonth.month);

  function shiftMonth(delta: number) {
    userNavigatedRef.current = true;
    const next = new Date(Date.UTC(viewMonth.year, viewMonth.month + delta, 1));
    setViewMonth({ year: next.getUTCFullYear(), month: next.getUTCMonth() });
  }

  const selectedBucket = selectedDay ? (byDate.get(selectedDay) ?? { sessions: [], steppers: [] }) : null;

  return (
    <section
      className={`${styles.panel} ${styles.panelCalendar}`}
      aria-label={uk ? "Календар тренувань" : "Workout calendar"}
      aria-busy={loading}
      data-updating={loading && hasLoadedOnce ? "true" : undefined}
    >
      <div className={styles.panelHeader}>
        <div>
          <h2>{uk ? "Календар тренувань" : "Workout calendar"}</h2>
          <p>{uk ? "Натисніть на день, щоб переглянути, додати або змінити тренування" : "Tap any day to view, edit, or add workouts"}</p>
        </div>
        {stepperEnabled && (
          <button
            className={styles.calendarAddStepperBtn}
            type="button"
            disabled={stepperAddDisabled}
            title={uk ? "Додати ручний запис тренування на степері" : "Add a manual stepper workout"}
            onClick={() => onAddStepper()}
          >
            {uk ? "Додати степер" : "Add stepper"}
          </button>
        )}
      </div>

      <div className={styles.panelBody}>
        {error && <p className={styles.errorBanner} role="alert">{error}</p>}
        {stepperDrawer}

        <div className={styles.calendarToolbar}>
          <div className={styles.calendarMonthNav}>
            <button
              type="button"
              className={styles.calendarNavBtn}
              aria-label={uk ? "Попередній місяць" : "Previous month"}
              onClick={() => shiftMonth(-1)}
            >
              ‹
            </button>
            <strong className={styles.calendarMonthLabel}>{monthLabel}</strong>
            <button
              type="button"
              className={styles.calendarNavBtn}
              aria-label={uk ? "Наступний місяць" : "Next month"}
              disabled={!canGoNext}
              onClick={() => shiftMonth(1)}
            >
              ›
            </button>
            {!isCurrentMonth && (
              <button
                type="button"
                className={styles.calendarTodayBtn}
                onClick={() => {
                  userNavigatedRef.current = true;
                  setViewMonth(todayMonth);
                }}
              >
                {uk ? "Сьогодні" : "Today"}
              </button>
            )}
          </div>

          <div className={styles.calendarLegend} aria-label={uk ? "Позначки календаря" : "Calendar legend"}>
            <span
              className={styles.calendarLegendChip}
              title={uk ? `Силових тренувань за обраний місяць: ${monthCounts.strengthCount}` : `Strength sessions this month: ${monthCounts.strengthCount}`}
            >
              <span className={styles.markerStrength} aria-hidden="true" />
              <span>{uk ? "Силове" : "Strength"}</span>
              <b>{monthCounts.strengthCount}</b>
            </span>
            {(stepperEnabled || monthCounts.stepperCount > 0) && (
              <span
                className={styles.calendarLegendChip}
                title={uk ? `Тренувань на степері за обраний місяць: ${monthCounts.stepperCount}` : `Stepper workouts this month: ${monthCounts.stepperCount}`}
              >
                <span className={styles.markerStepper} aria-hidden="true" />
                <span>{uk ? "Степер" : "Stepper"}</span>
                <b>{monthCounts.stepperCount}</b>
              </span>
            )}
          </div>
        </div>

        <div className={styles.calendarWeekdays} aria-hidden="true">
          {weekdayLabels.map((label) => <span key={label}>{label}</span>)}
        </div>

        <div className={styles.calendarGrid} role="grid" aria-label={monthLabel}>
          {cells.map((date, index) => {
            if (!date) return <span key={`empty-${index}`} className={styles.calendarCellEmpty} aria-hidden="true" />;
            const dayNum = Number(date.slice(8, 10));
            const isToday = date === today;
            const isFuture = date > today;
            const bucket = byDate.get(date);
            const strengthCount = bucket?.sessions.length ?? 0;
            const stepperCount = bucket?.steppers.length ?? 0;
            const hasAttention = Boolean(
              showMatchStatus && (
                bucket?.sessions.some((s) => s.matchStatus === "AMBIGUOUS" || s.matchStatus === "PENDING")
                || bucket?.steppers.some((w) => w.reconciliationStatus === "pending" || w.reconciliationStatus === "ambiguous")
              ),
            );
            const hasAny = strengthCount > 0 || stepperCount > 0;
            const summaryParts: string[] = [];
            if (bucket) {
              for (const s of bucket.sessions) summaryParts.push(trainingSessionTitle(s.programName, uk));
              for (let i = 0; i < bucket.steppers.length; i += 1) summaryParts.push(uk ? "Степер" : "Stepper");
            }
            const tooltip = hasAny
              ? `${date}: ${summaryParts.join(", ")}`
              : (uk ? `${date} · тренувань немає (натисни, щоб додати)` : `${date} · no workouts (tap to add)`);

            return (
              <button
                key={date}
                type="button"
                className={styles.calendarCell}
                disabled={isFuture && !hasAny}
                data-date={date}
                data-today={isToday ? "true" : undefined}
                data-has-workout={hasAny ? "true" : undefined}
                data-selected={selectedDay === date ? "true" : undefined}
                data-attention={hasAttention ? "true" : undefined}
                title={tooltip}
                aria-label={tooltip}
                onClick={() => setSelectedDay(date)}
              >
                <span className={styles.calendarDayNum}>{dayNum}</span>
                {hasAny && (
                  <>
                    <span className={styles.calendarMarkers} aria-hidden="true">
                      {strengthCount > 0 && (
                        <span className={styles.calendarMarkerBadge} data-kind="strength">
                          <span className={styles.markerStrength} />
                          {strengthCount > 1 && <small>{strengthCount}</small>}
                        </span>
                      )}
                      {stepperCount > 0 && (
                        <span className={styles.calendarMarkerBadge} data-kind="stepper">
                          <span className={styles.markerStepper} />
                          {stepperCount > 1 && <small>{stepperCount}</small>}
                        </span>
                      )}
                    </span>
                    <span className={styles.calendarCellPills} aria-hidden="true">
                      {strengthCount > 0 && (
                        <span className={`${styles.calendarPill} ${styles.calendarPillStrength}`}>
                          <span className={styles.markerStrength} />
                          <span>
                            {strengthCount === 1
                              ? trainingSessionTitle(bucket!.sessions[0]!.programName, uk)
                              : (uk ? `${strengthCount} силових` : `${strengthCount} strength`)}
                          </span>
                        </span>
                      )}
                      {stepperCount > 0 && (
                        <span className={`${styles.calendarPill} ${styles.calendarPillStepper}`}>
                          <span className={styles.markerStepper} />
                          <span>
                            {stepperCount === 1
                              ? (uk ? "Степер" : "Stepper")
                              : (uk ? `Степер ×${stepperCount}` : `Stepper ×${stepperCount}`)}
                          </span>
                        </span>
                      )}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {selectedDay && selectedBucket && (
        <TrainingCalendarDayModal
          date={selectedDay}
          sessions={selectedBucket.sessions}
          steppers={selectedBucket.steppers}
          uk={uk}
          intlLocale={intlLocale}
          showMatchStatus={showMatchStatus}
          stepperEnabled={stepperEnabled}
          busySessionId={busySessionId}
          stepperBusy={stepperBusy}
          reconBusyId={reconBusyId}
          onClose={() => setSelectedDay(null)}
          onDeleteSession={onDeleteSession}
          onAddStepperForDate={(date) => {
            setSelectedDay(null);
            onAddStepper(date);
          }}
          onEditStepper={(workout) => {
            setSelectedDay(null);
            onEditStepper(workout);
          }}
          onDeleteStepper={onDeleteStepper}
          onConfirmReconciliation={onConfirmReconciliation}
          onRejectReconciliation={onRejectReconciliation}
        />
      )}
    </section>
  );
});
