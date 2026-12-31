"use client";

import { useEffect, useState } from "react";
import { HelpTip } from "@/components/help-tip";
import { INTAKE_MARK_LEVELS, INTAKE_MARK_SHARE_V1, type IntakeMarkLevel } from "@/modules/nutrition-source/intake-mark";
import styles from "./diagnostics.module.css";

type Day = { date: string; level: IntakeMarkLevel | null };

const LABELS: Record<IntakeMarkLevel, readonly [uk: string, en: string]> = {
  less: ["Менше", "Less"],
  usual: ["Як завжди", "As usual"],
  more: ["Більше", "More"],
  "much-more": ["Набагато більше", "Much more"],
};

function optionText(level: IntakeMarkLevel, uk: boolean): string {
  const percent = Math.round(INTAKE_MARK_SHARE_V1[level] * 100);
  const label = LABELS[level][uk ? 0 : 1];
  return percent === 0 ? label : `${label} (${percent > 0 ? "+" : "−"}${Math.abs(percent)} %)`;
}

/** Days without any food record. A note is not a diary entry; the share is of the person's own usual day. */
export function IntakeDaysPanel({ uk, intlLocale }: { uk: boolean; intlLocale: string }) {
  const [days, setDays] = useState<Day[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [result, setResult] = useState<"saved" | "save-failed" | "load-failed" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/calorie-diary/intake-mark", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setDays(((await response.json()) as { days?: Day[] }).days ?? []);
      })
      .catch(() => { if (!controller.signal.aborted) setResult("load-failed"); });
    return () => controller.abort();
  }, []);

  async function pick(date: string, level: IntakeMarkLevel) {
    const previous = days.find((day) => day.date === date)?.level ?? null;
    const show = (value: IntakeMarkLevel | null) => setDays((current) => current.map((day) => (day.date === date ? { ...day, level: value } : day)));
    setSaving(date);
    setResult(null);
    show(level);
    try {
      const response = await fetch("/api/v1/calorie-diary/intake-mark", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ date, level }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setResult("saved");
    } catch {
      show(previous);
      setResult("save-failed");
    } finally {
      setSaving(null);
    }
  }

  if (days.length === 0 && result !== "load-failed") return null;
  const dateText = new Intl.DateTimeFormat(intlLocale, { weekday: "short", day: "numeric", month: "long", timeZone: "UTC" });

  return (
    <article className={styles.panel} aria-labelledby="intake-days-heading">
      <p className={styles.eyebrow}>{uk ? "Дні без записаної їжі · 28 днів" : "Days without food · 28 days"}</p>
      <h2 id="intake-days-heading">
        {uk ? "Скільки ви з’їли?" : "How much did you eat?"}
        <HelpTip>{uk
          ? "Ці дні модель заповнює сама. Якщо пам’ятаєте, що з’їли менше чи більше, ніж у ваш звичайний день, позначте це. Відсотки рахуються від вашого звичайного дня. Це не запис у щоденник; якщо запишете їжу за цей день, позначка не враховується."
          : "The model fills these days itself. If you remember eating less or more than on your usual day, say so. The percentages are of your usual day. This is not a diary entry; once food is recorded for the day, the note is ignored."}</HelpTip>
      </h2>
      <ul className={styles.intakeDays}>
        {days.map((day) => (
          <li key={day.date}>
            <label htmlFor={`intake-${day.date}`}>{dateText.format(new Date(`${day.date}T00:00:00Z`))}</label>
            <select id={`intake-${day.date}`} value={day.level ?? "usual"} disabled={saving !== null}
              onChange={(event) => void pick(day.date, event.target.value as IntakeMarkLevel)}>
              {INTAKE_MARK_LEVELS.map((level) => <option key={level} value={level}>{optionText(level, uk)}</option>)}
            </select>
          </li>
        ))}
      </ul>
      {result && <p className={styles.note} role={result === "saved" ? "status" : "alert"}>{result === "saved"
        ? (uk ? "Збережено. Модель врахує це під час наступного перерахунку." : "Saved. The model uses it at the next recalculation.")
        : result === "save-failed"
          ? (uk ? "Не вдалося зберегти. Спробуйте ще раз." : "Could not save. Try again.")
          : (uk ? "Не вдалося завантажити дні без їжі." : "Could not load the days without food.")}</p>}
    </article>
  );
}
