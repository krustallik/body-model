"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import { RetroCalendarIcon, TrainingSubpageNav } from "../training-icons";
import { safeTrainingReturnHref } from "../training-url-state";
import {
  bandResistanceMayBeUnspecified,
  recommendedResistanceTypeForCatalogStableKey,
  RESISTANCE,
} from "@/modules/training/training.constants";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { parseTrainingDecimal } from "@/modules/training/parse-training-decimal";
import type {
  ExerciseCatalogDto,
  StrengthSessionDto,
  TrainingProgramDto,
  TrainingProgramSummaryDto,
} from "@/modules/training/training.types";
import { readApiError } from "../training-labels";
import styles from "../training.module.css";
import { formatCalendarDay } from "@/modules/days/metric-format";

type DraftExercise = { catalogId: number; name: string; stableKey: string | null; resistanceType: string };

function validDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function ManualRetrospectiveClient() {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const search = useSearchParams();
  const entryMode = search.get("mode");
  const returnHref = safeTrainingReturnHref(search.get("returnTo"), "/history");
  const [programEntry, setProgramEntry] = useState(entryMode !== "none");
  const [date, setDate] = useState(search.get("date") ?? "");
  const [programs, setPrograms] = useState<TrainingProgramSummaryDto[]>([]);
  const [programId, setProgramId] = useState("");
  const [stage, setStage] = useState<"select" | "first-set">("select");
  const [exercises, setExercises] = useState<DraftExercise[]>([]);
  const [exerciseId, setExerciseId] = useState("");
  const [reps, setReps] = useState("");
  const [loadKg, setLoadKg] = useState("");
  const [rir, setRir] = useState("");
  const [comment, setComment] = useState("");
  const [loading, setLoading] = useState(true);
  const [exercisesLoading, setExercisesLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const operationRef = useRef<{ payload: string; operationId: string } | null>(null);
  const selectedExercise = useMemo(
    () => exercises.find((exercise) => String(exercise.catalogId) === exerciseId) ?? null,
    [exerciseId, exercises],
  );

  useEffect(() => {
    const request = ++requestId.current;
    let active = true;
    void fetch("/api/v1/training/programs", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити програми." : "Could not load programs.");
        return await response.json() as { programs: TrainingProgramSummaryDto[] };
      })
      .then((body) => {
        if (!active || request !== requestId.current) return;
        const available = body.programs.filter((program) => program.archivedAt === null && program.currentVersionId !== null);
        setPrograms(available);
        if (programEntry && available[0]) setProgramId(String(available[0].id));
        if (programEntry && available.length === 0) {
          setError(uk ? "Немає активної програми. Поверніться й оберіть запис без програми." : "No active program is available. Go back and choose a no-program entry.");
        }
      })
      .catch((cause) => {
        if (active && request === requestId.current) setError(cause instanceof Error ? cause.message : "Request failed");
      })
      .finally(() => { if (active && request === requestId.current) setLoading(false); });
    return () => { active = false; requestId.current += 1; };
  }, [programEntry, uk]);

  useEffect(() => {
    if (stage !== "first-set") return;
    const request = ++requestId.current;
    let active = true;
    const loadExercises = programEntry && programId !== ""
      ? fetch(`/api/v1/training/programs/${programId}`, { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error(uk ? "Не вдалося завантажити програму." : "Could not load the program.");
          const body = await response.json() as { program: TrainingProgramDto };
          return body.program.exercises.map((exercise) => ({
            catalogId: exercise.catalogId,
            name: exercise.catalogName,
            stableKey: CANONICAL_EXERCISE_IDENTITIES.find((identity) => identity.displayName === exercise.catalogName)?.stableKey ?? null,
            resistanceType: exercise.resistanceType,
          }));
        })
      : fetch("/api/v1/training/exercises", { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error(uk ? "Не вдалося завантажити вправи." : "Could not load exercises.");
          const body = await response.json() as { exercises: ExerciseCatalogDto[] };
          return body.exercises.map((exercise) => ({
            catalogId: exercise.id,
            name: exercise.name,
            stableKey: exercise.stableKey,
            resistanceType: recommendedResistanceTypeForCatalogStableKey(exercise.stableKey),
          }));
        });
    void loadExercises
      .then((items) => {
        if (!active || request !== requestId.current) return;
        setExercises(items);
        setExerciseId((current) => items.some((item) => String(item.catalogId) === current)
          ? current : String(items[0]?.catalogId ?? ""));
        if (items.length === 0) setError(uk ? "Немає доступних вправ для цього запису." : "No exercises are available for this entry.");
      })
      .catch((cause) => {
        if (active && request === requestId.current) setError(cause instanceof Error ? cause.message : "Request failed");
      })
      .finally(() => { if (active && request === requestId.current) setExercisesLoading(false); });
    return () => { active = false; requestId.current += 1; };
  }, [programEntry, programId, stage, uk]);

  function continueToFirstSet(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validDate(date)) {
      setError(uk ? "Введіть коректну календарну дату." : "Enter a valid calendar date.");
      return;
    }
    if (programEntry && !programs.some((program) => String(program.id) === programId)) {
      setError(uk ? "Оберіть активну програму." : "Choose an active program.");
      return;
    }
    setError(null);
    setExercisesLoading(true);
    setStage("first-set");
  }

  async function saveFirstSet(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedExercise || !validDate(date)) return;
    const parsedReps = Number(reps);
    if (!Number.isInteger(parsedReps) || parsedReps <= 0) {
      setError(uk ? "Вкажіть цілу кількість повторень." : "Enter a whole number of reps.");
      return;
    }
    const firstSet: Record<string, unknown> = {
      reps: parsedReps,
      rir: rir === "" ? null : Number(rir),
      comment: comment.trim() || null,
    };
    if (selectedExercise.resistanceType === RESISTANCE.EXTERNAL_WEIGHT) {
      const value = parseTrainingDecimal(loadKg);
      if (!Number.isFinite(value) || value < 0) {
        setError(uk ? "Вкажіть вагу підходу." : "Enter the set weight.");
        return;
      }
      firstSet.weightKg = value;
    } else if (selectedExercise.resistanceType === RESISTANCE.RESISTANCE_BAND) {
      const isUnspecified = loadKg.trim() === ""
        && bandResistanceMayBeUnspecified(selectedExercise.stableKey);
      const value = isUnspecified ? null : parseTrainingDecimal(loadKg);
      if (!isUnspecified && (!Number.isFinite(value) || value! < 0)) {
        setError(uk ? "Вкажіть номінальний опір стрічки." : "Enter the band's nominal resistance.");
        return;
      }
      firstSet.bandNominalResistanceKg = value;
    }
    const payload = JSON.stringify({
      programId: programEntry ? Number(programId) : null,
      trainingLocalDate: date,
      catalogExerciseId: selectedExercise.catalogId,
      firstSet,
    });
    if (operationRef.current?.payload !== payload) {
      operationRef.current = { payload, operationId: crypto.randomUUID() };
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/training/sessions/manual-retrospective", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": operationRef.current.operationId,
        },
        body: payload,
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      const selectedIndex = body.session.exercises.findIndex((exercise) =>
        exercise.sourceExerciseCatalogId === selectedExercise.catalogId);
      const nextSearch = new URLSearchParams({ returnTo: returnHref });
      if (selectedIndex >= 0) nextSearch.set("exercise", String(selectedIndex + 1));
      router.push(`/training/sessions/${body.session.id}/edit?${nextSearch.toString()}`);
    } catch {
      setError(uk ? "Не вдалося підтвердити збереження. Повторіть ту саму дію." : "Could not confirm the save. Retry the same action.");
    } finally {
      setSaving(false);
    }
  }

  const showLoad = selectedExercise?.resistanceType === RESISTANCE.EXTERNAL_WEIGHT
    || selectedExercise?.resistanceType === RESISTANCE.RESISTANCE_BAND;
  const optionalBandLoad = selectedExercise?.resistanceType === RESISTANCE.RESISTANCE_BAND
    && bandResistanceMayBeUnspecified(selectedExercise.stableKey);
  const loadLabel = selectedExercise?.resistanceType === RESISTANCE.RESISTANCE_BAND
    ? (uk
      ? `Номінальний опір стрічки, кг${optionalBandLoad ? " (необов’язково)" : ""}`
      : `Band nominal resistance, kg${optionalBandLoad ? " (optional)" : ""}`)
    : (uk ? "Вага, кг" : "Weight, kg");

  return (
    <main className={styles.page}>
      <TrainingSubpageNav uk={uk} />
      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <RetroCalendarIcon title={uk ? "Ретроспективний запис силового тренування" : "Retrospective strength entry"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Ретроспективний запис" : "Retrospective entry"}</p>
            <h1>{uk ? "Записати тренування" : "Record a training session"}</h1>
            <p className={styles.subpageSubtitle}>{uk
              ? "Вкажіть дату, оберіть програму за потреби та перший підхід. Час тренування й активна енергія залишаться невідомими."
              : "Choose the date, an optional program, and the first set. Workout time and active energy remain unknown."}</p>
          </div>
        </div>
        <Link className={styles.headerSubtleLink} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
      </header>

      <ol className={styles.retroStepStrip} aria-label={uk ? "Кроки запису" : "Entry steps"}>
        <li className={styles.retroStepItem} data-active={stage === "select" ? "true" : undefined} data-done={stage === "first-set" ? "true" : undefined}>
          <span>1</span>
          <strong>{uk ? "Дата і формат" : "Date & format"}</strong>
        </li>
        <li className={styles.retroStepItem} data-active={stage === "first-set" ? "true" : undefined}>
          <span>2</span>
          <strong>{uk ? "Перший підхід" : "First set"}</strong>
        </li>
      </ol>

      {stage === "select" ? (
        <form className={`${styles.panel} ${styles.retroFormPanel}`} onSubmit={continueToFirstSet}>
          <div className={styles.panelBody}>
            <div className={styles.formGrid}>
              <div className={styles.toggleRow} role="group" aria-label={uk ? "Формат запису" : "Entry format"}>
                <button
                  type="button"
                  className={styles.togglePill}
                  aria-pressed={programEntry}
                  onClick={() => {
                    setProgramEntry(true);
                    setError(null);
                  }}
                >
                  {uk ? "За програмою" : "From program"}
                </button>
                <button
                  type="button"
                  className={styles.togglePill}
                  aria-pressed={!programEntry}
                  onClick={() => {
                    setProgramEntry(false);
                    setError(null);
                  }}
                >
                  {uk ? "Без програми" : "Without program"}
                </button>
              </div>
              <label className={styles.field}>
                <span>{uk ? "Дата тренування" : "Training date"}</span>
                <input type="date" required value={date} onChange={(event) => setDate(event.target.value)} />
              </label>
              {programEntry && <label className={styles.field}>
                <span>{uk ? "Програма" : "Program"}</span>
                <select value={programId} onChange={(event) => setProgramId(event.target.value)} disabled={loading} required>
                  <option value="">{uk ? "Оберіть програму" : "Choose a program"}</option>
                  {programs.map((program) => <option value={program.id} key={program.id}>{program.name}</option>)}
                </select>
              </label>}
              {error && <p className={styles.errorBanner} role="alert">{error}</p>}
              <div className={styles.dialogActions}>
                <Link className={styles.secondaryButton} href={returnHref}>{uk ? "Скасувати" : "Cancel"}</Link>
                <button className={styles.primaryButton} type="submit" disabled={loading || saving || (programEntry && programs.length === 0)}>
                  {uk ? "Далі" : "Continue"}
                </button>
              </div>
            </div>
          </div>
        </form>
      ) : (
        <form className={`${styles.panel} ${styles.retroFormPanel}`} onSubmit={saveFirstSet}>
          <div className={styles.panelBody}>
            <div className={styles.formGrid}>
              <p className={styles.eyebrow}>{uk ? `Дата тренування · ${formatCalendarDay(date, intlLocale, "medium")}` : `Training date · ${formatCalendarDay(date, intlLocale, "medium")}`}</p>
              <label className={styles.field}>
                <span>{uk ? "Вправа" : "Exercise"}</span>
                <select value={exerciseId} onChange={(event) => setExerciseId(event.target.value)} disabled={exercisesLoading || saving} required>
                  {exercises.map((exercise) => <option value={exercise.catalogId} key={exercise.catalogId}>{exercise.name}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span>{uk ? "Повторення" : "Reps"}</span>
                <input type="number" min="1" step="1" required value={reps} onChange={(event) => setReps(event.target.value)} />
              </label>
              {showLoad && <label className={styles.field}>
                <span>{loadLabel}</span>
                <input type="number" min="0" max="1000" step="0.01" required={!optionalBandLoad} value={loadKg} onChange={(event) => setLoadKg(event.target.value)} />
              </label>}
              <label className={styles.field}>
                <span>{uk ? "RIR (необов’язково)" : "RIR (optional)"}</span>
                <input type="number" min="0" max="10" step="1" value={rir} onChange={(event) => setRir(event.target.value)} />
              </label>
              <label className={styles.field}>
                <span>{uk ? "Нотатка (необов’язково)" : "Note (optional)"}</span>
                <input type="text" maxLength={500} value={comment} onChange={(event) => setComment(event.target.value)} />
              </label>
              {error && <p className={styles.errorBanner} role="alert">{error}</p>}
              <div className={styles.dialogActions}>
                <button className={styles.secondaryButton} type="button" disabled={saving} onClick={() => { setStage("select"); setError(null); }}>
                  {uk ? "Назад" : "Back"}
                </button>
                <button className={styles.primaryButton} type="submit" disabled={saving || exercisesLoading || !selectedExercise}>
                  {saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти перший підхід" : "Save first set")}
                </button>
              </div>
            </div>
          </div>
        </form>
      )}
    </main>
  );
}
