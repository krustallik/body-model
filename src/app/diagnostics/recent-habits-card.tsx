"use client";

import { useEffect, useState } from "react";
import type { RecentHabitsSummary } from "@/modules/model-forecast/recent-habits";
import styles from "./diagnostics.module.css";

function isSummary(value: unknown): value is RecentHabitsSummary {
  if (!value || typeof value !== "object") return false;
  const { status, eligibleDays, windowDays } = value as Partial<RecentHabitsSummary>;
  return (status === "ok" || status === "insufficient") && typeof eligibleDays === "number" && typeof windowDays === "number";
}

/** Where the "As lately" forecast values come from, and whether there are enough complete days. */
export function RecentHabitsCard({ uk }: { uk: boolean }) {
  const [summary, setSummary] = useState<RecentHabitsSummary | "unavailable" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/forecast/recent-habits", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<unknown> : null)
      .then((body) => { if (!controller.signal.aborted) setSummary(isSummary(body) ? body : "unavailable"); })
      .catch(() => { if (!controller.signal.aborted) setSummary("unavailable"); });
    return () => controller.abort();
  }, []);

  const ready = summary !== null && summary !== "unavailable" && summary.status === "ok";
  return <section className={`${styles.panel} ${styles.coveragePanel}`} data-kind="recent-habits" aria-labelledby="diagnostics-recent-habits-heading">
    <div className={styles.sectionHead}><div>
      <p className={styles.eyebrow}>{uk ? "Вхідні дані прогнозу" : "Forecast inputs"}</p>
      <h2 id="diagnostics-recent-habits-heading">{uk ? "Повні дні для режиму «Як останнім часом»" : "Complete days for the “As lately” mode"}</h2>
    </div></div>
    {summary === null ? <p className={styles.note}>{uk ? "Читаємо останні дні…" : "Reading your recent days…"}</p>
      : summary === "unavailable" ? <p className={styles.note}>{uk ? "Немає активної моделі або не вдалося прочитати останні дні." : "There is no active model, or your recent days could not be read."}</p>
      : <>
        <p className={styles.coverageSummary}>{summary.eligibleDays}/{summary.windowDays} {uk ? "повних днів" : "complete days"}</p>
        <p className={styles.note}>{ready
          ? (uk ? "Цього достатньо: поля прогнозу беруться з цих днів (медіана харчування й кроків, середня частота тренувань і роботи на тиждень)." : "That is enough: the forecast fields are taken from these days (median food and steps, average weekly training and work rate).")
          : (uk ? "Потрібно щонайменше 7 повних днів. Додайте харчування й активність за пропущені дні або введіть значення прогнозу вручну." : "At least 7 complete days are needed. Add food and activity for the missing days, or enter the forecast values by hand.")}</p>
      </>}
  </section>;
}
