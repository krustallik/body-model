"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import { useHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import styles from "./profile-calorie-source.module.css";

type Priority = "phone" | "diary";

export function ProfileCalorieSource({ locale }: { locale: Locale }) {
  const uk = locale === "uk";
  const { preferences: syncPreferences, loaded: syncLoaded } = useHealthSyncPreferences();
  // Without phone sync the phone has no nutrition data to offer; the server keeps the diary as the source.
  const phoneBlocked = syncLoaded && !syncPreferences.healthSyncEnabled;
  const [priority, setPriority] = useState<Priority>("phone");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/profile/calorie-source", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити пріоритет." : "Could not load calorie source priority.");
        return response.json() as Promise<{ calorieSourcePriority: Priority }>;
      })
      .then((body) => { if (active) setPriority(body.calorieSourcePriority); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : "Request failed"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [uk]);

  async function save(next: Priority) {
    const previous = priority;
    setPriority(next);
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const response = await fetch("/api/v1/profile/calorie-source", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ calorieSourcePriority: next }),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(uk ? "Не вдалося зберегти пріоритет." : "Could not save priority.");
      const body = await response.json() as { calorieSourcePriority: Priority };
      setPriority(body.calorieSourcePriority);
      setSaved(true);
    } catch (caught) {
      setPriority(previous);
      setError(caught instanceof Error ? caught.message : (uk ? "Помилка запиту." : "Request failed."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.card} aria-labelledby="calorie-source-title">
      <p className={styles.eyebrow}>{uk ? "Щоденник калорій" : "Calorie diary"}</p>
      <h2 id="calorie-source-title">{uk ? "Пріоритет джерела КБЖВ" : "Nutrition source priority"}</h2>
      <p className={styles.note}>{uk
        ? "Якщо обидва джерела мають ненульові калорії за день, використовується обране тут. Якщо ненульові калорії є лише в одному джерелі, використовується воно."
        : "When both sources report non-zero calories for a day, this choice is used. If only one source reports non-zero calories, that source is used."}</p>
      <fieldset className={styles.options} disabled={loading || saving}>
        <legend>{uk ? "Джерело КБЖВ" : "Nutrition source"}</legend>
        <label><input type="radio" name="calorieSourcePriority" value="phone" checked={priority === "phone"} disabled={phoneBlocked} onChange={() => void save("phone")} />
          {uk ? "Дані з телефона пріоритетні" : "Phone data has priority"}</label>
        <label><input type="radio" name="calorieSourcePriority" value="diary" checked={priority === "diary"} onChange={() => void save("diary")} />
          {uk ? "Щоденник BodyCast пріоритетний" : "BodyCast diary has priority"}</label>
      </fieldset>
      {phoneBlocked && <p className={styles.note}>{uk
        ? "Синхронізація з телефоном вимкнена, тому джерело калорій — щоденник BodyCast. Щоб обрати телефон, увімкніть синхронізацію."
        : "Phone sync is off, so the calorie source is the BodyCast diary. Switch sync on to choose the phone."}</p>}
      <div aria-live="polite">
        {loading && <p role="status">{uk ? "Завантаження…" : "Loading…"}</p>}
        {saving && <p role="status">{uk ? "Збереження…" : "Saving…"}</p>}
        {saved && !saving && <p className={styles.success} role="status">{uk ? "Пріоритет збережено." : "Priority saved."}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </section>
  );
}
