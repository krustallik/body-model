"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import { exercisesWord } from "@/i18n/count-word";
import { ProgramBlueprintIcon, TrainingSubpageNav } from "./training-icons";
import { recommendedResistanceTypeForCatalogStableKey } from "@/modules/training/training.constants";
import type { ExerciseCatalogDto, TrainingProgramDto } from "@/modules/training/training.types";
import { ExerciseLoadConfigEditor } from "./exercise-load-config-editor";
import { resolveExerciseImageSrc } from "./exercise-images";
import { ExercisePicker } from "./exercise-picker";
import {
  PROGRAM_DRAG_START_PX,
  PROGRAM_TOUCH_LIFT_MS,
  PROGRAM_TOUCH_SCROLL_CANCEL_PX,
  programAutoScrollStep,
  programDropTargetIndex,
  programExerciseRowDragStyle,
  swapProgramExercises,
  type ProgramExerciseDrag,
  type ProgramRowBox,
} from "./program-exercise-drag";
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

const LARGEST_SET_COUNT = 50;

/** A whole number from 1 to 50, or null for anything else, an empty field included. */
function parseSetCount(text: string): number | null {
  const value = text.trim() === "" ? Number.NaN : Number(text);
  return Number.isInteger(value) && value >= 1 && value <= LARGEST_SET_COUNT ? value : null;
}

function newKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type ExerciseDragSession = {
  index: number;
  pointerId: number;
  pointerType: string;
  row: HTMLElement;
  boxes: ProgramRowBox[];
  startClientY: number;
  lastClientY: number;
  startDocY: number;
  overIndex: number | null;
  active: boolean;
  touchId: number | null;
  liftTimer: number | null;
};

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
  // Dragging a card swaps it with the card under the pointer on release. A mouse press moves the
  // card after a few px. A finger lifts its card after a short hold; then that finger moves the
  // card, other fingers still scroll the page, and near the viewport edge the page scrolls itself.
  const exerciseDragSessionRef = useRef<ExerciseDragSession | null>(null);
  const [exerciseDrag, setExerciseDrag] = useState<ProgramExerciseDrag | null>(null);
  const canDragExercises = exercises.length >= 2;

  useEffect(() => {
    if (!canDragExercises) return;
    let autoScrollFrame: number | null = null;

    function endSession(commit: boolean) {
      const session = exerciseDragSessionRef.current;
      if (!session) return;
      if (session.liftTimer !== null) window.clearTimeout(session.liftTimer);
      if (autoScrollFrame !== null) {
        window.cancelAnimationFrame(autoScrollFrame);
        autoScrollFrame = null;
      }
      exerciseDragSessionRef.current = null;
      setExerciseDrag(null);
      if (commit && session.active && session.overIndex !== null) {
        const from = session.index;
        const over = session.overIndex;
        setExercises((current) => swapProgramExercises(current, from, over));
      }
    }

    function refreshDrag(session: ExerciseDragSession) {
      const documentY = session.lastClientY + window.scrollY;
      session.overIndex = programDropTargetIndex(documentY, session.boxes, session.index);
      window.getSelection()?.removeAllRanges();
      setExerciseDrag({
        fromIndex: session.index,
        dy: documentY - session.startDocY,
        overIndex: session.overIndex,
        boxes: session.boxes,
      });
    }

    function autoScrollTick() {
      autoScrollFrame = null;
      const session = exerciseDragSessionRef.current;
      if (!session?.active) return;
      const step = programAutoScrollStep(session.lastClientY, window.innerHeight);
      if (step !== 0) {
        window.scrollBy(0, step);
        refreshDrag(session);
      }
      autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
    }

    function activate(session: ExerciseDragSession) {
      session.liftTimer = null;
      session.active = true;
      session.startDocY = session.lastClientY + window.scrollY;
      refreshDrag(session);
      autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
    }

    function onPointerDown(event: PointerEvent) {
      if (event.button !== 0 || exerciseDragSessionRef.current) return;
      const target = event.target as HTMLElement | null;
      if (!target || target.closest("button, input, select, textarea, a, label")) return;
      const row = target.closest<HTMLElement>("[data-exercise-row]");
      if (!row) return;
      const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-exercise-row]"));
      const index = Number(row.dataset.exerciseIndex);
      const boxes = rows.map((node) => {
        const rect = node.getBoundingClientRect();
        return { top: rect.top + window.scrollY, height: rect.height };
      });
      const session: ExerciseDragSession = {
        index,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        row,
        boxes,
        startClientY: event.clientY,
        lastClientY: event.clientY,
        startDocY: event.clientY + window.scrollY,
        overIndex: null,
        active: false,
        touchId: null,
        liftTimer: null,
      };
      exerciseDragSessionRef.current = session;
      if (event.pointerType === "touch") {
        session.liftTimer = window.setTimeout(() => {
          if (exerciseDragSessionRef.current === session && !session.active) activate(session);
        }, PROGRAM_TOUCH_LIFT_MS);
      }
    }

    function onPointerMove(event: PointerEvent) {
      const session = exerciseDragSessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      if (session.pointerType === "touch") {
        if (!session.active) {
          session.lastClientY = event.clientY;
          if (Math.abs(event.clientY - session.startClientY) > PROGRAM_TOUCH_SCROLL_CANCEL_PX) endSession(false);
        }
        return; // an active finger drag is driven by touchmove, where the page scroll is held back
      }
      session.lastClientY = event.clientY;
      if (!session.active) {
        if (Math.abs(event.clientY - session.startClientY) < PROGRAM_DRAG_START_PX) return;
        session.active = true;
        autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
      }
      refreshDrag(session);
    }

    function onPointerUp(event: PointerEvent) {
      const session = exerciseDragSessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      endSession(true);
    }

    function onPointerCancel(event: PointerEvent) {
      const session = exerciseDragSessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      // The browser may cancel the pointer once a finger starts scrolling; a lifted card keeps going.
      if (session.pointerType === "touch" && session.active) return;
      endSession(false);
    }

    function onTouchStart(event: TouchEvent) {
      const session = exerciseDragSessionRef.current;
      if (!session || session.pointerType !== "touch" || session.touchId !== null) return;
      session.touchId = event.changedTouches[0]?.identifier ?? null;
    }

    function onTouchMove(event: TouchEvent) {
      const session = exerciseDragSessionRef.current;
      if (!session?.active || session.pointerType !== "touch" || session.touchId === null) return;
      for (const touch of Array.from(event.changedTouches)) {
        if (touch.identifier !== session.touchId) continue;
        event.preventDefault();
        session.lastClientY = touch.clientY;
        refreshDrag(session);
        return;
      }
    }

    function onTouchFinish(event: TouchEvent, cancelled: boolean) {
      const session = exerciseDragSessionRef.current;
      if (!session || session.pointerType !== "touch" || session.touchId === null) return;
      if (Array.from(event.changedTouches).some((touch) => touch.identifier === session.touchId)) {
        endSession(!cancelled);
      }
    }

    function onContextMenu(event: Event) {
      if (exerciseDragSessionRef.current?.active) event.preventDefault();
    }

    const onTouchEnd = (event: TouchEvent) => onTouchFinish(event, false);
    const onTouchCancel = (event: TouchEvent) => onTouchFinish(event, true);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchCancel);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
      window.removeEventListener("contextmenu", onContextMenu);
      endSession(false);
    };
  }, [canDragExercises]);

  const [catalog, setCatalog] = useState<ExerciseCatalogDto[]>([]);
  const [addCatalogId, setAddCatalogId] = useState<string>("");
  const [addPlannedSets, setAddPlannedSets] = useState("3");
  const [addAttempted, setAddAttempted] = useState(false);
  // The version this window shows. The server refuses a save over a newer one.
  const [baseVersionId, setBaseVersionId] = useState<number | null>(null);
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
            setBaseVersionId(programBody.program.currentVersionId ?? null);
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

  const setCountHint = uk
    ? `Кількість підходів має бути цілим числом від 1 до ${LARGEST_SET_COUNT}.`
    : `Planned sets must be a whole number from 1 to ${LARGEST_SET_COUNT}.`;

  function addExercise(): boolean {
    const catalogId = Number(addCatalogId);
    const plannedSets = parseSetCount(addPlannedSets);
    const item = catalog.find((entry) => entry.id === catalogId);
    setAddAttempted(true);
    if (!item || plannedSets === null) return false;
    setAddAttempted(false);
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
    const name = exercises[index]?.catalogName ?? "";
    if (!window.confirm(uk ? `Прибрати вправу «${name}» з програми?` : `Remove “${name}” from the program?`)) return;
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
      const plannedSets = parseSetCount(exercise.plannedSets);
      if (plannedSets === null) {
        setError(setCountHint);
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
    const send = (over: number | null) => fetch(
      isEdit ? `/api/v1/training/programs/${programId}` : "/api/v1/training/programs",
      {
        method: isEdit ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(over === null ? payload : { ...payload, baseVersionId: over }),
      },
    );
    try {
      let response = await send(isEdit ? baseVersionId : null);
      if (isEdit && response.status === 409) {
        const conflict = await response.clone().json().catch(() => null) as { error?: string; currentVersionId?: number } | null;
        if (conflict?.error === "program_changed" && typeof conflict.currentVersionId === "number") {
          if (!window.confirm(uk
            ? "Поки ви редагували, цю програму змінили в іншому вікні. Зберегти ваш варіант замість того?"
            : "This program was changed in another window while you were editing. Save your version instead of that one?")) {
            setError(uk
              ? "Не збережено: програму змінили в іншому вікні. Оновіть сторінку, щоб побачити той варіант."
              : "Not saved: the program was changed in another window. Reload the page to see that version.");
            return;
          }
          response = await send(conflict.currentVersionId);
        }
      }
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

  const addSetsInvalid = parseSetCount(addPlannedSets) === null && (addAttempted || addPlannedSets.trim() !== "");
  const totalPlannedSets = exercises.reduce((sum, exercise) => {
    const parsed = Number.parseInt(exercise.plannedSets.trim(), 10);
    return sum + (Number.isInteger(parsed) && parsed > 0 ? parsed : 0);
  }, 0);

  return (
    <main className={styles.page}>
      <TrainingSubpageNav uk={uk} />

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <ProgramBlueprintIcon title={uk ? "Конструктор силових програм" : "Strength program builder"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Конструктор програм" : "Program builder"}</p>
            <h1>{isEdit ? (uk ? "Редагувати програму" : "Edit program") : (uk ? "Нова програма" : "New program")}</h1>
            <p className={styles.subpageSubtitle}>
              {uk
                ? "Перетягуйте картки вправ на нове місце — решта плавно зсунуться, або користуйтеся стрілками."
                : "Drag an exercise card to its new position — the rest shift smoothly, or use the arrow buttons."}
            </p>
          </div>
        </div>
        <div className={styles.programViewActions}>
          {programId !== undefined && (
            <Link className={styles.headerSubtleLink} href={`/training/programs/${programId}/view?returnTo=${encodeURIComponent(returnHref)}`}>
              {uk ? "Переглянути без редагування" : "View without editing"}
            </Link>
          )}
          <Link className={styles.headerSubtleLink} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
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
            <div className={styles.subpageStatStrip}>
              <span className={styles.subpageStatChip}>
                <b>{exercises.length}</b> {exercisesWord(exercises.length, uk)}
              </span>
              <span className={styles.subpageStatChip}>
                <b>{totalPlannedSets}</b> {uk ? "підходів" : "sets"}
              </span>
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
                <input
                  type="text"
                  inputMode="numeric"
                  value={addPlannedSets}
                  aria-invalid={addSetsInvalid || undefined}
                  aria-describedby={addSetsInvalid ? "add-planned-sets-error" : undefined}
                  onChange={(event) => setAddPlannedSets(event.target.value)}
                />
                {addSetsInvalid && <small id="add-planned-sets-error" className={styles.fieldError} role="alert">{setCountHint}</small>}
              </label>
            </div>
          )}
        />
      )}
    </main>
  );
}
