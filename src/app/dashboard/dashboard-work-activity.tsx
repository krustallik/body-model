"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { formatCalendarDay } from "@/modules/days/metric-format";
import { workCategoryCopy } from "@/components/dashboard/dashboard-tooltips";
import { WorkActivityDialog } from "@/app/history/work-activity-dialog";
import type { WorkIntervalDto } from "@/modules/work-intervals/work-interval.types";
import styles from "./dashboard.module.css";

/**
 * Isolated work-activity subsection inside the Movement card.
 * Owns its own fetch/dialog state so adding or editing a work interval
 * re-renders ONLY this block and never triggers a full-dashboard re-render.
 */
export const DashboardWorkActivity = memo(function DashboardWorkActivity({
  selectedDate,
  isViewingToday,
  demoMode,
  uk,
  refreshTick,
}: {
  selectedDate: string;
  isViewingToday: boolean;
  demoMode: boolean;
  uk: boolean;
  refreshTick: number;
}) {
  const [workIntervals, setWorkIntervals] = useState<WorkIntervalDto[]>([]);
  const [workLoading, setWorkLoading] = useState(true);
  const [workError, setWorkError] = useState(false);
  const [workDialogOpen, setWorkDialogOpen] = useState(false);
  const workRequestSequence = useRef(0);

  const fetchIntervals = useCallback(async (targetDate: string, signal?: AbortSignal) => {
    if (signal?.aborted) return;
    const requestSequence = ++workRequestSequence.current;
    setWorkLoading(true);
    try {
      const response = await fetch(`/api/v1/work-intervals?date=${encodeURIComponent(targetDate)}`, {
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new Error("work_activity_unavailable");
      const body = await response.json() as { intervals: WorkIntervalDto[] };
      if (!signal?.aborted && requestSequence === workRequestSequence.current) {
        setWorkError(false);
        setWorkIntervals(body.intervals);
      }
    } catch {
      if (!signal?.aborted && requestSequence === workRequestSequence.current) {
        setWorkError(true);
      }
    } finally {
      if (!signal?.aborted && requestSequence === workRequestSequence.current) {
        setWorkLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchIntervals(selectedDate, controller.signal);
    return () => controller.abort();
  }, [fetchIntervals, refreshTick, selectedDate, uk]);

  return (
    <div className={styles.workActivitySection}>
      <h4>{uk ? "Робоча активність" : "Work activity"}</h4>
      {workLoading ? (
        <p role="status">{uk ? "Завантажуємо інтервали…" : "Loading work intervals…"}</p>
      ) : workError ? (
        <p role="alert">{uk ? "Не вдалося завантажити робочу активність." : "Could not load work activity."}</p>
      ) : workIntervals.length > 0 ? (
        <ul className={styles.workIntervalList}>
          {workIntervals.map((interval) => (
            <li
              key={interval.id}
              title={uk
                ? `Робочий інтервал ${interval.startTime}–${interval.endTime} · рівень активності: ${workCategoryCopy(interval.category, uk)}`
                : `Work interval ${interval.startTime}–${interval.endTime} · activity level: ${workCategoryCopy(interval.category, uk)}`}
            >
              <span>{interval.startTime}–{interval.endTime}</span>
              <b>{workCategoryCopy(interval.category, uk)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {isViewingToday
            ? (uk ? "Робочі інтервали за сьогодні не записані." : "No work intervals recorded today.")
            : (uk ? "Робочі інтервали за цей день не записані." : "No work intervals recorded on this day.")}
        </p>
      )}
      {!demoMode && (
        <button
          className={styles.workActivityButton}
          type="button"
          title={uk
            ? `Додати або відредагувати робочі проміжки за ${formatCalendarDay(selectedDate, "uk-UA")} для обліку витрат енергії`
            : `Add or edit work intervals on ${formatCalendarDay(selectedDate, "en-US")} for energy expenditure`}
          onClick={() => setWorkDialogOpen(true)}
        >
          {uk ? "Додати або змінити робочий проміжок" : "Add or edit work interval"}
        </button>
      )}
      {!demoMode && workDialogOpen && (
        <WorkActivityDialog
          date={selectedDate}
          onClose={() => setWorkDialogOpen(false)}
          onChanged={() => void fetchIntervals(selectedDate)}
        />
      )}
    </div>
  );
});
