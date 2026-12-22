"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import {
  TRAINING_LIMITS,
  recommendedResistanceTypeForCatalogStableKey,
} from "@/modules/training/training.constants";
import type {
  ExerciseCatalogDto,
  StrengthSessionDto,
  StrengthSetDto,
} from "@/modules/training/training.types";
import { resolveExerciseImageSrc } from "../../../exercise-images";
import { ExerciseLoadConfigEditor } from "../../../exercise-load-config-editor";
import { ExercisePicker } from "../../../exercise-picker";
import {
  PROGRAM_DRAG_START_PX,
  PROGRAM_TOUCH_LIFT_MS,
  PROGRAM_TOUCH_SCROLL_CANCEL_PX,
  moveProgramExercise,
  programAutoScrollStep,
  programDropTargetIndex,
  programExerciseRowDragStyle,
  type ProgramExerciseDrag,
  type ProgramRowBox,
} from "../../../program-exercise-drag";
import { ProgramBlueprintIcon, TrainingSubpageNav } from "../../../training-icons";
import { readApiError, trainingSessionTitle } from "../../../training-labels";
import { safeTrainingReturnHref } from "../../../training-url-state";
import styles from "../../../training.module.css";

function parseProgramPlannedSetsDraft(value: string, max: number): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : null;
}

type SessionPlanRow = {
  key: string;
  sessionExerciseId: number | null;
  catalogId: number | null;
  catalogName: string;
  stableKey: string | null;
  plannedSets: string;
  originalPlannedSets: number;
  sets: StrengthSetDto[];
};

function isInteractiveDragTarget(target: EventTarget | null): boolean {
  return target instanceof Element
    && Boolean(target.closest("button, input, select, textarea, a, label, summary, details"));
}

function measureExerciseRows(): ProgramRowBox[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-exercise-row]")).map((row) => {
    const rect = row.getBoundingClientRect();
    return { top: rect.top + window.scrollY, height: rect.height };
  });
}

function setsWordUk(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return "підходів";
  if (mod10 === 1) return "підхід";
  if (mod10 >= 2 && mod10 <= 4) return "підходи";
  return "підходів";
}

export function SessionPlanEditorClient({ sessionId }: { sessionId: number }) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnHref = safeTrainingReturnHref(
    searchParams.get("returnTo"),
    sessionId > 0 ? `/training/sessions/${sessionId}` : "/training",
  );

  const [session, setSession] = useState<StrengthSessionDto | null>(null);
  const [catalog, setCatalog] = useState<ExerciseCatalogDto[]>([]);
  const [rows, setRows] = useState<SessionPlanRow[]>([]);
  const [removedRows, setRemovedRows] = useState<SessionPlanRow[]>([]);
  const [addCatalogId, setAddCatalogId] = useState<string>("");
  const [addPlannedSets, setAddPlannedSets] = useState("3");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exerciseDrag, setExerciseDrag] = useState<ProgramExerciseDrag | null>(null);
  const [loading, setLoading] = useState(sessionId >= 1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidIdError = sessionId < 1
    ? (uk ? "Некоректний ідентифікатор тренування." : "Invalid workout session id.")
    : null;
  const shownError = invalidIdError ?? error;

  const exerciseCount = rows.length;
  const isFreeWorkout = session?.programId === null;
  const dragRef = useRef<ProgramExerciseDrag | null>(null);
  const nextKeyRef = useRef(1);

  useEffect(() => {
    if (sessionId < 1) return;
    let cancelled = false;
    void (async () => {
      try {
        const [sessionRes, catalogRes] = await Promise.all([
          fetch(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" }),
          fetch("/api/v1/training/exercises", { cache: "no-store" }),
        ]);
        if (!sessionRes.ok) {
          if (!cancelled) setError(await readApiError(sessionRes, uk));
          return;
        }
        const sessionBody = await sessionRes.json() as { session: StrengthSessionDto };
        const catalogBody = catalogRes.ok
          ? await catalogRes.json() as { exercises: ExerciseCatalogDto[] }
          : { exercises: [] };
        if (cancelled) return;
        setSession(sessionBody.session);
        setCatalog(catalogBody.exercises);
        if (catalogBody.exercises[0]) setAddCatalogId(String(catalogBody.exercises[0].id));
        const ordered = sessionBody.session.exercises.slice().sort((a, b) => a.order - b.order);
        setRows(ordered.map((exercise) => ({
          key: `existing-${exercise.id}`,
          sessionExerciseId: exercise.id,
          catalogId: exercise.sourceExerciseCatalogId,
          catalogName: exercise.snapshotExerciseName,
          stableKey: exercise.stableKey,
          plannedSets: String(exercise.plannedSets),
          originalPlannedSets: exercise.plannedSets,
          sets: exercise.sets,
        })));
      } catch {
        if (!cancelled) setError(uk ? "Не вдалося завантажити тренування." : "Could not load workout.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [sessionId, uk]);

  // Same pointer + touch long-press shift/insert drag-and-drop as ProgramEditorClient.
  useEffect(() => {
    if (loading || exerciseCount < 2) return;
    let pointerId: number | null = null;
    let pendingFrom: number | null = null;
    let startDocY = 0;
    let startViewportY = 0;
    let lastViewportY = 0;
    let isTouch = false;
    let touchId: number | null = null;
    let holdTimer: number | null = null;
    let scrollFrame: number | null = null;

    const clearHold = () => {
      if (holdTimer !== null) { window.clearTimeout(holdTimer); holdTimer = null; }
    };
    const clearAutoScroll = () => {
      if (scrollFrame !== null) { window.cancelAnimationFrame(scrollFrame); scrollFrame = null; }
    };
    const updateDragPosition = (viewportY: number) => {
      lastViewportY = viewportY;
      const current = dragRef.current;
      if (!current) return;
      const docY = viewportY + window.scrollY;
      const next: ProgramExerciseDrag = {
        ...current,
        dy: docY - startDocY,
        overIndex: programDropTargetIndex(docY, current.boxes, current.fromIndex),
      };
      dragRef.current = next;
      setExerciseDrag(next);
    };
    const runAutoScroll = () => {
      scrollFrame = null;
      if (!dragRef.current) return;
      const step = programAutoScrollStep(lastViewportY, window.innerHeight);
      if (step !== 0) {
        window.scrollBy(0, step);
        updateDragPosition(lastViewportY);
      }
      scrollFrame = window.requestAnimationFrame(runAutoScroll);
    };
    const beginDrag = (fromIndex: number, viewportY: number) => {
      const boxes = measureExerciseRows();
      if (boxes.length <= fromIndex) return;
      startDocY = viewportY + window.scrollY;
      lastViewportY = viewportY;
      const next: ProgramExerciseDrag = { fromIndex, dy: 0, overIndex: null, boxes };
      dragRef.current = next;
      setExerciseDrag(next);
      if (isTouch && scrollFrame === null) scrollFrame = window.requestAnimationFrame(runAutoScroll);
    };
    const finishDrag = (commit: boolean) => {
      clearHold();
      clearAutoScroll();
      const finished = dragRef.current;
      dragRef.current = null;
      pointerId = null;
      pendingFrom = null;
      isTouch = false;
      touchId = null;
      setExerciseDrag(null);
      if (commit && finished && finished.overIndex !== null) {
        const { fromIndex, overIndex } = finished;
        setRows((current) => moveProgramExercise(current, fromIndex, overIndex));
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || pointerId !== null || isInteractiveDragTarget(event.target)) return;
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-exercise-row]") : null;
      if (!row) return;
      const fromIndex = Number(row.dataset.exerciseIndex);
      if (!Number.isInteger(fromIndex) || fromIndex < 0) return;
      pointerId = event.pointerId;
      pendingFrom = fromIndex;
      startViewportY = event.clientY;
      lastViewportY = event.clientY;
      isTouch = event.pointerType === "touch";
      if (isTouch) {
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          if (pendingFrom !== null) beginDrag(pendingFrom, lastViewportY);
        }, PROGRAM_TOUCH_LIFT_MS);
      }
    };
    const onTouchStart = (event: TouchEvent) => {
      if (!isTouch || touchId !== null || pendingFrom === null) return;
      const touch = event.changedTouches[0];
      if (!touch) return;
      touchId = touch.identifier;
      startViewportY = touch.clientY;
      lastViewportY = touch.clientY;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      if (isTouch) {
        if (!dragRef.current) {
          lastViewportY = event.clientY;
          if (Math.abs(event.clientY - startViewportY) >= PROGRAM_TOUCH_SCROLL_CANCEL_PX) finishDrag(false);
        }
        return;
      }
      if (!dragRef.current) {
        if (pendingFrom === null || Math.abs(event.clientY - startViewportY) < PROGRAM_DRAG_START_PX) return;
        beginDrag(pendingFrom, startViewportY);
      }
      updateDragPosition(event.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!isTouch || touchId === null) return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === touchId);
      if (!touch) return;
      if (!dragRef.current) {
        lastViewportY = touch.clientY;
        if (Math.abs(touch.clientY - startViewportY) >= PROGRAM_TOUCH_SCROLL_CANCEL_PX) finishDrag(false);
        return;
      }
      event.preventDefault();
      updateDragPosition(touch.clientY);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      finishDrag(Boolean(dragRef.current));
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      finishDrag(false);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (!isTouch || touchId === null) return;
      if (Array.from(event.changedTouches).some((item) => item.identifier === touchId)) {
        finishDrag(Boolean(dragRef.current));
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchEnd);
    return () => {
      clearHold();
      clearAutoScroll();
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [loading, exerciseCount]);

  function moveRow(index: number, delta: -1 | 1) {
    setRows((current) => moveProgramExercise(current, index, index + delta));
  }

  function removeRow(index: number) {
    const target = rows[index];
    if (!target) return;
    if (target.sets.length > 0) {
      const count = target.sets.length;
      const warning = uk
        ? `УВАГА! У вправі «${target.catalogName}» ви вже записали ${count} ${setsWordUk(count)}. Якщо видалити цю вправу з поточного тренування, усі записані в ній підходи будуть назавжди видалені. Ви впевнені, що хочете її видалити?`
        : `WARNING! You already logged ${count} ${count === 1 ? "set" : "sets"} in “${target.catalogName}”. Removing this exercise from the current workout will permanently delete all of its recorded sets. Are you sure you want to delete it?`;
      if (!window.confirm(warning)) return;
    } else if (!window.confirm(uk ? `Прибрати вправу «${target.catalogName}» з поточного тренування?` : `Remove “${target.catalogName}” from the current workout?`)) {
      return;
    }
    setRows((current) => current.filter((_, i) => i !== index));
    if (target.sessionExerciseId !== null) {
      setRemovedRows((current) => [...current, target]);
    }
  }

  function addExerciseFromPicker(): boolean {
    const chosen = catalog.find((item) => String(item.id) === addCatalogId);
    if (!chosen) return false;
    let setsValue = "0";
    if (!isFreeWorkout) {
      const parsedSets = parseProgramPlannedSetsDraft(addPlannedSets, TRAINING_LIMITS.maxPlannedSets);
      if (parsedSets === null) {
        setError(uk ? `Вкажіть кількість підходів від 1 до ${TRAINING_LIMITS.maxPlannedSets}.` : `Enter planned sets from 1 to ${TRAINING_LIMITS.maxPlannedSets}.`);
        return false;
      }
      setsValue = String(parsedSets);
    }
    setError(null);
    setRows((current) => [
      ...current,
      {
        key: `added-${nextKeyRef.current++}`,
        sessionExerciseId: null,
        catalogId: chosen.id,
        catalogName: chosen.name,
        stableKey: chosen.stableKey,
        plannedSets: setsValue,
        originalPlannedSets: Number(setsValue),
        sets: [],
      },
    ]);
    return true;
  }

  async function saveChanges(event: React.FormEvent) {
    event.preventDefault();
    if (!session) return;

    const plannedByRow: number[] = [];
    for (const row of rows) {
      if (isFreeWorkout) {
        plannedByRow.push(0);
      } else {
        const parsed = parseProgramPlannedSetsDraft(row.plannedSets, TRAINING_LIMITS.maxPlannedSets);
        if (parsed === null) {
          setError(uk ? `Вкажіть кількість підходів від 1 до ${TRAINING_LIMITS.maxPlannedSets} для «${row.catalogName}».` : `Enter planned sets from 1 to ${TRAINING_LIMITS.maxPlannedSets} for “${row.catalogName}”.`);
          return;
        }
        plannedByRow.push(parsed);
      }
    }

    setSaving(true);
    setError(null);
    try {
      // 1. Delete removed exercises (deleting any recorded sets first as confirmed by user).
      for (const removed of removedRows) {
        if (removed.sessionExerciseId === null) continue;
        for (const set of removed.sets) {
          const delSetRes = await fetch(`/api/v1/training/sessions/${sessionId}/sets/${set.id}`, { method: "DELETE" });
          if (!delSetRes.ok && delSetRes.status !== 404) {
            setError(await readApiError(delSetRes, uk));
            return;
          }
        }
        const delExRes = await fetch(`/api/v1/training/sessions/${sessionId}/exercises/${removed.sessionExerciseId}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: true }),
        });
        if (!delExRes.ok && delExRes.status !== 404) {
          setError(await readApiError(delExRes, uk));
          return;
        }
      }

      // 2. Add newly inserted exercises and capture their created sessionExerciseIds.
      const resolvedIds: number[] = [];
      const knownIds = new Set(
        rows.map((r) => r.sessionExerciseId).filter((id): id is number => id !== null),
      );
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        const plannedSets = plannedByRow[i]!;
        if (row.sessionExerciseId === null) {
          if (row.catalogId === null) continue;
          const addRes = await fetch(`/api/v1/training/sessions/${sessionId}/exercises`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ catalogId: row.catalogId, plannedSets }),
          });
          if (!addRes.ok) {
            setError(await readApiError(addRes, uk));
            return;
          }
          const body = await addRes.json() as { session: StrengthSessionDto };
          const created = body.session.exercises.find((ex) => !knownIds.has(ex.id) && ex.sourceExerciseCatalogId === row.catalogId)
            ?? body.session.exercises.find((ex) => !knownIds.has(ex.id));
          if (created) {
            knownIds.add(created.id);
            resolvedIds.push(created.id);
          }
        } else {
          resolvedIds.push(row.sessionExerciseId);
          // 3. Update plannedSets if changed.
          if (!isFreeWorkout && plannedSets !== row.originalPlannedSets) {
            const patchRes = await fetch(`/api/v1/training/sessions/${sessionId}/exercises/${row.sessionExerciseId}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ plannedSets }),
            });
            if (!patchRes.ok) {
              setError(await readApiError(patchRes, uk));
              return;
            }
          }
        }
      }

      // 4. Commit final exercise order in one request.
      if (resolvedIds.length > 0) {
        const reorderRes = await fetch(`/api/v1/training/sessions/${sessionId}/exercises`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ exerciseIds: resolvedIds }),
        });
        if (!reorderRes.ok) {
          setError(await readApiError(reorderRes, uk));
          return;
        }
      }

      router.push(returnHref);
      router.refresh();
    } catch {
      setError(uk ? "Не вдалося зберегти зміни тренування." : "Could not save workout changes.");
    } finally {
      setSaving(false);
    }
  }

  const totalPlannedSets = rows.reduce((sum, row) => {
    const parsed = Number.parseInt(row.plannedSets.trim(), 10);
    return sum + (Number.isInteger(parsed) && parsed > 0 ? parsed : 0);
  }, 0);

  return (
    <main className={styles.page}>
      <TrainingSubpageNav uk={uk} />

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <ProgramBlueprintIcon title={uk ? "Редагування складу поточного тренування" : "Edit current workout exercises"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Поточне тренування · лише ця сесія" : "Current workout · this session only"}</p>
            <h1>
              {session
                ? `${uk ? "Редагування" : "Edit"}: ${trainingSessionTitle(session.programName, uk)}`
                : (uk ? "Редагувати тренування" : "Edit workout")}
            </h1>
            <p className={styles.subpageSubtitle}>
              {uk
                ? "Зміни застосуються лише до цього тренування (шаблон програми не зміниться). Перетягуйте вправи на нове місце або додавайте нові з каталогу."
                : "Changes apply only to this session (your program template stays untouched). Drag exercises into place or add new ones from the catalog."}
            </p>
          </div>
        </div>
        <div className={styles.programViewActions}>
          <Link className={styles.headerSubtleLink} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
        </div>
      </header>

      {shownError && <div className={styles.errorBanner} role="alert">{shownError}</div>}

      {loading ? (
        <p className={styles.cardMeta}>{uk ? "Завантаження…" : "Loading…"}</p>
      ) : session && (
        <form className={styles.panel} onSubmit={(event) => void saveChanges(event)}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Вправи поточного тренування" : "Exercises in this workout"}</h2>
              <p>{uk ? "Порядок, підходи, додавання та прибирання" : "Order, planned sets, add or remove"}</p>
            </div>
            <div className={styles.subpageStatStrip}>
              <span className={styles.subpageStatChip}>
                <b>{rows.length}</b> {uk ? "вправ" : "exercises"}
              </span>
              {!isFreeWorkout && (
                <span className={styles.subpageStatChip}>
                  <b>{totalPlannedSets}</b> {uk ? "підходів" : "sets"}
                </span>
              )}
            </div>
          </div>

          <div className={`${styles.panelBody} ${styles.formGrid}`}>
            <div className={styles.exerciseEditor}>
              {rows.length === 0 ? (
                <div className={styles.empty}>
                  <span>{uk ? "У тренуванні немає вправ. Додайте з каталогу нижче." : "No exercises in this workout. Add from the catalog below."}</span>
                </div>
              ) : rows.map((row, index) => {
                const catalogExercise = row.catalogId !== null
                  ? catalog.find((item) => item.id === row.catalogId)
                  : undefined;
                const imageSrc = resolveExerciseImageSrc({
                  stableKey: row.stableKey ?? catalogExercise?.stableKey,
                  catalogName: catalogExercise?.name,
                  snapshotExerciseName: row.catalogName,
                });
                return (
                  <article
                    className={styles.exerciseRow}
                    key={row.key}
                    data-exercise-row
                    data-exercise-index={index}
                    data-dragging={exerciseDrag?.fromIndex === index ? "true" : undefined}
                    data-drop-target={exerciseDrag?.overIndex === index ? "true" : undefined}
                    style={programExerciseRowDragStyle(exerciseDrag, index)}
                  >
                    <div className={styles.exerciseRowHeader}>
                      <div className={styles.programExerciseIdentity}>
                        <span className={styles.exerciseIndexBadge} aria-hidden="true">{index + 1}</span>
                        {imageSrc && (
                          <Image className={styles.programExerciseThumbnail} src={imageSrc} alt="" width={64} height={64} unoptimized={process.env.NODE_ENV !== "production"} />
                        )}
                        <div>
                          <strong>{row.catalogName}</strong>
                          {row.sets.length > 0 && (
                            <p className={styles.cardMeta}>
                              <span className={styles.badgeSuccess}>
                                {uk
                                  ? `Записано ${row.sets.length} ${setsWordUk(row.sets.length)}`
                                  : `${row.sets.length} ${row.sets.length === 1 ? "set" : "sets"} logged`}
                              </span>
                            </p>
                          )}
                        </div>
                      </div>
                      <div className={styles.rowActions}>
                        <button aria-label={uk ? `Перемістити ${row.catalogName} вище` : `Move ${row.catalogName} up`} className={styles.reorderButton} type="button" onClick={() => moveRow(index, -1)} disabled={index === 0 || saving}>
                          ↑
                        </button>
                        <button aria-label={uk ? `Перемістити ${row.catalogName} нижче` : `Move ${row.catalogName} down`} className={styles.reorderButton} type="button" onClick={() => moveRow(index, 1)} disabled={index === rows.length - 1 || saving}>
                          ↓
                        </button>
                        <button className={styles.dangerButton} type="button" disabled={saving} onClick={() => removeRow(index)}>
                          {uk ? "Прибрати" : "Remove"}
                        </button>
                      </div>
                    </div>

                    {!isFreeWorkout && (
                      <div className={styles.exerciseFields}>
                        <label className={styles.field}>
                          <span>{uk ? "Підходи" : "Planned sets"}</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={row.plannedSets}
                            disabled={saving}
                            onChange={(event) => {
                              const plannedSets = event.target.value;
                              setRows((current) => current.map((item, i) => (
                                i === index ? { ...item, plannedSets } : item
                              )));
                            }}
                          />
                        </label>
                      </div>
                    )}

                    {row.catalogId !== null && catalogExercise && (
                      <ExerciseLoadConfigEditor
                        key={row.key}
                        catalogId={row.catalogId}
                        configuration={catalogExercise.loadAccountingConfig}
                        stableKey={catalogExercise.stableKey}
                        exerciseName={catalogExercise.name}
                        resistanceType={recommendedResistanceTypeForCatalogStableKey(catalogExercise.stableKey)}
                        uk={uk}
                        onSaved={(configuration) => {
                          setCatalog((items) => items.map((item) => item.id === row.catalogId
                            ? { ...item, loadAccountingConfig: configuration }
                            : item));
                        }}
                      />
                    )}
                  </article>
                );
              })}

              <div className={styles.addExercise}>
                <button
                  className={styles.secondaryButton}
                  type="button"
                  disabled={saving || catalog.length === 0}
                  onClick={() => {
                    setError(null);
                    setAddPlannedSets("3");
                    setPickerOpen(true);
                  }}
                >
                  {uk ? "Обрати вправу з каталогу" : "Choose exercise from catalog"}
                </button>
              </div>
            </div>

            <div className={styles.formActions}>
              <Link className={styles.secondaryButton} href={returnHref}>
                {uk ? "Скасувати" : "Cancel"}
              </Link>
              <button className={styles.primaryButton} type="submit" disabled={saving}>
                {saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти зміни" : "Save changes")}
              </button>
            </div>
          </div>
        </form>
      )}

      {pickerOpen && (
        <ExercisePicker
          open
          exercises={catalog}
          uk={uk}
          selectedId={addCatalogId ? Number(addCatalogId) : null}
          loading={loading}
          error={error}
          onSelect={(exercise) => setAddCatalogId(String(exercise.id))}
          onClose={() => setPickerOpen(false)}
          onConfirm={() => {
            if (addExerciseFromPicker()) setPickerOpen(false);
          }}
          confirmLabel={uk ? "Додати вправу" : "Add exercise"}
          footerContent={!isFreeWorkout ? (
            <div className={styles.exerciseFields}>
              <label className={styles.field}>
                <span>{uk ? "Планові підходи" : "Planned sets"}</span>
                <input type="text" inputMode="numeric" value={addPlannedSets} onChange={(event) => setAddPlannedSets(event.target.value)} />
              </label>
            </div>
          ) : undefined}
        />
      )}
    </main>
  );
}
