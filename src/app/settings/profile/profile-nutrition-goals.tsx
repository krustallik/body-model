"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { Locale } from "@/i18n/i18n-provider";
import {
  EMPTY_NUTRITION_GOALS,
  resolveNutritionTargets,
  type NutritionGoalMode,
  type StoredNutritionGoals,
} from "@/modules/calorie-diary/nutrition-goals";
import styles from "./profile-nutrition-goals.module.css";

type Mode = "none" | NutritionGoalMode;
type Form = {
  mode: Mode;
  calorieGoalKcal: string;
  proteinPercent: string;
  fatPercent: string;
  carbsPercent: string;
  proteinG: string;
  fatG: string;
  carbsG: string;
};

const emptyForm: Form = { mode: "none", calorieGoalKcal: "", proteinPercent: "", fatPercent: "", carbsPercent: "", proteinG: "", fatG: "", carbsG: "" };

function text(value: number | null): string {
  return value === null ? "" : String(value);
}

function formFromGoals(goals: StoredNutritionGoals): Form {
  return {
    mode: goals.mode ?? "none",
    calorieGoalKcal: text(goals.calorieGoalKcal),
    proteinPercent: text(goals.proteinPercent),
    fatPercent: text(goals.fatPercent),
    carbsPercent: text(goals.carbsPercent),
    proteinG: text(goals.proteinG),
    fatG: text(goals.fatG),
    carbsG: text(goals.carbsG),
  };
}

// null means empty; NaN means the text is not a number.
function parse(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (normalized === "") return null;
  return Number(normalized);
}

function isNumber(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

function roundedGrams(value: number | null): string {
  return value === null ? "—" : String(Math.round(value));
}

export function ProfileNutritionGoals({ locale }: { locale: Locale }) {
  const uk = locale === "uk";
  const [form, setForm] = useState<Form>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/profile/nutrition-goals", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити цілі." : "Could not load nutrition goals.");
        return response.json() as Promise<{ goals: StoredNutritionGoals }>;
      })
      .then((body) => { if (active) setForm(formFromGoals(body.goals ?? EMPTY_NUTRITION_GOALS)); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : "Request failed"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [uk]);

  function update<K extends keyof Form>(key: K, value: Form[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setSaved(false);
    setError(null);
  }

  // Live preview of the grams the current inputs produce; it does not change what is saved.
  const percentValues = [parse(form.proteinPercent), parse(form.fatPercent), parse(form.carbsPercent)];
  const percentSum = percentValues.every(isNumber) ? percentValues.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
  const percentSumOk = percentSum !== null && Math.abs(percentSum - 100) <= 0.05;
  const previewTargets = resolveNutritionTargets({
    ...EMPTY_NUTRITION_GOALS,
    mode: form.mode === "none" ? null : form.mode,
    calorieGoalKcal: parse(form.calorieGoalKcal),
    proteinPercent: parse(form.proteinPercent),
    fatPercent: parse(form.fatPercent),
    carbsPercent: parse(form.carbsPercent),
    proteinG: parse(form.proteinG),
    fatG: parse(form.fatG),
    carbsG: parse(form.carbsG),
  });

  function buildBody(): Record<string, unknown> | string {
    if (form.mode === "none") return { mode: null };
    if (form.mode === "percent") {
      const calorieGoalKcal = parse(form.calorieGoalKcal);
      if (!isNumber(calorieGoalKcal)) return uk ? "Введіть ціль калорій." : "Enter a calorie goal.";
      if (!percentValues.every(isNumber)) return uk ? "Введіть відсотки білків, жирів і вуглеводів." : "Enter protein, fat and carb percentages.";
      if (!percentSumOk) return uk ? "Відсотки білків, жирів і вуглеводів мають разом давати 100%." : "Protein, fat and carb percentages must add up to 100%.";
      return { mode: "percent", calorieGoalKcal, proteinPercent: percentValues[0], fatPercent: percentValues[1], carbsPercent: percentValues[2] };
    }
    const grams = [parse(form.proteinG), parse(form.fatG), parse(form.carbsG)];
    if (!grams.every(isNumber)) return uk ? "Введіть грами білків, жирів і вуглеводів." : "Enter protein, fat and carb grams.";
    return { mode: "grams", proteinG: grams[0], fatG: grams[1], carbsG: grams[2] };
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = buildBody();
    if (typeof body === "string") {
      setError(body);
      return;
    }
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const response = await fetch("/api/v1/profile/nutrition-goals", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(uk ? "Не вдалося зберегти цілі. Перевірте значення." : "Could not save goals. Check the values.");
      const saved = await response.json() as { goals: StoredNutritionGoals };
      setForm(formFromGoals(saved.goals));
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : (uk ? "Помилка запиту." : "Request failed."));
    } finally {
      setSaving(false);
    }
  }

  const macroLabels = uk
    ? { protein: "Білки", fat: "Жири", carbs: "Вуглеводи" }
    : { protein: "Protein", fat: "Fat", carbs: "Carbs" };

  return (
    <section className={styles.card} aria-labelledby="nutrition-goals-title">
      <p className={styles.eyebrow}>{uk ? "Щоденник калорій" : "Calorie diary"}</p>
      <h2 id="nutrition-goals-title">{uk ? "Цілі харчування" : "Nutrition goals"}</h2>
      <p className={styles.note}>{uk
        ? "Оберіть один спосіб: калорії, які розподіляються відсотками між білками, жирами і вуглеводами, або грами кожного макронутрієнта."
        : "Choose one way: calories split into protein, fat and carb percentages, or grams of each macronutrient."}</p>

      <form onSubmit={save} noValidate>
        <fieldset className={styles.modes} disabled={loading || saving}>
          <legend>{uk ? "Спосіб задання" : "How to set the goal"}</legend>
          <label><input type="radio" name="goalMode" value="none" checked={form.mode === "none"} onChange={() => update("mode", "none")} />{uk ? "Не задавати ціль" : "No goal"}</label>
          <label><input type="radio" name="goalMode" value="percent" checked={form.mode === "percent"} onChange={() => update("mode", "percent")} />{uk ? "Калорії та відсотки" : "Calories and percentages"}</label>
          <label><input type="radio" name="goalMode" value="grams" checked={form.mode === "grams"} onChange={() => update("mode", "grams")} />{uk ? "Грами білків, жирів і вуглеводів" : "Grams of protein, fat and carbs"}</label>
        </fieldset>

        {form.mode === "percent" && (
          <div className={styles.fields}>
            <label className={styles.field}>
              <span>{uk ? "Ціль калорій" : "Calorie goal"}</span>
              <div className={styles.unitInput}>
                <input type="text" inputMode="decimal" value={form.calorieGoalKcal} onChange={(event) => update("calorieGoalKcal", event.target.value)} placeholder="2000" />
                <span>{uk ? "ккал" : "kcal"}</span>
              </div>
            </label>
            <div className={styles.macroList}>
              <MacroPercentRow id="goal-protein-percent" label={macroLabels.protein} macro="protein" value={form.proteinPercent} onChange={(value) => update("proteinPercent", value)} preview={`${roundedGrams(previewTargets.proteinG)} ${uk ? "г" : "g"}`} disabled={loading || saving} uk={uk} />
              <MacroPercentRow id="goal-fat-percent" label={macroLabels.fat} macro="fat" value={form.fatPercent} onChange={(value) => update("fatPercent", value)} preview={`${roundedGrams(previewTargets.fatG)} ${uk ? "г" : "g"}`} disabled={loading || saving} uk={uk} />
              <MacroPercentRow id="goal-carbs-percent" label={macroLabels.carbs} macro="carbs" value={form.carbsPercent} onChange={(value) => update("carbsPercent", value)} preview={`${roundedGrams(previewTargets.carbsG)} ${uk ? "г" : "g"}`} disabled={loading || saving} uk={uk} />
            </div>
            <p className={percentSum === null ? styles.sum : percentSumOk ? styles.sumOk : styles.sumBad} role="status">
              {uk ? "Разом" : "Total"}: {percentSum === null ? "—" : `${Math.round(percentSum * 10) / 10}%`}
            </p>
          </div>
        )}

        {form.mode === "grams" && (
          <div className={styles.fields}>
            <label className={styles.field} data-macro="protein">
              <span>{macroLabels.protein}</span>
              <div className={styles.unitInput}><input type="text" inputMode="decimal" value={form.proteinG} onChange={(event) => update("proteinG", event.target.value)} placeholder="150" /><span>{uk ? "г" : "g"}</span></div>
            </label>
            <label className={styles.field} data-macro="fat">
              <span>{macroLabels.fat}</span>
              <div className={styles.unitInput}><input type="text" inputMode="decimal" value={form.fatG} onChange={(event) => update("fatG", event.target.value)} placeholder="70" /><span>{uk ? "г" : "g"}</span></div>
            </label>
            <label className={styles.field} data-macro="carbs">
              <span>{macroLabels.carbs}</span>
              <div className={styles.unitInput}><input type="text" inputMode="decimal" value={form.carbsG} onChange={(event) => update("carbsG", event.target.value)} placeholder="200" /><span>{uk ? "г" : "g"}</span></div>
            </label>
            <p className={styles.sum} role="status">{uk ? "Калорії з цих грамів" : "Calories from these grams"}: {previewTargets.calorieKcal === null ? "—" : `${Math.round(previewTargets.calorieKcal)} ${uk ? "ккал" : "kcal"}`}</p>
          </div>
        )}

        <div className={styles.actions}>
          <button type="submit" disabled={loading || saving}>{saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти цілі" : "Save goals")}</button>
          {loading && <p role="status">{uk ? "Завантаження…" : "Loading…"}</p>}
          {saved && !saving && <p className={styles.success} role="status">{uk ? "Цілі збережено." : "Goals saved."}</p>}
          {error && <p className={styles.error} role="alert">{error}</p>}
        </div>
      </form>
    </section>
  );
}

function MacroPercentRow({ id, label, macro, value, onChange, preview, disabled, uk }: {
  id: string; label: string; macro: "protein" | "fat" | "carbs"; value: string; onChange: (value: string) => void; preview: string; disabled: boolean; uk: boolean;
}) {
  return (
    <div className={styles.macroRow} data-macro={macro}>
      <label htmlFor={id}><span>{label}</span></label>
      <div className={styles.unitInput}>
        <input id={id} type="text" inputMode="decimal" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} placeholder="30" />
        <span>%</span>
      </div>
      <small aria-label={uk ? `Грами: ${preview}` : `Grams: ${preview}`}>≈ {preview}</small>
    </div>
  );
}
