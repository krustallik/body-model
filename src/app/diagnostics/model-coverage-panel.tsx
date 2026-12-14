import styles from "./diagnostics.module.css";
import { describeCoverage, type ModelCoverage } from "./model-coverage";

function dayWord(count: number, uk: boolean, locale: string): string {
  if (!uk) return count === 1 ? "day" : "days";
  const category = new Intl.PluralRules(locale).select(count);
  return category === "one" ? "день" : category === "few" ? "дні" : "днів";
}

function formatDay(value: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

function formatMoment(iso: string, timeZone: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

/** Which model is shown: when it was saved, which days it holds, and which of them this screen counts. */
export function ModelCoveragePanel({ coverage, timeZone, scheduledFor, uk, locale }: {
  coverage: ModelCoverage; timeZone: string; scheduledFor: string | null; uk: boolean; locale: string;
}) {
  const view = describeCoverage(coverage);
  const { savedThroughDate: saved, currentThroughDate: current, staleFromDate: stale } = coverage;
  if (!saved) return null;
  return (
    <section className={styles.coveragePanel} aria-labelledby="model-coverage-title">
      <h2 id="model-coverage-title">{uk ? "Яка модель зараз показана" : "Which model is shown"}</h2>
      <dl>
        <div><dt>{uk ? "Модель збережена" : "Model saved"}</dt><dd>{formatMoment(coverage.savedAt, timeZone, locale)}</dd></div>
        <div><dt>{uk ? "Дні моделі" : "Days in the model"}</dt><dd>{formatDay(coverage.startDate, locale)} — {formatDay(saved, locale)} <span>· {view.savedDayCount} {dayWord(view.savedDayCount, uk, locale)}</span></dd></div>
        <div><dt>{uk ? "Враховано на цьому екрані" : "Counted on this screen"}</dt><dd>{current ? (uk ? `до ${formatDay(current, locale)}` : `through ${formatDay(current, locale)}`) : "—"}</dd></div>
        {view.hasWaitingDays && stale && <div data-waiting="true"><dt>{uk ? "Чекають перерахунку" : "Waiting for a recalculation"}</dt><dd>{formatDay(stale, locale)} — {formatDay(saved, locale)} <span>· {view.waitingDayCount} {dayWord(view.waitingDayCount, uk, locale)}</span></dd></div>}
        {scheduledFor && <div><dt>{uk ? "Наступний перерахунок" : "Next recalculation"}</dt><dd>{formatMoment(scheduledFor, timeZone, locale)}</dd></div>}
      </dl>
      {view.hasWaitingDays && <p>{uk
        ? "Ці дні є в збереженій моделі, але після нових даних (Health, тренування) позначені як такі, що потребують оновлення. Тому цей екран їх ще не враховує; вони з’являться після перерахунку."
        : "These days are in the saved model, but new data (Health, workouts) marked them as needing a recalculation. This screen does not count them yet; they appear after the recalculation."}</p>}
    </section>
  );
}
