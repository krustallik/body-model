"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n/i18n-provider";
import type { SimpleForecastResult } from "@/modules/model-forecast/simple-forecast.service";
import type { SimpleProjection } from "@/model/simple-weight-forecast/simple-weight-forecast-v1";
import styles from "./simple-forecast-panel.module.css";

type SimpleState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; data: SimpleForecastResult };

const REASON_TEXT: Record<string, { uk: string; en: string }> = {
  weigh_in_required: {
    uk: "Зважуйтеся хоча б раз на 2 тижні. Без свіжої ваги прогноз не рахується.",
    en: "Weigh yourself at least once every 2 weeks. Without a recent weight, no forecast is calculated.",
  },
  intake_required: {
    uk: "Потрібно щонайменше 7 днів із записами в щоденнику за останні 14 днів.",
    en: "Log the diary on at least 7 of the last 14 days.",
  },
  nutrition_off: {
    uk: "Щоденник харчування вимкнений, тож прогноз без нього не рахується. Увімкніть харчування в налаштуваннях.",
    en: "The nutrition diary is off, so no forecast is calculated. Turn nutrition on in settings.",
  },
  profile_required: {
    uk: "Заповніть стать, дату народження і зріст у профілі.",
    en: "Fill in sex, date of birth and height in your profile.",
  },
};

/** Day 0, then every 30 days, then the last point of the horizon. */
function shownPoints(points: SimpleProjection["points"]): SimpleProjection["points"] {
  const last = points.at(-1);
  return points.filter((point) => point.dayOffset % 30 === 0 || point === last);
}

function formatDate(date: string, uk: boolean): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(uk ? "uk-UA" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function SimpleForecastPanel({ locale }: { locale: Locale }) {
  const uk = locale === "uk";
  const [state, setState] = useState<SimpleState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/model/simple-forecast", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("request_failed");
        return response.json() as Promise<SimpleForecastResult>;
      })
      .then((data) => setState({ kind: "ready", data }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) setState({ kind: "error" });
      });
    return () => controller.abort();
  }, []);

  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <p className={styles.eyebrow}>{uk ? "Синхронізація вимкнена" : "Sync is off"}</p>
        <h1>{uk ? "Прогноз ваги" : "Weight forecast"}</h1>
        <p className={styles.lead}>{uk
          ? "Це спрощений прогноз за загальними формулами. Він використовує вашу вагу, щоденник і профіль. Склад тіла й адаптацію він не оцінює."
          : "A simplified forecast from general formulas, using your weight, diary and profile. It does not estimate body composition or adaptation."}</p>
      </header>

      {state.kind === "loading" && <p role="status">{uk ? "Завантаження…" : "Loading…"}</p>}
      {state.kind === "error" && <p className={styles.error} role="alert">{uk ? "Не вдалося завантажити прогноз." : "Could not load the forecast."}</p>}

      {state.kind === "ready" && state.data.mode === "unavailable" && (
        <p role="status">{uk ? "Вагу вимкнено в налаштуваннях, тому прогноз недоступний." : "Weight is off in settings, so the forecast is unavailable."}</p>
      )}

      {state.kind === "ready" && state.data.mode === "full" && (
        <p role="status">{uk ? "Синхронізація увімкнена. Повний прогноз доступний на цій сторінці." : "Sync is on. The full forecast is available here."}</p>
      )}

      {state.kind === "ready" && state.data.mode === "simple" && state.data.status === "blocked" && (
        <section className={styles.card} aria-labelledby="simple-forecast-blocked">
          <h2 id="simple-forecast-blocked">{uk ? "Прогноз ще не готовий" : "Forecast is not ready yet"}</h2>
          <p>{REASON_TEXT[state.data.reason ?? "profile_required"]?.[uk ? "uk" : "en"]}</p>
          <p className={styles.muted}>
            {state.data.lastWeighIn
              ? (uk ? `Остання вага: ${state.data.lastWeighIn.weightKg} кг, ${formatDate(state.data.lastWeighIn.date, true)}.`
                : `Last weight: ${state.data.lastWeighIn.weightKg} kg, ${formatDate(state.data.lastWeighIn.date, false)}.`)
              : (uk ? "Вагу ще не записано." : "No weight recorded yet.")}
          </p>
          <Link className={styles.link} href="/calorie-diary">{uk ? "Відкрити щоденник" : "Open the diary"}</Link>
        </section>
      )}

      {state.kind === "ready" && state.data.mode === "simple" && state.data.status === "ok" && state.data.projection && (
        <section className={styles.card} aria-labelledby="simple-forecast-result">
          <h2 id="simple-forecast-result">{uk ? "Орієнтовний шлях ваги" : "Expected weight path"}</h2>
          <dl className={styles.facts}>
            <div><dt>{uk ? "Стартова вага" : "Starting weight"}</dt><dd>{state.data.projection.startWeightKg} {uk ? "кг" : "kg"}</dd></div>
            <div><dt>{uk ? "Середнє споживання" : "Average intake"}</dt><dd>{state.data.projection.averageIntakeKcal} {uk ? "ккал/день" : "kcal/day"}</dd></div>
            <div><dt>{uk ? "Орієнтовні витрати" : "Estimated expenditure"}</dt><dd>{state.data.projection.dailyEnergyKcalAtStart} {uk ? "ккал/день" : "kcal/day"}</dd></div>
          </dl>
          <ul className={styles.points}>
            {shownPoints(state.data.projection.points).map((point) => (
              <li key={point.dayOffset}>
                <span>{point.dayOffset === 0 ? (uk ? "Зараз" : "Now") : (uk ? `через ${point.dayOffset} днів` : `in ${point.dayOffset} days`)}</span>
                <strong>{point.weightKg} {uk ? "кг" : "kg"}</strong>
              </li>
            ))}
          </ul>
          {state.data.targetWeightKg !== null && (
            <p>
              {state.data.projection.targetReachedOnDayOffset !== null
                ? (uk ? `Ціль ${state.data.targetWeightKg} кг буде досягнуто приблизно через ${state.data.projection.targetReachedOnDayOffset} днів.`
                  : `Target ${state.data.targetWeightKg} kg is reached in about ${state.data.projection.targetReachedOnDayOffset} days.`)
                : (uk ? `Ціль ${state.data.targetWeightKg} кг не буде досягнуто за 180 днів при цьому споживанні.`
                  : `Target ${state.data.targetWeightKg} kg is not reached in 180 days at this intake.`)}
            </p>
          )}
          {state.data.projection.stoppedOutOfRange && (
            <p className={styles.muted}>{uk ? "Прогноз зупинено: вага вийшла за безпечний діапазон." : "Projection stopped: weight left the safe range."}</p>
          )}
          <p className={styles.muted}>{uk
            ? "Модель simple-weight-forecast-v1: Mifflin–St Jeor × 1,4; 7700 ккал на кілограм ваги."
            : "Model simple-weight-forecast-v1: Mifflin–St Jeor × 1.4; 7700 kcal per kg of body weight."}</p>
        </section>
      )}
    </main>
  );
}
