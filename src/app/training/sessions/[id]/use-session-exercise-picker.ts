"use client";

import { useEffect, useRef, useState } from "react";
import type { ExerciseCatalogDto } from "@/modules/training/training.types";
import {
  EXERCISE_PICKER_URL_PARAMS,
  openExercisePickerUrl,
  resolveExercisePickerMovement,
  updateExercisePickerUrl,
  useExercisePickerOpenFromUrl,
} from "../../exercise-picker-url-state";
import { readApiError } from "../../training-labels";
import { fetchWithTrainingTimeout, isLatestSessionRequest } from "./session-request-lifecycle";

function movementFromUrl(catalog: ExerciseCatalogDto[]): number | null {
  const movement = new URL(window.location.href).searchParams.get(EXERCISE_PICKER_URL_PARAMS.movement);
  return resolveExercisePickerMovement(catalog, movement)?.id ?? null;
}

/** The exercise picker of a running workout: open state in the URL, the catalog, and the chosen exercise. */
export function useSessionExercisePicker(uk: boolean) {
  const open = useExercisePickerOpenFromUrl();
  const [catalog, setCatalog] = useState<ExerciseCatalogDto[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!open || catalog.length > 0 || error) return;
    const requestId = ++requestIdRef.current;
    const latest = () => isLatestSessionRequest(requestId, requestIdRef.current);
    void (async () => {
      try {
        const response = await fetchWithTrainingTimeout("/api/v1/training/exercises", { cache: "no-store" });
        if (!response.ok) {
          const message = await readApiError(response, uk);
          if (latest()) setError(message);
          return;
        }
        const body = await response.json() as { exercises: ExerciseCatalogDto[] };
        if (!latest()) return;
        setCatalog(body.exercises);
        setSelectedId(movementFromUrl(body.exercises));
      } catch {
        if (latest()) setError(uk ? "Не вдалося завантажити каталог вправ." : "Could not load the exercise catalog.");
      }
    })();
  }, [catalog.length, error, open, uk]);

  return {
    open,
    catalog,
    selectedId,
    error,
    select: setSelectedId,
    retry: () => setError(null),
    show: () => {
      setError(null);
      setSelectedId(movementFromUrl(catalog));
      openExercisePickerUrl();
    },
    close: () => {
      requestIdRef.current += 1;
      setError(null);
      updateExercisePickerUrl({ [EXERCISE_PICKER_URL_PARAMS.open]: null });
    },
  };
}
