"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import styles from "./profile-calorie-source.module.css";

type FibrePreference = { fibreTracking: boolean; reference: { grams: number; ageYears: number } | null };

/** The opt-in for fibre. Off by default; switching it off hides fibre everywhere and deletes nothing. */
export function ProfileFibre({ locale }: { locale: Locale }) {
  const uk = locale === "uk";
  const [preference, setPreference] = useState<FibrePreference | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/profile/fibre", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити налаштування клітковини." : "Could not load the fibre setting.");
        return response.json() as Promise<FibrePreference>;
      })
      .then((body) => { if (active) setPreference(body); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : "Request failed"); });
    return () => { active = false; };
  }, [uk]);

  async function toggle(next: boolean) {
    const previous = preference;
    setPreference((current) => current && { ...current, fibreTracking: next });
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/profile/fibre", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fibreTracking: next }),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(uk ? "Не вдалося зберегти налаштування." : "Could not save the setting.");
      setPreference(await response.json() as FibrePreference);
    } catch (caught) {
      setPreference(previous);
      setError(caught instanceof Error ? caught.message : (uk ? "Помилка запиту." : "Request failed."));
    } finally {
      setSaving(false);
    }
  }

  const on = preference?.fibreTracking === true;
  return (
    <section className={styles.card} aria-labelledby="fibre-title">
      <p className={styles.eyebrow}>{uk ? "Щоденник калорій" : "Calorie diary"}</p>
      <h2 id="fibre-title">{uk ? "Клітковина" : "Fibre"}</h2>
      <p className={styles.note}>{uk
        ? "Необов’язково. Якщо ввімкнути, поруч із вуглеводами з’явиться клітковина, а в підсумку дня — ваша норма. Вимкнено — клітковини ніде не видно; нічого не видаляється, і при повторному вмиканні все повернеться."
        : "Optional. When on, fibre appears next to carbs and the day total shows your norm. When off, fibre is hidden everywhere; nothing is deleted and it all returns when you switch it on again."}</p>
      <fieldset className={styles.options} disabled={preference === null || saving}>
        <legend>{uk ? "Облік клітковини" : "Fibre tracking"}</legend>
        <label>
          <input type="checkbox" name="fibreTracking" checked={on} onChange={(event) => void toggle(event.target.checked)} />
          {uk ? "Рахувати клітковину" : "Count fibre"}
        </label>
      </fieldset>
      {on && preference && (
        <p className={styles.note} data-fibre-norm>
          {preference.reference
            ? (uk
              ? `Ваша норма: ${preference.reference.grams} г на день (вік ${preference.reference.ageYears}). Рахується автоматично зі статі й дати народження за адекватним споживанням IOM (Dietary Reference Intakes, 2002); вручну її не задають.`
              : `Your norm: ${preference.reference.grams} g a day (age ${preference.reference.ageYears}). Computed automatically from sex and date of birth using the IOM adequate intake (Dietary Reference Intakes, 2002); it is not set by hand.`)
            : (uk
              ? "Норму не розраховано: у вкладці «Профіль» потрібні стать і дата народження (від 1 року)."
              : "No norm yet: the Profile tab needs sex and date of birth (age 1 or more).")}
        </p>
      )}
      <div aria-live="polite">
        {saving && <p role="status">{uk ? "Збереження…" : "Saving…"}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </section>
  );
}
