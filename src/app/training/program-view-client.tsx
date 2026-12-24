"use client";

import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import { exercisesWord } from "@/i18n/count-word";
import type { TrainingProgramDto } from "@/modules/training/training.types";
import { resolveExerciseImageSrc } from "./exercise-images";
import { ProgramBlueprintIcon, TrainingSubpageNav } from "./training-icons";
import { readApiError } from "./training-labels";
import { safeTrainingReturnHref } from "./training-url-state";
import styles from "./training.module.css";

/**
 * Read-only program screen. It loads the program through the existing GET
 * endpoint and renders no inputs, reorder/remove controls, catalog picker,
 * save, or archive action. Editing stays in the existing program builder.
 */
export function ProgramViewClient({ programId }: { programId: number | null }) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const searchParams = useSearchParams();
  const returnHref = safeTrainingReturnHref(searchParams.get("returnTo"), "/training");
  const [program, setProgram] = useState<TrainingProgramDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stableKeyByCatalogId, setStableKeyByCatalogId] = useState<Record<number, string | null>>({});
  const missingProgramMessage = programId === null ? (uk ? "Програму не знайдено." : "Program not found.") : null;
  const shownError = missingProgramMessage ?? error;
  const shownLoading = programId === null ? false : loading;

  useEffect(() => {
    // A missing program id is derived during render below; no state update here.
    if (programId === null) return;
    let cancelled = false;
    // Reset the view for the newly requested program before its fetch starts (same pattern as backfill-client).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    // Stable keys only pick the illustration; a failed catalog read leaves the list text-only and never blocks it.
    fetch("/api/v1/training/exercises", { cache: "no-store" })
      .then(async (response) => (response.ok
        ? await response.json() as { exercises: Array<{ id: number; stableKey: string | null }> }
        : null))
      .then((body) => {
        if (!cancelled && body) {
          setStableKeyByCatalogId(Object.fromEntries(body.exercises.map((item) => [item.id, item.stableKey])));
        }
      })
      .catch(() => undefined);
    fetch(`/api/v1/training/programs/${programId}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readApiError(response, uk));
        return response.json() as Promise<{ program: TrainingProgramDto }>;
      })
      .then((body) => {
        if (!cancelled) setProgram(body.program);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof Error && caught.message
          ? caught.message
          : (uk ? "Не вдалося завантажити програму." : "Could not load the program."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [programId, uk]);

  const exercises = program?.exercises.slice().sort((a, b) => a.order - b.order) ?? [];
  const totalPlannedSets = exercises.reduce((sum, exercise) => sum + (exercise.plannedSets > 0 ? exercise.plannedSets : 0), 0);
  const imageSrcByExerciseId = new Map(exercises.map((exercise) => [exercise.id, resolveExerciseImageSrc({
    stableKey: stableKeyByCatalogId[exercise.catalogId],
    catalogName: exercise.catalogName,
    snapshotExerciseName: exercise.catalogName,
  })]));

  return (
    <main className={styles.page}>
      <TrainingSubpageNav uk={uk} />

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <ProgramBlueprintIcon title={uk ? "Перегляд силової програми" : "Read-only strength program"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Програма тренувань" : "Training program"}</p>
            <h1>{program?.name ?? (uk ? "Програма" : "Program")}</h1>
            <p className={styles.subpageSubtitle}>
              {uk
                ? "Лише перегляд. Програму з цього екрана змінити не можна."
                : "View only. This screen cannot change the program."}
            </p>
          </div>
        </div>
        <div className={styles.programViewActions}>
          <Link className={styles.headerSubtleLink} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
          {programId !== null && (
            <Link className={styles.primaryButton} href={`/training/programs/${programId}?returnTo=${encodeURIComponent(returnHref)}`}>
              {uk ? "Почати редагування" : "Start editing"}
            </Link>
          )}
        </div>
      </header>

      {shownError && <div className={styles.errorBanner} role="alert">{shownError}</div>}

      {shownLoading ? (
        <p className={styles.cardMeta} role="status">{uk ? "Завантаження…" : "Loading…"}</p>
      ) : program && (
        <section className={styles.panel} aria-labelledby="program-view-exercises">
          <div className={styles.panelHeader}>
            <div>
              <h2 id="program-view-exercises">{uk ? "Вправи" : "Exercises"}</h2>
              <p>{`${exercises.length} ${exercisesWord(exercises.length, uk)}`}</p>
            </div>
            {exercises.length > 0 && (
              <div className={styles.subpageStatStrip}>
                <span className={styles.subpageStatChip}>
                  <b>{exercises.length}</b> {exercisesWord(exercises.length, uk)}
                </span>
                <span className={styles.subpageStatChip}>
                  <b>{totalPlannedSets}</b> {uk ? "підходів" : "planned sets"}
                </span>
              </div>
            )}
          </div>
          <div className={styles.panelBody}>
            {exercises.length === 0 ? (
              <div className={styles.empty}>
                <span>{uk ? "У програмі ще немає вправ." : "This program has no exercises yet."}</span>
              </div>
            ) : (
              <ol className={styles.programViewList} aria-label={uk ? "Список вправ" : "Exercise list"}>
                {exercises.map((exercise, index) => (
                  <li className={`${styles.exerciseRow} ${styles.subpageInteractiveCard}`} key={exercise.id}>
                    <div className={styles.programViewItem}>
                      {imageSrcByExerciseId.get(exercise.id) && (
                        <Image
                          className={styles.programViewThumbnail}
                          src={imageSrcByExerciseId.get(exercise.id) ?? ""}
                          alt=""
                          width={96}
                          height={96}
                          unoptimized={process.env.NODE_ENV !== "production"}
                        />
                      )}
                      <div className={styles.programViewBody}>
                        <div className={styles.exerciseTitleRow}>
                          <span className={styles.exerciseIndexBadge} aria-hidden="true">{index + 1}</span>
                          <strong>{exercise.catalogName}</strong>
                        </div>
                        <dl className={styles.programViewMeta}>
                      <div>
                        <dt>{uk ? "Підходи" : "Planned sets"}</dt>
                        <dd>{exercise.plannedSets}</dd>
                      </div>
                      <div>
                        <dt>{uk ? "Повторення" : "Reps"}</dt>
                        <dd>{formatRange(exercise.plannedRepsMin, exercise.plannedRepsMax, uk)}</dd>
                      </div>
                      <div>
                        <dt>{uk ? "Цільовий RIR" : "Target RIR"}</dt>
                        <dd>{exercise.plannedRir ?? (uk ? "не задано" : "not set")}</dd>
                      </div>
                    </dl>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      )}
    </main>
  );
}

function formatRange(min: number | null | undefined, max: number | null | undefined, uk: boolean): string {
  if (min == null && max == null) return uk ? "не задано" : "not set";
  if (min != null && max != null) return min === max ? String(min) : `${min}–${max}`;
  return String(min ?? max);
}
