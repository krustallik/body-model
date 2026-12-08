"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import { recommendedResistanceTypeForCatalogStableKey } from "@/modules/training/training.constants";
import type { ExerciseCatalogDto, TrainingProgramDto } from "@/modules/training/training.types";
import { ExerciseLoadConfigEditor } from "./exercise-load-config-editor";
import { resolveExerciseImageSrc } from "./exercise-images";
import { ExercisePicker } from "./exercise-picker";
import { EXERCISE_PICKER_URL_PARAMS, openExercisePickerUrl, resolveExercisePickerMovement, updateExercisePickerUrl, useExercisePickerOpenFromUrl } from "./exercise-picker-url-state";
import { readApiError } from "./training-labels";
import { safeTrainingReturnHref } from "./training-url-state";
import styles from "./training.module.css";

type DraftExercise = {
  key: string;
  catalogId: number;
  catalogName: string;
  plannedSets: string;
  plannedRepsMin: number | null;
  plannedRepsMax: number | null;
  plannedRir: number | null;
};

function newKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ProgramEditorClient({
  programId,
}: {
  programId?: number;
}) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnHref = safeTrainingReturnHref(searchParams.get("returnTo"), "/training");

  function returnToHubAfterMutation() {
    const target = new URL(returnHref, "https://bodycast.invalid");
    if (target.pathname === "/training" || target.pathname.startsWith("/training/")) {
      target.searchParams.set("programsRefresh", String(Date.now()));
    }
    router.push(`${target.pathname}${target.search}${target.hash}`);
    router.refresh();
  }
  const isEdit = programId !== undefined;

  const [name, setName] = useState("");
  const [exercises, setExercises] = useState<DraftExercise[]>([]);
  const [catalog, setCatalog] = useState<ExerciseCatalogDto[]>([]);
  const [addCatalogId, setAddCatalogId] = useState<string>("");
  const [addPlannedSets, setAddPlannedSets] = useState("3");
  const exercisePickerOpen = useExercisePickerOpenFromUrl();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setError(null);
      try {
        const catalogRes = await fetch("/api/v1/training/exercises", { cache: "no-store" });
        if (!catalogRes.ok) {
          if (!cancelled) setError(await readApiError(catalogRes, uk));
          return;
        }
        const catalogBody = await catalogRes.json() as { exercises: ExerciseCatalogDto[] };
        if (!cancelled) {
          setCatalog(catalogBody.exercises);
          const currentUrl = new URL(window.location.href);
          const pickerOpen = currentUrl.searchParams.get(EXERCISE_PICKER_URL_PARAMS.open) === "1";
          const requestedExercise = resolveExercisePickerMovement(
            catalogBody.exercises,
            currentUrl.searchParams.get(EXERCISE_PICKER_URL_PARAMS.movement),
          );
          if (pickerOpen) setAddCatalogId(requestedExercise ? String(requestedExercise.id) : "");
          else if (catalogBody.exercises[0]) setAddCatalogId(String(catalogBody.exercises[0].id));
        }

        if (programId !== undefined) {
          const programRes = await fetch(`/api/v1/training/programs/${programId}`, { cache: "no-store" });
          if (!programRes.ok) {
            if (!cancelled) setError(await readApiError(programRes, uk));
            return;
          }
          const programBody = await programRes.json() as { program: TrainingProgramDto };
          if (!cancelled) {
            setName(programBody.program.name);
            setExercises(programBody.program.exercises
              .slice()
              .sort((a, b) => a.order - b.order)
              .map((exercise) => ({
                key: newKey(),
                catalogId: exercise.catalogId,
                catalogName: exercise.catalogName,
                plannedSets: String(exercise.plannedSets),
                plannedRepsMin: exercise.plannedRepsMin ?? null,
                plannedRepsMax: exercise.plannedRepsMax ?? null,
                plannedRir: exercise.plannedRir ?? null,
              })));
          }
        }
      } catch {
        if (!cancelled) setError(uk ? "Не вдалося завантажити редактор." : "Could not load the editor.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [programId, uk]);

  function addExercise(): boolean {
    const catalogId = Number(addCatalogId);
    const plannedSets = Number(addPlannedSets);
    const item = catalog.find((entry) => entry.id === catalogId);
    if (!item || !Number.isInteger(plannedSets) || plannedSets < 1 || plannedSets > 50) {
      setError(uk ? "Оберіть вправу та кількість підходів." : "Pick an exercise and planned sets.");
      return false;
    }
    setExercises((current) => [
      ...current,
      {
        key: newKey(),
        catalogId: item.id,
        catalogName: item.name,
        plannedSets: String(plannedSets),
        plannedRepsMin: null,
        plannedRepsMax: null,
        plannedRir: null,
      },
    ]);
    setError(null);
    return true;
  }

  function selectCatalogExercise(catalogId: string) {
    setAddCatalogId(catalogId);
  }

  function openExercisePicker() {
    const requestedExercise = resolveExercisePickerMovement(
      catalog,
      new URL(window.location.href).searchParams.get(EXERCISE_PICKER_URL_PARAMS.movement),
    );
    setAddCatalogId(requestedExercise ? String(requestedExercise.id) : "");
    openExercisePickerUrl();
  }

  function closeExercisePicker() {
    updateExercisePickerUrl({ [EXERCISE_PICKER_URL_PARAMS.open]: null });
  }

  function moveExercise(index: number, direction: -1 | 1) {
    setExercises((current) => {
      const next = current.slice();
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      const tmp = next[index]!;
      next[index] = next[target]!;
      next[target] = tmp;
      return next;
    });
  }

  function removeExercise(index: number) {
    setExercises((current) => current.filter((_, i) => i !== index));
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError(uk ? "Вкажіть назву програми." : "Enter a program name.");
      return;
    }
    if (exercises.length === 0) {
      setError(uk ? "Додайте хоча б одну вправу." : "Add at least one exercise.");
      return;
    }
    const plannedSetCounts: number[] = [];
    for (const exercise of exercises) {
      const plannedSets = exercise.plannedSets.trim() === "" ? Number.NaN : Number(exercise.plannedSets);
      if (!Number.isInteger(plannedSets) || plannedSets < 1 || plannedSets > 50) {
        setError(uk
          ? "Кількість підходів має бути цілим числом від 1 до 50."
          : "Planned sets must be a whole number from 1 to 50.");
        return;
      }
      plannedSetCounts.push(plannedSets);
    }
    if (exercises.some((exercise) => exercise.plannedRepsMin !== null
      && exercise.plannedRepsMax !== null
      && exercise.plannedRepsMin > exercise.plannedRepsMax)) {
      setError(uk ? "Мінімум повторень не може перевищувати максимум." : "Minimum reps cannot exceed maximum reps.");
      return;
    }
    setSaving(true);
    setError(null);
    const payload = {
      name: name.trim(),
      exercises: exercises.map((exercise, order) => ({
        catalogId: exercise.catalogId,
        plannedSets: plannedSetCounts[order]!,
        plannedRepsMin: exercise.plannedRepsMin,
        plannedRepsMax: exercise.plannedRepsMax,
        plannedRir: exercise.plannedRir,
        order,
      })),
    };
    try {
      const response = await fetch(
        isEdit ? `/api/v1/training/programs/${programId}` : "/api/v1/training/programs",
        {
          method: isEdit ? "PATCH" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      returnToHubAfterMutation();
    } catch {
      setError(uk ? "Не вдалося зберегти програму." : "Could not save the program.");
    } finally {
      setSaving(false);
    }
  }

  async function archive() {
    if (programId === undefined) return;
    if (!window.confirm(uk ? "Архівувати програму?" : "Archive this program?")) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/v1/training/programs/${programId}/archive`, { method: "POST" });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      returnToHubAfterMutation();
    } catch {
      setError(uk ? "Не вдалося архівувати." : "Could not archive.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.navRow}>
        <strong>BodyCast</strong>
        <AppNav active="training" />
      </div>

      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Конструктор програм" : "Program builder"}</p>
          <h1>{isEdit ? (uk ? "Редагувати програму" : "Edit program") : (uk ? "Нова програма" : "New program")}</h1>
          <p className={styles.intro}>
            {uk
              ? "Вправи з каталогу API. Переставляйте перетягуванням або кнопками зі стрілками."
              : "Exercises come from the catalog API. Drag to reorder or use the arrow buttons."}
          </p>
        </div>
        <div className={styles.programViewActions}>
          {programId !== undefined && (
            <Link className={styles.secondaryButton} href={`/training/programs/${programId}/view?returnTo=${encodeURIComponent(returnHref)}`}>
              {uk ? "Переглянути без редагування" : "View without editing"}
            </Link>
          )}
          <Link className={styles.secondaryButton} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
        </div>
      </header>

      {error && <div className={styles.errorBanner} role="alert">{error}</div>}

      {loading ? (
        <p className={styles.cardMeta}>{uk ? "Завантаження…" : "Loading…"}</p>
      ) : (
        <form className={styles.panel} onSubmit={(event) => void onSubmit(event)}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Параметри" : "Details"}</h2>
              <p>{uk ? "Назва та склад програми" : "Name and exercise list"}</p>
            </div>
          </div>
          <div className={`${styles.panelBody} ${styles.formGrid}`}>
            <label className={styles.field}>
              <span>{uk ? "Назва" : "Name"}</span>
              <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={160} />
            </label>

            <div className={styles.exerciseEditor}>
              <strong>{uk ? "Вправи" : "Exercises"}</strong>
              {exercises.length === 0 ? (
                <div className={styles.empty}>
                  <span>{uk ? "Додайте вправи з каталогу нижче." : "Add exercises from the catalog below."}</span>
                </div>
              ) : exercises.map((exercise, index) => {
                const catalogExercise = catalog.find((item) => item.id === exercise.catalogId);
                const imageSrc = resolveExerciseImageSrc({
                  stableKey: catalogExercise?.stableKey,
                  catalogName: catalogExercise?.name,
                  snapshotExerciseName: exercise.catalogName,
                });
                return (
                  <article
                    className={styles.exerciseRow}
                    key={exercise.key}
                    draggable
                    onDragStart={(event) => { event.dataTransfer.setData("text/plain", String(index)); event.dataTransfer.effectAllowed = "move"; }}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => { event.preventDefault(); const from = Number(event.dataTransfer.getData("text/plain")); if (Number.isInteger(from) && from !== index) { setExercises((current) => { const next = current.slice(); const [moved] = next.splice(from, 1); if (moved) next.splice(index, 0, moved); return next; }); } }}
                  >
                    <div className={styles.exerciseRowHeader}>
                      <div className={styles.programExerciseIdentity}>
                        {imageSrc && (
                          <Image className={styles.programExerciseThumbnail} src={imageSrc} alt="" width={64} height={64} unoptimized={process.env.NODE_ENV !== "production"} />
                        )}
                        <strong>{exercise.catalogName}</strong>
                      </div>
                      <div className={styles.rowActions}>
                        <button aria-label={uk ? `Перемістити ${exercise.catalogName} вище` : `Move ${exercise.catalogName} up`} className={styles.reorderButton} type="button" onClick={() => moveExercise(index, -1)} disabled={index === 0}>
                          ↑
                        </button>
                        <button aria-label={uk ? `Перемістити ${exercise.catalogName} нижче` : `Move ${exercise.catalogName} down`} className={styles.reorderButton} type="button" onClick={() => moveExercise(index, 1)} disabled={index === exercises.length - 1}>
                          ↓
                        </button>
                        <button className={styles.dangerButton} type="button" onClick={() => removeExercise(index)}>
                          {uk ? "Прибрати" : "Remove"}
                        </button>
                      </div>
                    </div>
                    <div className={styles.exerciseFields}>
                      <label className={styles.field}>
                        <span>{uk ? "Підходи" : "Planned sets"}</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={exercise.plannedSets}
                          onChange={(event) => {
                            const plannedSets = event.target.value;
                            setExercises((current) => current.map((item, i) => (
                              i === index ? { ...item, plannedSets } : item
                            )));
                          }}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>{uk ? "Повторення від" : "Reps from"}</span>
                        <input type="number" min={1} max={10000} value={exercise.plannedRepsMin ?? ""} onChange={(event) => {
                          const value = event.target.value === "" ? null : Number(event.target.value);
                          setExercises((current) => current.map((item, i) => i === index
                            ? { ...item, plannedRepsMin: value !== null && Number.isFinite(value) ? value : null }
                            : item));
                        }} />
                      </label>
                      <label className={styles.field}>
                        <span>{uk ? "Повторення до" : "Reps to"}</span>
                        <input type="number" min={1} max={10000} value={exercise.plannedRepsMax ?? ""} onChange={(event) => {
                          const value = event.target.value === "" ? null : Number(event.target.value);
                          setExercises((current) => current.map((item, i) => i === index
                            ? { ...item, plannedRepsMax: value !== null && Number.isFinite(value) ? value : null }
                            : item));
                        }} />
                      </label>
                      <label className={styles.field}>
                        <span>{uk ? "Цільовий RIR" : "Target RIR"}</span>
                        <input type="number" min={0} max={10} value={exercise.plannedRir ?? ""} onChange={(event) => {
                          const value = event.target.value === "" ? null : Number(event.target.value);
                          setExercises((current) => current.map((item, i) => i === index
                            ? { ...item, plannedRir: value !== null && Number.isFinite(value) ? value : null }
                            : item));
                        }} />
                      </label>
                    </div>
                    <ExerciseLoadConfigEditor
                      key={exercise.key}
                      catalogId={exercise.catalogId}
                      configuration={catalogExercise?.loadAccountingConfig}
                      stableKey={catalogExercise?.stableKey}
                      exerciseName={catalogExercise?.name ?? exercise.catalogName}
                      resistanceType={recommendedResistanceTypeForCatalogStableKey(catalogExercise?.stableKey)}
                      uk={uk}
                      onSaved={(configuration) => {
                        setCatalog((items) => items.map((item) => item.id === exercise.catalogId
                          ? { ...item, loadAccountingConfig: configuration }
                          : item));
                      }}
                    />
                  </article>
                );
              })}

              <div className={styles.addExercise}>
                <button className={styles.secondaryButton} type="button" disabled={loading || catalog.length === 0} onClick={openExercisePicker}>
                  {uk ? "Обрати вправу з каталогу" : "Choose exercise from catalog"}
                </button>
              </div>
            </div>

            <div className={styles.formActions}>
              {isEdit && (
                <button className={styles.dangerButton} type="button" disabled={saving} onClick={() => void archive()}>
                  {uk ? "Архівувати" : "Archive"}
                </button>
              )}
              <button className={styles.primaryButton} type="submit" disabled={saving}>
                {saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти" : "Save")}
              </button>
            </div>
          </div>
        </form>
      )}
      {exercisePickerOpen && (
        <ExercisePicker
          open
          exercises={catalog}
          uk={uk}
          selectedId={addCatalogId ? Number(addCatalogId) : null}
          loading={loading}
          error={error}
          onSelect={(exercise) => selectCatalogExercise(String(exercise.id))}
          onClose={closeExercisePicker}
          onConfirm={() => {
            if (addExercise()) closeExercisePicker();
          }}
          confirmLabel={uk ? "Додати вправу" : "Add exercise"}
          footerContent={(
            <div className={styles.exerciseFields}>
              <label className={styles.field}>
                <span>{uk ? "Планові підходи" : "Planned sets"}</span>
                <input type="text" inputMode="numeric" value={addPlannedSets} onChange={(event) => setAddPlannedSets(event.target.value)} />
              </label>
            </div>
          )}
        />
      )}
    </main>
  );
}
