"use client";

import { fetchCurrentModelRead, ModelRefreshPendingError } from "@/lib/model-refresh-read";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AppNav } from "@/components/app-nav";
import { useI18n } from "@/i18n/i18n-provider";
import {
  ENTRY_MODE,
  MATCH_METHOD,
  MATCH_STATUS,
  RESISTANCE,
  SESSION_STATUS,
  TRAINING_LIMITS,
  bandResistanceMayBeUnspecified,
} from "@/modules/training/training.constants";
import { parseTrainingDecimal } from "@/modules/training/parse-training-decimal";
import { setExecutionOverrideReadSchema, setExecutionOverrideV2Schema, signedAssistanceForUi } from "@/modules/training/load-accounting-v1";
import { setExecutionOverrideWriteSchema } from "@/modules/training/training.schema";
import { sessionPlanCompletion } from "@/modules/training/session-plan-completion";
import { summarizeLiveSessionPace } from "@/modules/training/session-pace";
import { shouldAutoAdvanceAfterSet } from "@/modules/training/auto-advance";
import type {
  ExerciseCatalogDto,
  MatchCandidateDto,
  StrengthSessionDto,
  StrengthSetDto,
} from "@/modules/training/training.types";
import {
  exerciseSearchValue,
  indexOfExerciseId,
  neighborExerciseId,
  parseExerciseSearchParam,
  resolveFocusedExerciseId,
} from "../../exercise-pager";
import {
  formatClock,
  formatDateTime,
  formatDurationMinutes,
  formatLoadKg,
  formatSelectedActiveEnergyText,
  formatTrainingKcal,
  formatSetCompletionClock,
  matchStatusLabel,
  planCompletionPillClass,
  readApiError,
  resistanceLoadValueLabel,
  resistanceLabel,
  resistanceRequiredMessage,
  setCompletionTimestampIso,
  trainingSessionTitle,
} from "../../training-labels";
import {
  emptySetDraft,
  TrainingExerciseWorkspace,
} from "../../training-exercise-workspace";
import { SessionAccountingPanel } from "../../session-accounting-panel";
import { ExercisePicker } from "../../exercise-picker";
import { EXERCISE_PICKER_URL_PARAMS, openExercisePickerUrl, resolveExercisePickerMovement, updateExercisePickerUrl, useExercisePickerOpenFromUrl } from "../../exercise-picker-url-state";
import { safeTrainingReturnHref } from "../../training-url-state";
import styles from "../../training.module.css";
import {
  listSetCreateOperations,
  removeSetCreateOperation,
  storeSetCreateOperation,
  replaceSetCreateOperation,
  markSetCreateOperationTerminal,
  type StoredSetCreateOperation,
} from "../../set-create-operation-store";

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return "{" + entries.map(([key, item]) => JSON.stringify(key) + ":" + stableJson(item)).join(",") + "}";
  }
  return JSON.stringify(value) ?? "undefined";
}

function setMatchesSavePayload(set: StrengthSetDto, payload: Record<string, unknown>): boolean {
  const persisted = set as unknown as Record<string, unknown>;
  return Object.entries(payload).every(([key, value]) => {
    const actual = key === "loadAccountingOverride" ? persisted[key] ?? null : persisted[key];
    return stableJson(actual) === stableJson(value);
  });
}

function formatPaceMean(seconds: number, uk: boolean): string {
  const roundedSeconds = Math.round(seconds);
  const minutes = Math.floor(roundedSeconds / 60);
  const remainingSeconds = roundedSeconds % 60;
  if (minutes === 0) return `${remainingSeconds} ${uk ? "с" : "sec"}`;
  return uk
    ? `${minutes} хв ${remainingSeconds} с`
    : `${minutes} min ${remainingSeconds} sec`;
}

function formatPaceIntervalCount(count: number, uk: boolean): string {
  if (!uk) return `${count} ${count === 1 ? "interval" : "intervals"}`;
  const lastTwoDigits = count % 100;
  const lastDigit = count % 10;
  const noun = lastTwoDigits >= 11 && lastTwoDigits <= 14
    ? "інтервалів"
    : lastDigit === 1
      ? "інтервал"
      : lastDigit >= 2 && lastDigit <= 4
        ? "інтервали"
        : "інтервалів";
  return `${count} ${noun}`;
}

export async function setCreatePayloadDigest(
  operation: Pick<StoredSetCreateOperation, "sessionId" | "exerciseId" | "payload">,
): Promise<string> {
  const payload = operation.payload;
  const canonical = {
    version: payload.restBeforeSeconds === undefined ? 1 : 2,
    sessionId: operation.sessionId,
    exerciseId: operation.exerciseId,
    requestedSetNumber: payload.setNumber ?? null,
    reps: payload.reps,
    weightKg: payload.weightKg ?? null,
    bandNominalResistanceKg: payload.bandNominalResistanceKg ?? null,
    rir: payload.rir ?? null,
    ...(payload.restBeforeSeconds === undefined ? {} : { restBeforeSeconds: payload.restBeforeSeconds ?? null }),
    comment: typeof payload.comment === "string" ? payload.comment.trim() || null : null,
    completedAt: payload.completedAt ?? null,
    loadAccountingOverride: payload.loadAccountingOverride ?? null,
  };
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stableJson(canonical)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readTrainingErrorCode(response: Response): Promise<string | null> {
  try {
    const body = await response.clone().json() as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

async function fetchWithTrainingTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs = 8_000,
): Promise<Response> {
  const controller = new AbortController();
  let rejectDeadline!: (reason: Error) => void;
  const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
  const timeout = window.setTimeout(() => {
    controller.abort();
    rejectDeadline(new Error("Training request timed out"));
  }, timeoutMs);
  try {
    const response = await Promise.race([
      fetch(input, { ...init, signal: controller.signal }),
      deadline,
    ]);
    const readJson = response.json.bind(response);
    Object.defineProperty(response, "json", {
      configurable: true,
      value: () => Promise.race([readJson(), deadline]).finally(() => window.clearTimeout(timeout)),
    });
    return response;
  } catch (error) {
    window.clearTimeout(timeout);
    throw error;
  }
}

export function SessionClient({ sessionId }: { sessionId: number }) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const returnHref = safeTrainingReturnHref(searchParams.get("returnTo"), "/training");
  const sessionContextHref = `${pathname}${searchParams.size > 0 ? `?${searchParams.toString()}` : ""}`;
  const [session, setSession] = useState<StrengthSessionDto | null>(null);
  const [focusedExerciseId, setFocusedExerciseId] = useState<number | null>(null);
  const [draft, setDraft] = useState(emptySetDraft());
  const [editingSetId, setEditingSetId] = useState<number | null>(null);
  const [additionalLoadDirtySetId, setAdditionalLoadDirtySetId] = useState<number | null>(null);
  const [candidates, setCandidates] = useState<MatchCandidateDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingCreateOperation, setPendingCreateOperation] = useState<StoredSetCreateOperation | null>(null);
  const [createRecoveryReady, setCreateRecoveryReady] = useState(false);
  const [refreshingAccounting, setRefreshingAccounting] = useState(false);
  const [accountingError, setAccountingError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [energyReadAttempt, setEnergyReadAttempt] = useState(0);
  const [energyReadError, setEnergyReadError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const exercisePickerOpen = useExercisePickerOpenFromUrl();
  const [exercisePickerError, setExercisePickerError] = useState<string | null>(null);
  const [exerciseCatalog, setExerciseCatalog] = useState<ExerciseCatalogDto[]>([]);
  const [catalogExerciseId, setCatalogExerciseId] = useState<number | "">("");
  const [loadingExerciseCatalog, setLoadingExerciseCatalog] = useState(false);
  const [finishOffer, setFinishOffer] = useState(false);
  const [exerciseDialog, setExerciseDialog] = useState<"plannedSets" | "order" | null>(null);
  const [plannedSetsDraft, setPlannedSetsDraft] = useState("");
  const [autoAdvanceNonce, setAutoAdvanceNonce] = useState(0);
  const saveInFlightRef = useRef(false);
  const detailRequestIdRef = useRef(0);
  const finishInFlightRef = useRef(false);
  const finishOfferedRef = useRef(false);
  const exercisePickerRequestIdRef = useRef(0);
  const finishOfferKeepTrainingRef = useRef<HTMLButtonElement | null>(null);
  const finishOfferOpenerRef = useRef<HTMLElement | null>(null);
  const restoreFinishOfferFocusRef = useRef(false);

  const load = useCallback(async (readOnly = false) => {
    if (saveInFlightRef.current) return;
    const requestId = ++detailRequestIdRef.current;
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}${readOnly ? "?readOnly=true" : ""}`, { cache: "no-store" });
      if (!response.ok) {
        if (requestId !== detailRequestIdRef.current || saveInFlightRef.current) return;
        const apiError = await readApiError(response, uk);
        if (requestId !== detailRequestIdRef.current || saveInFlightRef.current) return;
        setError(apiError);
        setSession(null);
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      if (requestId !== detailRequestIdRef.current || saveInFlightRef.current) return;
      const ordered = body.session.exercises.slice().sort((a, b) => a.order - b.order);
      const urlIndex = parseExerciseSearchParam(searchParams.get("exercise"), ordered.length);
      setSession(body.session);
      setFocusedExerciseId((current) => resolveFocusedExerciseId(
        ordered,
        current ?? ordered[urlIndex]?.id ?? null,
      ));
    } catch {
      if (requestId === detailRequestIdRef.current && !saveInFlightRef.current) {
        setError(uk ? "Не вдалося завантажити сесію." : "Could not load the session.");
      }
    } finally {
      if (requestId === detailRequestIdRef.current && !saveInFlightRef.current) setLoading(false);
    }
  }, [searchParams, sessionId, uk]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      await load();
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  const energyPending = session?.selectedActiveEnergy?.status === "pending";
  const sessionRevision = session?.revision;
  const matchedWorkoutId = session?.matchedWorkoutId;
  useEffect(() => {
    if (!energyPending || busy) return;
    const controller = new AbortController();
    void fetchCurrentModelRead(`/api/v1/training/sessions/${sessionId}?readOnly=true`, {
      signal: controller.signal,
      onPending: () => setEnergyReadError(null),
      isPending: (body) => (body as { session?: StrengthSessionDto } | null)?.session?.selectedActiveEnergy?.status === "pending",
    }).then(async (response) => {
      if (!response.ok) throw new Error("energy_read_failed");
      const body = await response.json() as { session: StrengthSessionDto };
      if (controller.signal.aborted || saveInFlightRef.current) return;
      setEnergyReadError(null);
      if (body.session.revision !== sessionRevision || body.session.matchedWorkoutId !== matchedWorkoutId) {
        setEnergyReadError(uk ? "Дані сесії змінилися. Оновіть її читання." : "Session data changed. Refresh the session.");
        return;
      }
      setSession((current) => {
        if (!current || current.revision !== body.session.revision
            || current.matchedWorkoutId !== body.session.matchedWorkoutId) return current;
        // Only merge derived energy and accounting. Drafts, exercises and selection
        // are not overwritten by this background read.
        return { ...current, selectedActiveEnergy: body.session.selectedActiveEnergy,
          activeEnergyMassReference: body.session.activeEnergyMassReference,
          materializationState: body.session.materializationState,
          loadAccountingV1: body.session.loadAccountingV1,
          loadAccountingBreakdown: body.session.loadAccountingBreakdown,
          ordinaryTonnageKg: body.session.ordinaryTonnageKg };
      });
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return;
      setEnergyReadError(reason instanceof ModelRefreshPendingError
        ? (uk ? "Розрахунок ще триває." : "The calculation is still updating.")
        : (uk ? "Не вдалося оновити енергію." : "Could not refresh energy."));
    });
    return () => controller.abort();
  }, [sessionId, energyPending, energyReadAttempt, sessionRevision, matchedWorkoutId, busy, uk]);

  useEffect(() => {
    let cancelled = false;
    void listSetCreateOperations(sessionId).then((operations) => {
      if (cancelled) return;
      setCreateRecoveryReady(true);
      const pending = operations.sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!pending) return;
      setPendingCreateOperation(pending);
      setDraft(pending.draft as ReturnType<typeof emptySetDraft>);
      setError(uk
        ? "Попереднє додавання підходу ще не підтверджене. Перевірте його стан."
        : "A previous set create is not confirmed yet. Check its status.");
    }).catch(() => {
      if (!cancelled) {
        setCreateRecoveryReady(false);
        setError(uk
          ? "Не вдалося відкрити локальне сховище чернеток. Створення підходу заблоковано."
          : "Could not open local draft storage. Set creation is disabled.");
      }
    });
    return () => { cancelled = true; };
  }, [sessionId, uk]);

  async function readAuthoritativeSessionAfterUnknownWrite(): Promise<StrengthSessionDto | null | undefined> {
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" }, 2_000);
      if (response.status === 404) return null;
      if (!response.ok) return undefined;
      const body = await response.json() as { session: StrengthSessionDto };
      setSession(body.session);
      return body.session;
    } catch {
      return undefined;
    }
  }

  const exercises = useMemo(
    () => (session?.exercises ?? []).slice().sort((a, b) => a.order - b.order),
    [session],
  );
  const hasLoggedSet = exercises.some((exercise) => exercise.sets.length > 0);
  const exerciseIndex = indexOfExerciseId(exercises, focusedExerciseId);
  const current = exercises.find((exercise) => exercise.id === focusedExerciseId) ?? exercises[0] ?? null;
  const previousExercise = exerciseIndex > 0 ? exercises[exerciseIndex - 1] ?? null : null;
  const nextExercise = exerciseIndex < exercises.length - 1 ? exercises[exerciseIndex + 1] ?? null : null;
  const completion = sessionPlanCompletion(exercises);
  const sessionPace = useMemo(
    () => session?.entryMode === "LIVE" && session.status === SESSION_STATUS.COMPLETED
      ? summarizeLiveSessionPace(session.exercises.flatMap((exercise) => exercise.sets))
      : null,
    [session],
  );

  async function persistTerminalCreateOperation(
    operation: StoredSetCreateOperation,
  ): Promise<StoredSetCreateOperation | null> {
    if (operation.terminalState !== "new-intent-required") return null;
    try {
      const canonical = await markSetCreateOperationTerminal(operation);
      if (!canonical) throw new Error("The saved set operation is missing.");
      setPendingCreateOperation(canonical);
      setCreateRecoveryReady(true);
      setDraft(canonical.draft as ReturnType<typeof emptySetDraft>);
      return canonical;
    } catch {
      setPendingCreateOperation(operation);
      setCreateRecoveryReady(false);
      setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
      return null;
    }
  }

  async function readSetCreateResult(operation: StoredSetCreateOperation): Promise<StrengthSetDto | "TOMBSTONED" | "REJECTED" | null> {
    let digest: string;
    try {
      digest = await setCreatePayloadDigest(operation);
    } catch {
      return null;
    }
    for (const delayMs of [0, 100, 250]) {
      if (delayMs > 0) await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      try {
        const response = await fetchWithTrainingTimeout(
          `/api/v1/training/set-create-operations/${operation.operationId}?digest=${digest}`,
          { cache: "no-store" },
          2_000,
        );
        if (response.status === 404 || response.status === 202) continue;
        if (response.status === 410) {
          const terminalOperation: StoredSetCreateOperation = {
            ...operation,
            terminalState: "new-intent-required",
            terminalReason: "tombstoned",
          };
          const canonical = await persistTerminalCreateOperation(terminalOperation);
          if (canonical && canonical.operationId !== operation.operationId) {
            setError(uk
              ? "Інша вкладка вже замінила цю чернетку. Перевірте поточну операцію перед продовженням."
              : "Another tab already replaced this draft. Check the current operation before continuing.");
            return "TOMBSTONED";
          }
          setError(uk
            ? "Цей підхід був збережений і потім видалений. Чернетку залишено; натисніть «Створити знову», якщо хочете новий запис."
            : "This set was saved and later deleted. Your draft is kept; choose “Create again” to make a new record.");
          return "TOMBSTONED";
        }
        if (response.status === 409) {
          const body = await response.json().catch(() => null) as { state?: string; error?: string } | null;
          if (body?.state === "REJECTED") {
            const terminalOperation: StoredSetCreateOperation = {
              ...operation,
              terminalState: "new-intent-required",
              terminalReason: "not-committed",
            };
            const canonical = await persistTerminalCreateOperation(terminalOperation);
            setError(canonical && canonical.operationId !== operation.operationId
              ? (uk
                ? "Інша вкладка вже замінила цю чернетку. Перевірте поточну операцію перед продовженням."
                : "Another tab already replaced this draft. Check the current operation before continuing.")
              : (uk
                ? "Запит не було збережено. Чернетку залишено; натисніть «Створити знову», якщо хочете новий запит."
                : "The request was not saved. Your draft is kept; choose “Create again” if you want a new request."));
            return "REJECTED";
          }
          continue;
        }
        if (!response.ok) continue;
        const body = await response.json() as { state?: string; set?: StrengthSetDto };
        if (body.state === "COMMITTED" && body.set) {
          // The status endpoint is keyed by operation ID only. Never accept a
          // canonical row for a different exercise or payload as this draft's
          // successful create.
          if (body.set.sessionExerciseId !== operation.exerciseId
              || !setMatchesSavePayload(body.set, operation.payload)) return null;
          return body.set;
        }
      } catch {
        // The stored operation remains unresolved and can be retried with the same key.
      }
    }
    return null;
  }

  async function refreshPendingCreateOperations(): Promise<StoredSetCreateOperation | null> {
    try {
      const remaining = await listSetCreateOperations(sessionId);
      const nextPending = remaining.sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
      setPendingCreateOperation(nextPending);
      setCreateRecoveryReady(true);
      if (nextPending) setDraft(nextPending.draft as ReturnType<typeof emptySetDraft>);
      return nextPending;
    } catch {
      setCreateRecoveryReady(false);
      setError(uk
        ? "Не вдалося оновити локальне сховище. Створення підходів заблоковано."
        : "Could not update local recovery storage. Set creation is disabled.");
      return null;
    }
  }

  async function applyCreatedSet(operation: StoredSetCreateOperation, saved: StrengthSetDto) {
    const currentSession = session;
    setSession((previous) => previous ? {
      ...previous,
      exercises: previous.exercises.map((exercise) => exercise.id !== operation.exerciseId ? exercise : {
        ...exercise,
        sets: [...exercise.sets.filter((set) => set.id !== saved.id), saved],
      }),
    } : previous);
    setDraft(emptySetDraft());
    setEditingSetId(null);
    setAdditionalLoadDirtySetId(null);
    let nextPending: StoredSetCreateOperation | null = null;
    let recoveryStored = true;
    try {
      await removeSetCreateOperation(operation.operationId);
      const remaining = await listSetCreateOperations(operation.sessionId);
      nextPending = remaining.sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
      setPendingCreateOperation(nextPending);
      setCreateRecoveryReady(true);
      if (nextPending) setDraft(nextPending.draft as ReturnType<typeof emptySetDraft>);
    } catch {
      recoveryStored = false;
      setPendingCreateOperation(operation);
      setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
      setCreateRecoveryReady(false);
      setError(uk
        ? "Підхід збережено, але локальну чернетку не вдалося оновити. Створення заблоковано до перевірки."
        : "The set was saved, but local recovery storage could not be updated. Further creates are blocked until checked.");
    }
    if (!recoveryStored) return;
    if (nextPending) {
      setDraft(nextPending.draft as ReturnType<typeof emptySetDraft>);
      setError(uk
        ? "Є ще одне непідтверджене додавання. Перевірте його стан."
        : "Another set create is unresolved. Check its status.");
    } else {
      setError(null);
      setCreateRecoveryReady(true);
    }
    if (!currentSession) return;
    const exercise = currentSession.exercises.find((item) => item.id === operation.exerciseId);
    const lastExercise = indexOfExerciseId(exercises, operation.exerciseId) >= exercises.length - 1;
    const completedPlannedExercise = exercise !== undefined
      && exercise.origin === "PLANNED"
      && exercise.plannedSets > 0
      && exercise.sets.length + 1 >= exercise.plannedSets
      && exercise.sets.length < exercise.plannedSets;
    if (shouldAutoAdvanceAfterSet({
      enabled: currentSession.autoAdvanceExercises === true,
      adding: true,
      exerciseOrigin: exercise?.origin ?? "EXTRA",
      plannedSets: exercise?.plannedSets ?? 0,
      previousSetCount: exercise?.sets.length ?? 0,
      isLastExercise: lastExercise,
    })) {
      setAutoAdvanceNonce((value) => value + 1);
    } else if (completedPlannedExercise && lastExercise && !finishOfferedRef.current) {
      finishOfferedRef.current = true;
      setFinishOffer(true);
    }
  }

  async function retryPendingSetCreate() {
    if (!pendingCreateOperation || busy || saveInFlightRef.current) return;
    if (pendingCreateOperation.replacementOperationId || pendingCreateOperation.terminalState === "replaced") {
      await refreshPendingCreateOperations();
      setError(uk
        ? "Інша вкладка вже змінила чернетку. Перевірте поточну операцію перед продовженням."
        : "Another tab already changed this draft. Check the current operation before continuing.");
      return;
    }
    saveInFlightRef.current = true;
    setBusy(true);
    try {
      let operation = pendingCreateOperation;
      if (operation.terminalState === "new-intent-required") {
        const replacement: StoredSetCreateOperation = {
          ...operation,
          operationId: crypto.randomUUID(),
          createdAt: Date.now(),
          terminalState: undefined,
          terminalReason: undefined,
        };
        try {
          const selected = await replaceSetCreateOperation(operation.operationId, replacement);
          if (!selected) throw new Error("The terminal intent changed before replacement.");
          if (selected.operationId !== replacement.operationId
              || selected.replacementOperationId
              || selected.terminalState === "replaced") {
            setPendingCreateOperation(selected);
            setCreateRecoveryReady(true);
            setDraft(selected.draft as ReturnType<typeof emptySetDraft>);
            setError(uk
              ? "Інша вкладка вже змінила чернетку. Перевірте поточну операцію перед продовженням."
              : "Another tab already changed this draft. Check the current operation before continuing.");
            return;
          }
          operation = selected;
        } catch {
          setCreateRecoveryReady(false);
          setError(uk
            ? "Не вдалося надійно оновити чернетку. Вона залишилася збереженою; новий запит не надіслано."
            : "Could not safely update the saved draft. It remains stored; no new request was sent.");
          return;
        }
        if (operation.terminalState === "new-intent-required") {
          setPendingCreateOperation(operation);
          setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
          setError(uk
            ? "Інша вкладка вже змінила чернетку. Перевірте її стан перед повторенням."
            : "Another tab already replaced this draft. Review its state before trying again.");
          return;
        }
        setPendingCreateOperation(operation);
        setCreateRecoveryReady(true);
        setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
      }
      let postResponse: Response | null = null;
      if (operation.replacementOperationId || operation.terminalState === "replaced") {
        await refreshPendingCreateOperations();
        setError(uk
          ? "Ця чернетка вже замінена. Перевірте поточну операцію перед продовженням."
          : "This draft has already been replaced. Check the current operation before continuing.");
        return;
      }
      try {
        postResponse = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${operation.sessionId}/exercises/${operation.exerciseId}/sets`, {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": operation.operationId },
          body: JSON.stringify(operation.payload),
        });
      } catch {
        // The same key serializes with the original request; resolve by operation ID below.
      }
      if (postResponse?.status === 409) {
        const code = await readTrainingErrorCode(postResponse);
        if (code === "training_concurrent_mutation") {
          const authoritative = await readAuthoritativeSessionAfterUnknownWrite();
          if (authoritative) setSession(authoritative);
          const terminalOperation: StoredSetCreateOperation = {
            ...operation,
            terminalState: "new-intent-required",
            terminalReason: "not-committed",
          };
          const canonical = await persistTerminalCreateOperation(terminalOperation);
          if (canonical && canonical.operationId !== operation.operationId) {
            setError(uk
              ? "Інша вкладка вже замінила цю чернетку. Перевірте поточну операцію перед продовженням."
              : "Another tab already replaced this draft. Check the current operation before continuing.");
            return;
          }
          setError(uk
            ? "Опір вправи змінився до збереження. Сесію оновлено; чернетку збережено. Натисніть «Створити знову», щоб повторити як новий запит."
            : "The exercise resistance changed before the set was saved. The session was refreshed and the draft kept. Choose “Create again” to submit a new intent.");
          return;
        }
        setPendingCreateOperation(operation);
        setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
        setError(uk
          ? "Операція конфліктує з поточним станом підходу. Чернетку збережено; результат не позначено як успішний."
          : "The operation conflicts with the current set state. Your draft is saved and was not marked successful.");
        return;
      }
      const saved = await readSetCreateResult(operation);
      if (saved === "TOMBSTONED" || saved === "REJECTED") return;
      if (saved) await applyCreatedSet(operation, saved);
      else if (postResponse?.status === 400) {
        await removeSetCreateOperation(operation.operationId).catch(() => undefined);
        await refreshPendingCreateOperations();
        setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
            setError(await readApiError(postResponse, uk));
      } else {
        setPendingCreateOperation(operation);
        setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
        setError(uk
          ? "Результат залишається невідомим. Чернетку збережено."
          : "The operation is still unresolved. Your draft is saved.");
      }
    } finally {
      setBusy(false);
      saveInFlightRef.current = false;
    }
  }

  useEffect(() => {
    if (finishOffer) {
      restoreFinishOfferFocusRef.current = false;
      const activeElement = document.activeElement;
      finishOfferOpenerRef.current = activeElement instanceof HTMLElement
        && activeElement !== document.body
        && activeElement !== document.documentElement
        && !activeElement.matches(":disabled")
        ? activeElement
        : null;
      finishOfferKeepTrainingRef.current?.focus();
      return;
    }
    if (restoreFinishOfferFocusRef.current) {
      restoreFinishOfferFocusRef.current = false;
      if (finishOfferOpenerRef.current?.isConnected) finishOfferOpenerRef.current.focus();
      else document.querySelector<HTMLElement>("[data-finish-focus-target]")?.focus();
      finishOfferOpenerRef.current = null;
    }
  }, [finishOffer]);

  function goToNeighbor(delta: -1 | 1) {
    const nextId = neighborExerciseId(exercises, focusedExerciseId, delta);
    if (nextId == null) return;
    setFocusedExerciseId(nextId);
    setEditingSetId(null);
    setAdditionalLoadDirtySetId(null);
    setDraft(emptySetDraft());
    setMenuOpen(false);
    setError(null);
  }

  useEffect(() => {
    if (!session || session.status !== SESSION_STATUS.ACTIVE || exercises.length === 0) return;
    const next = exerciseSearchValue(exerciseIndex);
    if (searchParams.get("exercise") === next) return;
    const query = new URLSearchParams(searchParams.toString());
    query.set("exercise", next);
    router.replace(`${pathname}?${query.toString()}`, { scroll: false });
  }, [exerciseIndex, exercises.length, pathname, router, searchParams, session]);

  useEffect(() => {
    if (!session || session.status === SESSION_STATUS.ACTIVE) return;
    let cancelled = false;
    async function loadCandidates() {
      try {
        const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}/match-candidates`, { cache: "no-store" });
        if (!response.ok || cancelled) return;
        const body = await response.json() as { candidates: MatchCandidateDto[] };
        if (!cancelled) setCandidates(body.candidates);
      } catch {
        // detail page can still render without candidates
      }
    }
    void loadCandidates();
    return () => {
      cancelled = true;
    };
  }, [session, sessionId]);

  async function saveSet() {
    if (!session || !current || saveInFlightRef.current) return;
    if (!createRecoveryReady || pendingCreateOperation) {
      setError(uk
        ? "Спочатку перевірте попереднє додавання підходу."
        : "Check the previous set create before starting another one.");
      return;
    }
    const reps = Number(draft.reps);
    if (!Number.isFinite(reps) || reps < 1) {
      setError(uk ? "Вкажіть кількість повторень." : "Enter reps.");
      return;
    }
    const payload: Record<string, unknown> = {
      reps,
      comment: draft.comment.trim() ? draft.comment.trim() : null,
      rir: draft.rir.trim() === "" ? null : Number(draft.rir),
    };
    if (draft.asymmetricRepsEnabled) {
      const left = Number(draft.leftReps);
      const right = Number(draft.rightReps);
      if (!Number.isInteger(left) || left < 0 || !Number.isInteger(right) || right < 0 || left + right === 0) {
        setError(uk ? "Вкажіть цілі повтори для обох сторін." : "Enter whole-number reps for each side.");
        return;
      }
    }
    const editingSet = current.sets.find((set) => set.id === editingSetId);
    const parsedExistingOverride = setExecutionOverrideReadSchema.safeParse(editingSet?.loadAccountingOverride);
    const originalOverride = parsedExistingOverride.success ? parsedExistingOverride.data : null;
    const originalAdditionalLoadKg = originalOverride?.additionalLoadKg;
    let additionalLoadKg: number | undefined;
    let additionalLoadChanged = false;
    if (current.resistanceType === RESISTANCE.BODYWEIGHT) {
      let requestedAdditionalLoadKg: number | undefined;
      if (draft.additionalLoadKg.trim() !== "") {
        const parsedAdditionalLoadKg = parseTrainingDecimal(draft.additionalLoadKg);
        if (!Number.isFinite(parsedAdditionalLoadKg) || parsedAdditionalLoadKg < 0) {
          setError(uk
            ? "Додаткове обтяження має бути скінченним невід’ємним числом."
            : "Additional load must be a finite non-negative number.");
          return;
        }
        requestedAdditionalLoadKg = parsedAdditionalLoadKg;
      }
      additionalLoadChanged = (editingSetId === null || additionalLoadDirtySetId === editingSetId)
        && requestedAdditionalLoadKg !== originalAdditionalLoadKg;
      if (additionalLoadChanged && requestedAdditionalLoadKg !== undefined
          && requestedAdditionalLoadKg > TRAINING_LIMITS.maxLoadKg) {
        setError(uk
          ? `Максимальне додаткове обтяження — ${TRAINING_LIMITS.maxLoadKg} кг.`
          : `Maximum additional load is ${TRAINING_LIMITS.maxLoadKg} kg.`);
        return;
      }
      if (additionalLoadChanged) additionalLoadKg = requestedAdditionalLoadKg;
    }
    if (current.resistanceType === RESISTANCE.ASSISTANCE) {
      const assistanceText = draft.assistanceLoadKgSigned.trim();
      const requestedAssistance = assistanceText === "" ? undefined : parseTrainingDecimal(assistanceText);
      if (requestedAssistance !== undefined
          && (!Number.isFinite(requestedAssistance) || requestedAssistance > 0
            || Math.abs(requestedAssistance) > TRAINING_LIMITS.maxLoadKg)) {
        setError(uk
          ? `Допомога має бути числом від −${TRAINING_LIMITS.maxLoadKg} до 0 кг.`
          : `Assistance must be a value from −${TRAINING_LIMITS.maxLoadKg} to 0 kg.`);
        return;
      }
      const rawOverride = editingSet?.loadAccountingOverride;
      const existingV2 = rawOverride == null ? null : setExecutionOverrideV2Schema.safeParse(rawOverride);
      if (rawOverride != null && !existingV2?.success) {
        setError(uk
          ? "Неможливо безпечно змінити старий запис допомоги. Збережені значення залишено без змін."
          : "This legacy assistance entry cannot be safely changed. Its saved value was left unchanged.");
        return;
      }
      const nextOverride: Record<string, unknown> = existingV2?.success ? { ...existingV2.data } : { schemaVersion: 2 };
      if (draft.asymmetricRepsEnabled) nextOverride.reps = {
        kind: "asymmetric-per-side", left: Number(draft.leftReps), right: Number(draft.rightReps),
      };
      else delete nextOverride.reps;
      if (requestedAssistance === undefined) delete nextOverride.assistanceLoadKgSigned;
      else nextOverride.assistanceLoadKgSigned = requestedAssistance;
      const validated = setExecutionOverrideV2Schema.safeParse(nextOverride);
      if (!validated.success) {
        setError(uk ? "Не вдалося перевірити допомогу для цього підходу." : "Could not validate assistance for this set.");
        return;
      }
      const hasData = validated.data.assistanceLoadKgSigned !== undefined || validated.data.reps !== undefined;
      const nextRaw = hasData ? validated.data : null;
      if (JSON.stringify(nextRaw) !== JSON.stringify(rawOverride ?? null)) payload.loadAccountingOverride = nextRaw;
    }
    if (current.resistanceType !== RESISTANCE.ASSISTANCE && additionalLoadChanged && editingSet?.loadAccountingOverride != null && !parsedExistingOverride.success) {
      setError(uk
        ? "Не вдалося безпечно зберегти попередні налаштування цього підходу."
        : "Could not safely preserve this set's existing accounting settings.");
      return;
    }
    if (current.resistanceType !== RESISTANCE.ASSISTANCE && draft.asymmetricRepsEnabled && editingSet && editingSet.loadAccountingOverride != null && !parsedExistingOverride.success) {
      setError(uk ? "Не вдалося безпечно зберегти попередні налаштування цього підходу." : "Could not safely preserve this set's existing accounting settings.");
      return;
    }
    const originalAsymmetricReps = originalOverride?.reps;
    const asymmetricChanged = draft.asymmetricRepsEnabled
      ? !originalAsymmetricReps
        || originalAsymmetricReps.left !== Number(draft.leftReps)
        || originalAsymmetricReps.right !== Number(draft.rightReps)
      : originalAsymmetricReps !== undefined;
    if (current.resistanceType !== RESISTANCE.ASSISTANCE && (asymmetricChanged || additionalLoadChanged)) {
      const override = originalOverride ? { ...originalOverride } : {};
      if (draft.asymmetricRepsEnabled) {
        override.reps = {
          kind: "asymmetric-per-side",
          left: Number(draft.leftReps),
          right: Number(draft.rightReps),
        };
      } else {
        delete override.reps;
      }
      if (current.resistanceType === RESISTANCE.BODYWEIGHT) {
        if (additionalLoadChanged) {
          if (additionalLoadKg !== undefined) override.additionalLoadKg = additionalLoadKg;
          else delete override.additionalLoadKg;
        }
      }
      const validatedOverride = setExecutionOverrideWriteSchema.safeParse(override);
      if (!validatedOverride.success) {
        const assistanceConflict = validatedOverride.error.issues.some((issue) => issue.path.includes("assistanceLoadKg"));
        setError(assistanceConflict
          ? (uk
            ? "Підхід не може одночасно мати додаткове обтяження та допомогу."
            : "A set cannot have both additional load and assistance.")
          : (uk
            ? "Не вдалося перевірити налаштування обліку цього підходу."
            : "Could not validate this set's accounting settings."));
        return;
      }
      const nextOverrideValue = Object.keys(validatedOverride.data).length > 0 ? validatedOverride.data : null;
      const originalOverrideValue = originalOverride && Object.keys(originalOverride).length > 0 ? originalOverride : null;
      if (JSON.stringify(nextOverrideValue) !== JSON.stringify(originalOverrideValue)) {
        payload.loadAccountingOverride = nextOverrideValue;
      }
    }
    if (payload.rir !== null) {
      if (!Number.isInteger(payload.rir) || (payload.rir as number) < 0 || (payload.rir as number) > 10) {
        setError(uk ? "RIR має бути цілим числом від 0 до 10." : "RIR must be an integer from 0 to 10.");
        return;
      }
    }
    if (current.resistanceType === RESISTANCE.EXTERNAL_WEIGHT) {
      const weightKg = parseTrainingDecimal(draft.weightKg);
      if (!Number.isFinite(weightKg) || weightKg < 0) {
        setError(uk ? "Вкажіть вагу (кг)." : "Enter weight (kg).");
        return;
      }
      payload.weightKg = weightKg;
      payload.bandNominalResistanceKg = null;
    } else if (current.resistanceType === RESISTANCE.RESISTANCE_BAND) {
      const isUnspecified = draft.bandNominalResistanceKg.trim() === ""
        && bandResistanceMayBeUnspecified(current.stableKey);
      const band = isUnspecified ? null : parseTrainingDecimal(draft.bandNominalResistanceKg);
      if (!isUnspecified && (!Number.isFinite(band) || band! <= 0)) {
        setError(resistanceRequiredMessage(uk, current.stableKey, current.snapshotExerciseName));
        return;
      }
      payload.bandNominalResistanceKg = band;
      payload.weightKg = null;
    } else {
      payload.weightKg = null;
      payload.bandNominalResistanceKg = null;
    }
    const adding = editingSetId === null;
    const lastExercise = exerciseIndex >= exercises.length - 1;
    const completedPlannedExercise = adding
      && current.origin === "PLANNED"
      && current.plannedSets > 0
      && current.sets.length + 1 >= current.plannedSets
      && current.sets.length < current.plannedSets;

    saveInFlightRef.current = true;
    detailRequestIdRef.current += 1;
    setBusy(true);
    setError(null);
    let createOperation: StoredSetCreateOperation | null = null;
    try {
      if (adding) {
        createOperation = {
          operationId: crypto.randomUUID(),
          sessionId: session.id,
          exerciseId: current.id,
          payload,
          draft: { ...draft },
          createdAt: Date.now(),
        };
        try {
          await storeSetCreateOperation(createOperation);
        } catch {
          setError(uk
            ? "Не вдалося надійно зберегти чернетку. Підхід не надіслано."
            : "Could not safely save the draft. The set was not sent.");
          return;
        }
        setPendingCreateOperation(createOperation);
      }
      const response = adding
        ? await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/exercises/${current.id}/sets`, {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": createOperation!.operationId },
          body: JSON.stringify(payload),
        })
        : await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/sets/${editingSetId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      if (!response.ok) {
        const createConflictCode = adding && createOperation && response.status === 409
          ? await readTrainingErrorCode(response)
          : null;
        const apiError = await readApiError(response, uk);
        if (adding && createOperation) {
          if (response.status === 409) {
            const code = createConflictCode;
            if (code === "training_concurrent_mutation") {
              const authoritative = await readAuthoritativeSessionAfterUnknownWrite();
              if (authoritative) setSession(authoritative);
              const terminalOperation: StoredSetCreateOperation = {
                ...createOperation,
                terminalState: "new-intent-required",
                terminalReason: "not-committed",
              };
              const canonical = await persistTerminalCreateOperation(terminalOperation);
              if (canonical && canonical.operationId !== createOperation.operationId) {
                setError(uk
                  ? "Інша вкладка вже замінила цю чернетку. Перевірте поточну операцію перед продовженням."
                  : "Another tab already replaced this draft. Check the current operation before continuing.");
                return;
              }
              setError(uk
                ? "Опір вправи змінився до збереження. Сесію оновлено; чернетку збережено. Натисніть «Створити знову», щоб повторити як новий запит."
                : "The exercise resistance changed before the set was saved. The session was refreshed and the draft kept. Choose “Create again” to submit a new intent.");
              return;
            }
            setPendingCreateOperation(createOperation);
            setDraft(createOperation.draft as ReturnType<typeof emptySetDraft>);
            setError(uk
              ? "Операція конфліктує з поточним станом підходу. Чернетку збережено; результат не позначено як успішний."
              : "The operation conflicts with the current set state. Your draft is saved and was not marked successful.");
            return;
          }
          if (response.status === 400) {
            // Route/schema validation runs before the source transaction.
            await removeSetCreateOperation(createOperation.operationId).catch(() => undefined);
            await refreshPendingCreateOperations();
            setError(apiError);
            return;
          }
          const saved = await readSetCreateResult(createOperation);
          if (saved === "TOMBSTONED" || saved === "REJECTED") return;
          if (saved) {
            await applyCreatedSet(createOperation, saved);
            return;
          }
          setError(uk
            ? "Результат додавання невідомий. Чернетку збережено; перевірте стан перед продовженням."
            : "The create result is unknown. Your draft is saved; check its status before continuing.");
          return;
        }
        if (response.status === 409 || response.status >= 500) {
          const detail = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, 2_000);
          if (detail.ok) {
            const body = await detail.json() as { session: StrengthSessionDto };
            setSession(body.session);
            const refreshedExercise = body.session.exercises.find((exercise) => exercise.id === current.id);
            const candidates = refreshedExercise?.sets ?? [];
            const persisted = candidates.find((set) => set.id === editingSetId
                && set.updatedAt !== editingSet?.updatedAt
                && setMatchesSavePayload(set, payload)) ?? null;
            if (persisted) {
              setDraft(emptySetDraft());
              setEditingSetId(null);
              setAdditionalLoadDirtySetId(null);
              if (shouldAutoAdvanceAfterSet({ enabled: session.autoAdvanceExercises === true, adding, exerciseOrigin: current.origin, plannedSets: current.plannedSets, previousSetCount: current.sets.length, isLastExercise: lastExercise })) {
                setAutoAdvanceNonce((value) => value + 1);
              } else if (completedPlannedExercise && lastExercise && !finishOfferedRef.current) {
                finishOfferedRef.current = true;
                setFinishOffer(true);
              }
              return;
            }
          }
        }
        setError(apiError);
        return;
      }
      const body = await response.json() as {
        set: StrengthSetDto;
      };
      if (!body.set || !Number.isSafeInteger(body.set.id)) throw new Error("training_set_response_missing");
      if (adding && createOperation) {
        await applyCreatedSet(createOperation, body.set);
        return;
      }
      setSession((previous) => previous ? {
        ...previous,
        exercises: previous.exercises.map((exercise) => exercise.id !== current.id ? exercise : {
          ...exercise,
          sets: adding
            ? [...exercise.sets.filter((set) => set.id !== body.set.id), body.set]
            : exercise.sets.map((set) => set.id === body.set.id ? body.set : set),
        }),
      } : previous);
      setDraft(emptySetDraft());
      setEditingSetId(null);
      setAdditionalLoadDirtySetId(null);
      if (shouldAutoAdvanceAfterSet({ enabled: session.autoAdvanceExercises === true, adding, exerciseOrigin: current.origin, plannedSets: current.plannedSets, previousSetCount: current.sets.length, isLastExercise: lastExercise })) {
        setAutoAdvanceNonce((value) => value + 1);
      } else if (completedPlannedExercise && lastExercise && !finishOfferedRef.current) {
        finishOfferedRef.current = true;
        setFinishOffer(true);
      }
    } catch {
      try {
        const detail = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, 2_000);
        if (detail.ok) {
          const body = await detail.json() as { session: StrengthSessionDto };
          setSession(body.session);
          const refreshedExercise = body.session.exercises.find((exercise) => exercise.id === current.id);
          const candidates = refreshedExercise?.sets ?? [];
          const persisted = candidates.find((set) => set.id === editingSetId
              && set.updatedAt !== editingSet?.updatedAt
              && setMatchesSavePayload(set, payload)) ?? null;
          if (persisted) {
            setDraft(emptySetDraft());
            setEditingSetId(null);
            setAdditionalLoadDirtySetId(null);
            if (shouldAutoAdvanceAfterSet({ enabled: session.autoAdvanceExercises === true, adding, exerciseOrigin: current.origin, plannedSets: current.plannedSets, previousSetCount: current.sets.length, isLastExercise: lastExercise })) {
              setAutoAdvanceNonce((value) => value + 1);
            } else if (completedPlannedExercise && lastExercise && !finishOfferedRef.current) {
              finishOfferedRef.current = true;
              setFinishOffer(true);
            }
            return;
          }
        }
      } catch {
        // Keep the draft and never repeat the mutation automatically.
      }
      if (adding) {
        if (createOperation) {
          const saved = await readSetCreateResult(createOperation);
          if (saved === "TOMBSTONED" || saved === "REJECTED") return;
          if (saved) {
            await applyCreatedSet(createOperation, saved);
            return;
          }
        }
        if (createOperation) {
          setPendingCreateOperation(createOperation);
          setDraft(createOperation.draft as ReturnType<typeof emptySetDraft>);
        }
      }
      setError(uk
        ? "Не вдалося підтвердити збереження підходу. Перевірте сесію перед повторною спробою."
        : "Could not confirm the set save. Check the session before trying again.");
    } finally {
      setBusy(false);
      saveInFlightRef.current = false;
    }
  }

  function closeExercisePicker() {
    exercisePickerRequestIdRef.current += 1;
    setLoadingExerciseCatalog(false);
    setExercisePickerError(null);
    updateExercisePickerUrl({ [EXERCISE_PICKER_URL_PARAMS.open]: null });
  }

  function openExercisePicker() {
    setExercisePickerError(null);
    const requestedExercise = resolveExercisePickerMovement(
      exerciseCatalog,
      new URL(window.location.href).searchParams.get(EXERCISE_PICKER_URL_PARAMS.movement),
    );
    setCatalogExerciseId(requestedExercise ? requestedExercise.id : "");
    openExercisePickerUrl();
  }

  useEffect(() => {
    if (!exercisePickerOpen || exerciseCatalog.length > 0 || exercisePickerError) return;
    const requestId = ++exercisePickerRequestIdRef.current;
    void (async () => {
      try {
        const response = await fetchWithTrainingTimeout("/api/v1/training/exercises", { cache: "no-store" });
        if (!response.ok) {
          const message = await readApiError(response, uk);
          if (requestId !== exercisePickerRequestIdRef.current) return;
          setExercisePickerError(message);
          return;
        }
        const body = await response.json() as { exercises: ExerciseCatalogDto[] };
        if (requestId !== exercisePickerRequestIdRef.current) return;
        setExerciseCatalog(body.exercises);
        const requestedExercise = resolveExercisePickerMovement(
          body.exercises,
          new URL(window.location.href).searchParams.get(EXERCISE_PICKER_URL_PARAMS.movement),
        );
        setCatalogExerciseId(requestedExercise ? requestedExercise.id : "");
      } catch {
        if (requestId !== exercisePickerRequestIdRef.current) return;
        setExercisePickerError(uk ? "Не вдалося завантажити каталог вправ." : "Could not load the exercise catalog.");
      } finally {
        if (requestId === exercisePickerRequestIdRef.current) setLoadingExerciseCatalog(false);
      }
    })();
  }, [exercisePickerError, exercisePickerOpen, exerciseCatalog.length, uk]);

  function closeFinishOffer() {
    restoreFinishOfferFocusRef.current = true;
    setFinishOffer(false);
  }

  function handleFinishOfferKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeFinishOffer();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = event.currentTarget;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest("[hidden]"));
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  async function addCatalogExercise() {
    if (!session || typeof catalogExerciseId !== "number") return;
    setBusy(true);
    setError(null);
    try {
      const beforeIds = new Set(session.exercises.map((exercise) => exercise.id));
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/exercises`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          catalogId: catalogExerciseId,
          plannedSets: session.programId === null ? 0 : 3,
        }),
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      setSession(body.session);
      const added = body.session.exercises.find((exercise) => !beforeIds.has(exercise.id));
      setFocusedExerciseId(added?.id ?? body.session.exercises[0]?.id ?? null);
      closeExercisePicker();
      setCatalogExerciseId("");
    } catch {
      const current = await readAuthoritativeSessionAfterUnknownWrite();
      setError(current
        ? (uk
          ? "Не вдалося підтвердити додавання. Оновлений стан сесії завантажено; перевірте його перед повтором."
          : "Could not confirm the exercise addition. The latest session is loaded; check it before trying again.")
        : (uk ? "Не вдалося підтвердити додавання вправи." : "Could not confirm whether the exercise was added."));
    } finally {
      setBusy(false);
    }
  }

  async function applyExerciseMutation(path: string, init: RequestInit): Promise<boolean> {
    if (!session || busy || saveInFlightRef.current) return false;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(path, {
        ...init,
        headers: { "content-type": "application/json" },
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return false;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      setSession(body.session);
      return true;
    } catch {
      const authoritative = await readAuthoritativeSessionAfterUnknownWrite();
      setError(authoritative
        ? (uk
          ? "Не вдалося підтвердити зміну. Сесію оновлено; перевірте її перед повтором."
          : "Could not confirm the change. The latest session is loaded; check it before trying again.")
        : (uk ? "Не вдалося підтвердити зміну." : "Could not confirm the change."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function openPlannedSetsDialog() {
    if (!current) return;
    setPlannedSetsDraft(String(current.plannedSets));
    setError(null);
    setExerciseDialog("plannedSets");
  }

  async function savePlannedSets() {
    if (!session || !current || pendingCreateOperation) return;
    // Transient draft: blank is never coerced to 0; a planned count is a whole number 1–50.
    const planned = plannedSetsDraft.trim() === "" ? Number.NaN : Number(plannedSetsDraft);
    if (!Number.isInteger(planned) || planned < 1 || planned > 50) {
      setError(uk
        ? "Кількість підходів має бути цілим числом від 1 до 50."
        : "Planned sets must be a whole number from 1 to 50.");
      return;
    }
    const saved = await applyExerciseMutation(
      `/api/v1/training/sessions/${session.id}/exercises/${current.id}`,
      { method: "PATCH", body: JSON.stringify({ plannedSets: planned }) },
    );
    if (saved) setExerciseDialog(null);
  }

  async function moveCurrentExercise(delta: -1 | 1) {
    if (!session || !current || pendingCreateOperation) return;
    const ids = exercises.map((exercise) => exercise.id);
    const index = ids.indexOf(current.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const nextIds = ids.slice();
    const [moved] = nextIds.splice(index, 1);
    nextIds.splice(target, 0, moved!);
    await applyExerciseMutation(
      `/api/v1/training/sessions/${session.id}/exercises`,
      { method: "PATCH", body: JSON.stringify({ exerciseIds: nextIds }) },
    );
  }

  async function deleteSet(setId: number) {
    if (!session) return;
    if (!window.confirm(uk ? "Видалити підхід?" : "Delete this set?")) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/sets/${setId}`, { method: "DELETE" });
      if (!response.ok) {
        if (response.status >= 500 || response.status === 404) {
          const current = await readAuthoritativeSessionAfterUnknownWrite();
          if (current && !current.exercises.some((exercise) => exercise.sets.some((set) => set.id === setId))) {
            setError(null);
            return;
          }
        }
        setError(await readApiError(response, uk));
        return;
      }
      await load();
    } catch {
      const current = await readAuthoritativeSessionAfterUnknownWrite();
      if (current && !current.exercises.some((exercise) => exercise.sets.some((set) => set.id === setId))) {
        setError(null);
        return;
      }
      setError(uk
        ? "Не вдалося підтвердити видалення. Оновлений стан сесії завантажено; перевірте його перед повтором."
        : "Could not confirm the deletion. The latest session is loaded; check it before trying again.");
    } finally {
      setBusy(false);
    }
  }

  function beginEdit(set: StrengthSetDto) {
    const parsedOverride = setExecutionOverrideReadSchema.safeParse(set.loadAccountingOverride);
    const asymmetricReps = parsedOverride.success ? parsedOverride.data.reps : undefined;
    setAdditionalLoadDirtySetId(null);
    setEditingSetId(set.id);
    setDraft({
      reps: String(set.reps),
      asymmetricRepsEnabled: asymmetricReps !== undefined,
      leftReps: asymmetricReps ? String(asymmetricReps.left) : "",
      rightReps: asymmetricReps ? String(asymmetricReps.right) : "",
      weightKg: set.weightKg === null ? "" : String(set.weightKg),
      additionalLoadKg: parsedOverride.success && parsedOverride.data.additionalLoadKg !== undefined
        ? String(parsedOverride.data.additionalLoadKg)
        : "",
      assistanceLoadKgSigned: signedAssistanceForUi(set.loadAccountingOverride) === undefined
        ? "" : String(signedAssistanceForUi(set.loadAccountingOverride)),
      bandNominalResistanceKg: set.bandNominalResistanceKg === null
        ? ""
        : String(set.bandNominalResistanceKg),
      rir: set.rir === null ? "" : String(set.rir),
      comment: set.comment ?? "",
    });
  }

  async function finishSession(skipConfirm = false) {
    if (!session || finishInFlightRef.current || !session.exercises.some((exercise) => exercise.sets.length > 0)) return;
    if (!skipConfirm) {
      setFinishOffer(true);
      return;
    }
    finishInFlightRef.current = true;
    if (finishOffer) restoreFinishOfferFocusRef.current = true;
    setFinishOffer(false);
    setBusy(true);
    setError(null);
    const completedReturnHref = (): string => {
      const destination = new URL(returnHref, window.location.origin);
      destination.searchParams.delete("finishPublication");
      if (destination.pathname === "/training") {
        destination.searchParams.set("programsRefresh", String(Date.now()));
      }
      return `${destination.pathname}${destination.search}${destination.hash}`;
    };
    const routeToCompletedSession = (completed: StrengthSessionDto): boolean => {
      if (completed.status !== SESSION_STATUS.COMPLETED) return false;
      setSession(completed);
      router.push(completedReturnHref());
      return true;
    };
    const readCompletedSession = async (): Promise<boolean> => {
      const detail = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, 2_000);
      if (!detail.ok) return false;
      const body = await detail.json() as { session?: StrengthSessionDto };
      return body.session ? routeToCompletedSession(body.session) : false;
    };
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/finish`, { method: "POST" });
      if (!response.ok) {
        const apiError = await readApiError(response, uk);
        if (response.status === 409 || response.status >= 500) {
          try {
            if (await readCompletedSession()) return;
          } catch {
            // A read failure cannot establish that the finish committed.
          }
        }
        setError(apiError);
        return;
      }
      const body = await response.json() as { session?: StrengthSessionDto | null; removed?: boolean };
      if (body.removed === true) {
        router.push(completedReturnHref());
        return;
      }
      if (body.session && routeToCompletedSession(body.session)) return;
      if (await readCompletedSession()) return;
      setError(uk
        ? "Не вдалося підтвердити завершення. Перевірте стан тренування перед повторною спробою."
        : "Could not confirm that the workout finished. Check its status before trying again.");
    } catch {
      try {
        if (await readCompletedSession()) return;
      } catch {
        // Keep the outcome unknown and never repeat the finish mutation.
      }
      setError(uk
        ? "Не вдалося підтвердити завершення. Перевірте стан тренування перед повторною спробою."
        : "Could not confirm that the workout finished. Check its status before trying again.");
    } finally {
      setBusy(false);
      finishInFlightRef.current = false;
    }
  }

  async function runAccountingAction(mode: "materialize" | "refresh") {
    if (!session) return;
    setRefreshingAccounting(true);
    setAccountingError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/accounting/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotencyKey: `ui-${mode}-${session.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }),
      });
      if (!response.ok) {
        setAccountingError(await readApiError(response, uk));
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      setSession(body.session);
      setError(null);
    } catch {
      setAccountingError(mode === "refresh"
        ? (uk ? "Не вдалося оновити облік." : "Could not refresh accounting.")
        : (uk ? "Не вдалося створити знімок обліку." : "Could not create accounting snapshot."));
    } finally {
      setRefreshingAccounting(false);
    }
  }

  async function cancelSession() {
    if (!session) return;
    if (!window.confirm(
      !hasLoggedSet
        ? uk
          ? "Відкинути порожнє тренування? Незавершену сесію буде видалено, програму буде збережено."
          : "Discard the empty workout? The unfinished session will be removed; the program stays."
        : uk
          ? "Скасувати тренування? Записані підходи залишаться в історії."
          : "Cancel this workout? Logged sets will remain in history.",
    )) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/cancel`, { method: "POST" });
      if (!response.ok) {
        if (response.status === 404) {
          router.push(returnHref);
          return;
        }
        if (response.status >= 500) {
          const current = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, 2_000).catch(() => null);
          if (current?.status === 404) {
            router.push(returnHref);
            return;
          }
          if (current?.ok) {
            const body = await current.json() as { session: StrengthSessionDto };
            setSession(body.session);
            if (body.session.status === SESSION_STATUS.CANCELLED) {
              router.push(returnHref);
              return;
            }
          }
        }
        setError(await readApiError(response, uk));
        return;
      }
      router.push(returnHref);
    } catch {
      const current = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, 2_000).catch(() => null);
      if (current?.status === 404) {
        router.push(returnHref);
        return;
      }
      if (current?.ok) {
        const body = await current.json() as { session: StrengthSessionDto };
        setSession(body.session);
        if (body.session.status === SESSION_STATUS.CANCELLED) {
          router.push(returnHref);
          return;
        }
      }
      setError(uk ? "Не вдалося підтвердити скасування тренування." : "Could not confirm whether the workout was cancelled.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteCancelledSession() {
    if (!session || session.status !== SESSION_STATUS.CANCELLED) return;
    if (!window.confirm(
      uk
        ? "Назавжди видалити запис BodyCast разом із вправами, підходами та знімками обліку? Зіставлені записи тренувань Garmin та Apple Health залишаться без змін."
        : "Permanently delete this BodyCast diary session, including its exercises, sets, and accounting snapshots? Matched Garmin and Apple Health workout records will remain unchanged.",
    )) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { method: "DELETE" });
      if (!response.ok) {
        if (response.status >= 500 || response.status === 404) {
          const current = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" })
            .catch(() => null);
          if (current?.status === 404) {
            router.push(returnHref);
            return;
          }
          if (current?.ok) {
            const body = await current.json() as { session: StrengthSessionDto };
            setSession(body.session);
          }
        }
        setError(await readApiError(response, uk));
        return;
      }
      router.push(returnHref);
    } catch {
      const current = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" })
        .catch(() => null);
      if (current?.status === 404) router.push(returnHref);
      else {
        if (current?.ok) {
          const body = await current.json() as { session: StrengthSessionDto };
          setSession(body.session);
        }
        setError(uk ? "Не вдалося підтвердити видалення скасованого тренування." : "Could not confirm the cancelled workout deletion.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function matchWorkout(input: { workoutId: number | null } | { action: "resume-pending" }) {
    if (!session) return;
    const resumingPending = "action" in input;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/match`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      await load();
    } catch {
      const current = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, 2_000).catch(() => null);
      if (current?.ok) {
        const body = await current.json() as { session: StrengthSessionDto };
        setSession(body.session);
      }
      setError(uk
        ? resumingPending
          ? "Не вдалося повернути сесію до очікування Garmin. Поточний стан оновлено."
          : "Не вдалося підтвердити зіставлення. Поточний стан сесії оновлено."
        : resumingPending
          ? "Could not resume Garmin matching. The current session state was refreshed."
          : "Could not confirm the match. The current session state was refreshed.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <main className={`${styles.page} ${styles.sessionDetailPage}`}>
        <p className={styles.cardMeta}>{uk ? "Завантаження…" : "Loading…"}</p>
      </main>
    );
  }

  if (!session) {
    return (
      <main className={`${styles.page} ${styles.sessionDetailPage}`}>
        <div className={styles.navRow}>
          <strong>BodyCast</strong>
          <AppNav active="training" />
        </div>
        {error && <div className={styles.errorBanner} role="alert">{error}</div>}
        <Link className={styles.linkLike} href={returnHref}>{uk ? "До тренувань" : "Back to training"}</Link>
      </main>
    );
  }

  if (session.status === SESSION_STATUS.ACTIVE && !current) {
    return (
      <main className={`${styles.page} ${styles.sessionDetailPage} ${styles.workoutShell}`}>
        <div className={styles.navRow} inert={exercisePickerOpen}>
          <strong>BodyCast</strong>
          <AppNav active="training" />
        </div>
        <header className={styles.header} inert={exercisePickerOpen}>
          <div>
            <p className={styles.eyebrow}>{uk ? "Активне тренування" : "Active workout"}</p>
            <h1>{trainingSessionTitle(session.programName, uk)}</h1>
            <p className={styles.intro}>
              {uk ? "Додавайте вправи з каталогу — тренування збережеться автоматично." : "Add exercises from the catalog — the workout is saved automatically."}
            </p>
          </div>
          <Link className={styles.secondaryButton} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
        </header>
        {error && <div className={styles.errorBanner} role="alert" inert={exercisePickerOpen}>{error}</div>}
        <section className={styles.panel} inert={exercisePickerOpen}>
          <div className={styles.panelBody}>
            <div className={styles.denseCardActions} inert={exercisePickerOpen}>
              <button className={styles.liveSave} type="button" disabled={busy} onClick={() => void openExercisePicker()}>
                {uk ? "Додати вправу" : "Add exercise"}
              </button>
              {hasLoggedSet && (
                <button className={styles.liveSecondary} type="button" disabled={busy} onClick={() => void finishSession()}>
                  {uk ? "Завершити тренування" : "Finish workout"}
                </button>
              )}
              <button className={styles.editMenuDanger} type="button" disabled={busy} onClick={() => void cancelSession()}>
                {uk ? "Скасувати тренування" : "Cancel workout"}
              </button>
            </div>
          </div>
        </section>
        {exercisePickerOpen && (
          <ExercisePicker
            open
            exercises={exerciseCatalog}
            uk={uk}
            selectedId={typeof catalogExerciseId === "number" ? catalogExerciseId : null}
            loading={loadingExerciseCatalog || (exercisePickerOpen && exerciseCatalog.length === 0 && !exercisePickerError)}
            busy={busy}
            error={exercisePickerError}
            onSelect={(exercise) => {
              setCatalogExerciseId(exercise.id);
            }}
            onConfirm={() => void addCatalogExercise()}
            onClose={closeExercisePicker}
            onRetry={() => setExercisePickerError(null)}
            confirmLabel={uk ? "Додати вправу" : "Add exercise"}
          />
        )}
      </main>
    );
  }

  if (session.status === SESSION_STATUS.ACTIVE && current) {
    const isLast = exerciseIndex >= exercises.length - 1;
    return (
      <TrainingExerciseWorkspace
        uk={uk}
        mode="live"
        sessionId={session.id}
        backHref={returnHref}
        programName={trainingSessionTitle(session.programName, uk)}
        exercise={current}
        previousExercise={previousExercise}
        nextExercise={nextExercise}
        exerciseIndex={exerciseIndex}
        exerciseCount={exercises.length}
        draft={draft}
        editingSetId={editingSetId}
        busy={busy}
        error={error}
        mutationUncertain={pendingCreateOperation !== null}
        mutationActionLabel={pendingCreateOperation?.terminalState === "new-intent-required"
          ? (uk ? "Створити знову" : "Create again")
          : undefined}
        onVerifyPendingMutation={() => void retryPendingSetCreate()}
        clockStartedAt={session.webStartedAt}
        clockEndedAt={session.webEndedAt}
        clockTicking
        autoAdvanceNonce={autoAdvanceNonce}
        inertBackground={exercisePickerOpen || finishOffer}
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen((value) => !value)}
        onCloseMenu={() => setMenuOpen(false)}
        menuContent={(
          <div className={styles.editMenuList}>
            <button
              type="button"
              className={styles.editMenuItem}
              disabled={busy}
              onClick={() => void openExercisePicker()}
            >
              {uk ? "Додати вправу" : "Add exercise"}
            </button>
            {session.programId !== null && (
              <button
                type="button"
                className={styles.editMenuItem}
                disabled={busy || pendingCreateOperation !== null}
                onClick={() => { setMenuOpen(false); openPlannedSetsDialog(); }}
              >
                {uk ? "Редагувати вправу" : "Edit exercise"}
              </button>
            )}
            {exercises.length > 1 && (
              <button
                type="button"
                className={styles.editMenuItem}
                disabled={busy || pendingCreateOperation !== null}
                onClick={() => { setMenuOpen(false); setError(null); setExerciseDialog("order"); }}
              >
                {uk ? "Порядок" : "Order"}
              </button>
            )}
            {hasLoggedSet && (
              <button
                type="button"
                className={styles.editMenuItem}
                disabled={busy}
                onClick={() => void finishSession()}
              >
                {uk ? "Завершити тренування" : "Finish workout"}
              </button>
            )}
            <button
              type="button"
              className={styles.editMenuDanger}
              disabled={busy}
              onClick={() => void cancelSession()}
            >
              {uk ? "Скасувати тренування" : "Cancel workout"}
            </button>
          </div>
        )}
        desktopPrimaryActions={(
          <>
            <button
              type="button"
              className={styles.workoutDesktopActionBtn}
              disabled={busy}
              onClick={() => void openExercisePicker()}
            >
              {uk ? "Додати вправу" : "Add exercise"}
            </button>
            {session.programId !== null && (
              <button
                type="button"
                className={styles.workoutDesktopActionBtn}
                disabled={busy || pendingCreateOperation !== null}
                onClick={() => openPlannedSetsDialog()}
              >
                {uk ? "Редагувати вправу" : "Edit exercise"}
              </button>
            )}
            {exercises.length > 1 && (
              <button
                type="button"
                className={styles.workoutDesktopActionBtn}
                disabled={busy || pendingCreateOperation !== null}
                onClick={() => { setError(null); setExerciseDialog("order"); }}
              >
                {uk ? "Порядок" : "Order"}
              </button>
            )}
            {hasLoggedSet && isLast ? (
              <button
                type="button"
                className={styles.workoutDesktopActionBtn}
                disabled={busy}
                onClick={() => void finishSession()}
              >
                {uk ? "Завершити тренування" : "Finish workout"}
              </button>
            ) : null}
          </>
        )}
        desktopDangerActions={(
          <button
            type="button"
            className={styles.workoutDesktopDangerBtn}
            disabled={busy}
            onClick={() => void cancelSession()}
          >
            {uk ? "Скасувати тренування" : "Cancel workout"}
          </button>
        )}
        onPrev={() => goToNeighbor(-1)}
        onNext={() => goToNeighbor(1)}
        onDraftChange={(nextDraft) => {
          if (editingSetId !== null && nextDraft.additionalLoadKg !== draft.additionalLoadKg) {
            setAdditionalLoadDirtySetId(editingSetId);
          }
          setDraft(nextDraft);
        }}
        onSaveSet={() => void saveSet()}
        onBeginEditSet={beginEdit}
        onCancelEditSet={() => {
          setEditingSetId(null);
          setAdditionalLoadDirtySetId(null);
          setDraft(emptySetDraft());
        }}
        onDeleteSet={(setId) => void deleteSet(setId)}
        trailingAction={hasLoggedSet && isLast ? (
          <button
            className={styles.liveSecondary}
            type="button"
            disabled={busy}
            onClick={() => void finishSession()}
          >
            {uk ? "Завершити тренування" : "Finish workout"}
          </button>
        ) : null}
        finishDialog={(
          <>
          {exercisePickerOpen && (
            <ExercisePicker
              open
              exercises={exerciseCatalog}
              uk={uk}
              selectedId={typeof catalogExerciseId === "number" ? catalogExerciseId : null}
              loading={loadingExerciseCatalog || (exercisePickerOpen && exerciseCatalog.length === 0 && !exercisePickerError)}
              busy={busy}
              error={exercisePickerError}
              onSelect={(exercise) => {
                setCatalogExerciseId(exercise.id);
              }}
              onConfirm={() => void addCatalogExercise()}
              onClose={closeExercisePicker}
              onRetry={() => setExercisePickerError(null)}
              confirmLabel={uk ? "Додати вправу" : "Add exercise"}
            />
          )}
          {exerciseDialog !== null && current && (
            <div
              className={styles.workoutFinishDialog}
              role="presentation"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setExerciseDialog(null);
              }}
            >
              <div className={styles.workoutFinishCard} role="dialog" aria-modal="true" aria-labelledby="exercise-dialog-title" tabIndex={-1}>
                {exerciseDialog === "plannedSets" ? (
                  <>
                    <h2 id="exercise-dialog-title">{uk ? "Заплановані підходи" : "Planned sets"}</h2>
                    <p>{current.snapshotExerciseName}</p>
                    <label className={styles.liveField}>
                      <span>{uk ? "Кількість підходів" : "Planned sets"}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={plannedSetsDraft}
                        onChange={(event) => setPlannedSetsDraft(event.target.value)}
                        disabled={busy}
                      />
                    </label>
                    <div className={styles.editMenuActions}>
                      <button type="button" className={styles.liveSecondary} onClick={() => setExerciseDialog(null)}>
                        {uk ? "Скасувати" : "Cancel"}
                      </button>
                      <button type="button" className={styles.liveSave} disabled={busy} onClick={() => void savePlannedSets()}>
                        {uk ? "Зберегти" : "Save"}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h2 id="exercise-dialog-title">{uk ? "Порядок вправ" : "Exercise order"}</h2>
                    <p>{current.snapshotExerciseName}</p>
                    <div className={styles.editMenuActions}>
                      <button
                        type="button"
                        className={`${styles.liveSecondary} ${styles.exerciseOrderButton}`}
                        disabled={busy || exerciseIndex <= 0}
                        onClick={() => void moveCurrentExercise(-1)}
                      >
                        {uk ? "← Вище" : "← Earlier"}
                      </button>
                      <button
                        type="button"
                        className={`${styles.liveSecondary} ${styles.exerciseOrderButton}`}
                        disabled={busy || exerciseIndex >= exercises.length - 1}
                        onClick={() => void moveCurrentExercise(1)}
                      >
                        {uk ? "Нижче →" : "Later →"}
                      </button>
                    </div>
                    <div className={styles.editMenuActions}>
                      <button type="button" className={styles.liveSave} onClick={() => setExerciseDialog(null)}>
                        {uk ? "Готово" : "Done"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
          {finishOffer && (
          <div className={styles.workoutFinishDialog} role="presentation" onKeyDown={handleFinishOfferKeyDown}>
            <div className={styles.workoutFinishCard} role="dialog" aria-modal="true" aria-labelledby="finish-offer-title" tabIndex={-1}>
              <h2 id="finish-offer-title">
                {uk ? "Завершити тренування?" : "Finish this workout?"}
              </h2>
              <p>
                {completion.percent == null
                  ? (uk ? "Немає запланованих підходів." : "No planned sets.")
                  : (uk
                    ? `Виконано ${completion.percent}% плану (${completion.loggedSets} / ${completion.plannedSets} підходів).`
                    : `${completion.percent}% of the plan (${completion.loggedSets} / ${completion.plannedSets} sets).`)}
              </p>
              {completion.incompleteExercises.length > 0 && (
                <>
                  <p>{uk ? "Є вправи з меншою кількістю підходів, ніж у плані:" : "Some exercises have fewer sets than planned:"}</p>
                  <ul>
                    {completion.incompleteExercises.map((item) => (
                      <li key={item.name}>{item.name}: {item.loggedSets}/{item.plannedSets}</li>
                    ))}
                  </ul>
                </>
              )}
              <div className={styles.workoutFinishActions}>
                <button
                  ref={finishOfferKeepTrainingRef}
                  className={styles.liveSecondary}
                  type="button"
                  onClick={closeFinishOffer}
                >
                  {uk ? "Ще потренуюсь" : "Keep training"}
                </button>
                <button
                  className={styles.liveSave}
                  type="button"
                  disabled={busy}
                  onClick={() => void finishSession(true)}
                >
                  {uk ? "Завершити" : "Finish"}
                </button>
              </div>
            </div>
          </div>
          )}
          </>
        )}
      />
    );
  }

  return (
    <main className={`${styles.page} ${styles.sessionDetailPage}`}>
      <div className={styles.navRow}>
        <strong>BodyCast</strong>
        <AppNav active="training" />
      </div>

      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Сесія щоденника" : "Diary session"}</p>
          <h1>{trainingSessionTitle(session.programName, uk)}</h1>
          <p className={styles.intro}>
            {session.entryMode === "MANUAL_RETROSPECTIVE"
              ? <span>{session.trainingLocalDate ?? "—"} · {uk ? "дата без часу" : "date only"}</span>
              : <span>
                {formatDateTime(session.matchedWorkout?.startAt ?? session.webStartedAt, intlLocale)}
                {" · "}
                {formatDurationMinutes(
                  session.matchedWorkout?.startAt ?? session.webStartedAt,
                  session.matchedWorkout?.endAt ?? session.webEndedAt,
                  intlLocale,
                  uk,
                )}
              </span>}
            {completion.percent != null && (
              <span className={planCompletionPillClass(completion.percent, styles)}>
                {uk
                  ? `${completion.percent}% плану (${completion.loggedSets}/${completion.plannedSets})`
                  : `${completion.percent}% of plan (${completion.loggedSets}/${completion.plannedSets})`}
              </span>
            )}
          </p>
        </div>
        <div className={styles.rowActions}>
          {(session.status === SESSION_STATUS.COMPLETED || session.status === SESSION_STATUS.CANCELLED) && (
            <Link className={styles.secondaryButton} href={`/training/sessions/${session.id}/edit?exercise=${exerciseIndex + 1}&returnTo=${encodeURIComponent(sessionContextHref)}`}>
              {uk ? "Редагувати" : "Edit"}
            </Link>
          )}
          {session.status === SESSION_STATUS.CANCELLED && (
            <button
              className={styles.dangerButton}
              type="button"
              disabled={busy}
              onClick={() => void deleteCancelledSession()}
            >
              {uk ? "Видалити" : "Delete"}
            </button>
          )}
          <Link className={styles.secondaryButton} href={returnHref}>{uk ? "Назад" : "Back"}</Link>
        </div>
      </header>

      {error && <div className={styles.errorBanner} role="alert">{error}</div>}

      <div className={`${styles.stack} ${styles.sessionDetailStack}`}>
        <section className={`${styles.panel} ${styles.panelInfo}`}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Джерела" : "Sources"}</h2>
              <p>{uk ? "Щоденник і Garmin окремо" : "Diary and Garmin kept separate"}</p>
            </div>
            <span className={
              session.matchStatus === MATCH_STATUS.MATCHED ? styles.badgeSuccess
                : session.matchStatus === MATCH_STATUS.AMBIGUOUS ? styles.badgeWarning
                  : session.matchStatus === MATCH_STATUS.UNMATCHED ? styles.badgeWarning
                    : session.matchStatus === MATCH_STATUS.PENDING ? styles.badgeInfo
                      : styles.badgeMuted
            }>
              {matchStatusLabel(session.matchStatus, uk)}
            </span>
          </div>
          <div className={`${styles.panelBody} ${styles.sectionSplit}`}>
            <section>
              <h3>{uk ? "Запис щоденника (web)" : "Diary entry (web)"}</h3>
              <dl className={styles.metaGrid}>
                <div>
                  <dt>{uk ? "Статус" : "Status"}</dt>
                  <dd>{session.status}</dd>
                </div>
                <div>
                  <dt>{uk ? "Початок" : "Started"}</dt>
                  <dd>{formatClock(session.webStartedAt, intlLocale)}</dd>
                </div>
                <div>
                  <dt>{uk ? "Кінець" : "Ended"}</dt>
                  <dd>{session.webEndedAt ? formatClock(session.webEndedAt, intlLocale) : "—"}</dd>
                </div>
                {session.entryMode === "LIVE" && session.status === SESSION_STATUS.COMPLETED && (
                  <div className={styles.sessionPaceMeta}>
                    <dt>{uk ? "Темп між завершеннями підходів" : "Pace between set completions"}</dt>
                    <dd>
                      {sessionPace ? (
                        <span className={styles.sessionPaceValues}>
                          <span>{uk ? "Перша половина" : "First half"}: {formatPaceMean(sessionPace.firstHalfMeanSeconds, uk)} ({formatPaceIntervalCount(sessionPace.firstHalfIntervalCount, uk)})</span>
                          <span>{uk ? "Друга половина" : "Second half"}: {formatPaceMean(sessionPace.secondHalfMeanSeconds, uk)} ({formatPaceIntervalCount(sessionPace.secondHalfIntervalCount, uk)})</span>
                        </span>
                      ) : (uk ? "Недостатньо достовірних інтервалів" : "Not enough reliable intervals")}
                      <span className={styles.sessionPaceNote}>
                        {uk
                          ? "Середній інтервал може включати відпочинок і час внесення; це темп тренування, а не тривалість виконання підходу."
                          : "The average interval may include rest and logging time; it describes training pace, not set duration."}
                      </span>
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{uk ? "Звичайний тоннаж" : "Ordinary tonnage"}</dt>
                  <dd>
                    {session.ordinaryTonnageKg === null
                      ? (uk ? "лише зовнішня вага" : "external weight only")
                      : `${session.ordinaryTonnageKg} kg`}
                  </dd>
                </div>
                <div>
                  <dt>{uk ? "Обрана активна енергія" : "Selected active energy"}</dt>
                  <dd>
                    {session.selectedActiveEnergy === undefined
                      ? "—"
                      : formatSelectedActiveEnergyText({
                        status: session.selectedActiveEnergy.status,
                        kcal: session.selectedActiveEnergy.kcal,
                        source: session.selectedActiveEnergy.source,
                        fullCoverage: session.selectedActiveEnergy.fullCoverage,
                        uk,
                      })}
                    {energyReadError && <span role="status"> {energyReadError} <button type="button" onClick={() => { void load(true).then(() => setEnergyReadAttempt((value) => value + 1)); }}>{uk ? "Повторити перевірку" : "Check again"}</button></span>}
                  </dd>
                </div>
              </dl>
            </section>
            <section>
              <h3>{uk ? "Garmin / пристрій" : "Garmin / device"}</h3>
              {session.matchedWorkout ? (
                <dl className={styles.metaGrid}>
                  <div>
                    <dt>{uk ? "Тип" : "Type"}</dt>
                    <dd>{session.matchedWorkout.type}</dd>
                  </div>
                  <div>
                    <dt>{uk ? "Інтервал" : "Interval"}</dt>
                    <dd>
                      {formatClock(session.matchedWorkout.startAt, intlLocale)}
                      –
                      {formatClock(session.matchedWorkout.endAt, intlLocale)}
                    </dd>
                  </div>
                  <div>
                    <dt>{uk ? "Тривалість" : "Duration"}</dt>
                    <dd>
                      {session.matchedWorkout.durationMinutes === null
                        ? "—"
                        : `${session.matchedWorkout.durationMinutes} ${uk ? "хв" : "min"}`}
                    </dd>
                  </div>
                  <div>
                    <dt>{uk ? "Активні ккал (оцінка пристрою)" : "Active kcal (device estimate)"}</dt>
                    <dd>
                      {session.matchedWorkout.activeEnergyKcal === null
                        ? "—"
                        : `${formatTrainingKcal(session.matchedWorkout.activeEnergyKcal, intlLocale)} ${uk ? "оцінка/пристрій" : "estimated/device"}`}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className={styles.cardMeta}>
                  {uk ? "Немає зіставленого workout з пристрою." : "No matched device workout."}
                </p>
              )}
            </section>
          </div>
        </section>

        <div className={styles.sessionDetailBody}>
        <section className={`${styles.panel} ${styles.sessionMatchPanel}`}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Ручне зіставлення" : "Manual match"}</h2>
              <p>{uk ? "Кандидати біля часу сесії" : "Candidates near the session window"}</p>
            </div>
          </div>
          <div className={styles.panelBody}>
            {session.matchStatus === MATCH_STATUS.MATCHED ? (
              <p className={styles.cardMeta}>
                {uk ? "Garmin уже зіставлено з цим записом." : "Garmin is already matched to this entry."}
              </p>
            ) : candidates.length === 0 ? (
              <div className={styles.empty}>
                <span>{uk ? "Кандидатів немає." : "No candidates."}</span>
              </div>
            ) : (
              <div className={styles.candidateList}>
                {candidates.map((candidate) => (
                  <article className={styles.candidateCard} key={candidate.id}>
                    <div>
                      <strong>{candidate.type}</strong>
                      <p className={styles.cardMeta}>
                        {formatClock(candidate.startAt, intlLocale)}–{formatClock(candidate.endAt, intlLocale)}
                        {candidate.activeEnergyKcal !== null
                          ? ` · ${formatTrainingKcal(candidate.activeEnergyKcal, intlLocale)} ${uk ? "ккал (оцінка)" : "kcal (estimate)"}`
                          : ""}
                      </p>
                    </div>
                    <button
                      className={styles.secondaryButton}
                      type="button"
                      disabled={busy}
                      onClick={() => void matchWorkout({ workoutId: candidate.id })}
                    >
                      {uk ? "Зіставити" : "Match"}
                    </button>
                  </article>
                ))}
              </div>
            )}
            {session.status === SESSION_STATUS.COMPLETED && session.matchStatus !== MATCH_STATUS.UNMATCHED && (
              <div className={styles.formActions}>
                <button className={styles.textButton} type="button" disabled={busy} onClick={() => void matchWorkout({ workoutId: null })}>
                  {uk ? "Позначити без зіставлення" : "Mark unmatched"}
                </button>
              </div>
            )}
            {session.entryMode === ENTRY_MODE.LIVE
                && session.matchStatus === MATCH_STATUS.UNMATCHED
                && session.matchMethod === MATCH_METHOD.MANUAL
                && session.matchedWorkoutId === null && (
              <div className={styles.formActions}>
                <button className={styles.textButton} type="button" disabled={busy} onClick={() => void matchWorkout({ action: "resume-pending" })}>
                  {uk ? "Знову очікувати Garmin" : "Resume waiting for Garmin"}
                </button>
              </div>
            )}
          </div>
        </section>

        <section className={`${styles.panel} ${styles.sessionExercisesPanel}`}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Вправи та підходи" : "Exercises and sets"}</h2>
              <p>{uk ? "Знімок програми на момент старту" : "Program snapshot at start"}</p>
            </div>
          </div>
          <div className={styles.panelBody}>
            <div className={styles.list}>
              {exercises.map((exercise) => (
                <article className={styles.card} key={exercise.id}>
                  <div className={styles.cardTop}>
                    <div>
                      <strong>{exercise.snapshotExerciseName}</strong>
                      <p className={styles.cardMeta}>
                        {resistanceLabel(exercise.resistanceType, uk, exercise.stableKey, exercise.snapshotExerciseName)}
                        {" · "}
                        {uk ? `план ${exercise.plannedSets}` : `planned ${exercise.plannedSets}`}
                        {" · "}
                        {uk ? `факт ${exercise.sets.length}` : `logged ${exercise.sets.length}`}
                      </p>
                    </div>
                  </div>
                  {exercise.sets.length > 0 && (
                    <ul className={styles.historicalSetList}>
                      {exercise.sets
                        .slice()
                        .sort((a, b) => a.setNumber - b.setNumber)
                        .map((set) => {
                          const parsedOverride = setExecutionOverrideReadSchema.safeParse(set.loadAccountingOverride);
                          const additionalLoadKg = parsedOverride.success
                            ? parsedOverride.data.additionalLoadKg
                            : undefined;
                          const assistanceLoadKgSigned = signedAssistanceForUi(set.loadAccountingOverride);
                          const load = exercise.resistanceType === RESISTANCE.EXTERNAL_WEIGHT && set.weightKg !== null
                            ? `${set.weightKg}kg`
                            : exercise.resistanceType === RESISTANCE.RESISTANCE_BAND && set.bandNominalResistanceKg !== null
                              ? resistanceLoadValueLabel(set.bandNominalResistanceKg, uk, exercise.stableKey, exercise.snapshotExerciseName)
                              : exercise.resistanceType === RESISTANCE.ASSISTANCE
                                ? assistanceLoadKgSigned === undefined
                                  ? (uk ? "допомога не записана" : "assistance not recorded")
                                  : `${uk ? "допомога" : "assistance"} ${formatLoadKg(assistanceLoadKgSigned, intlLocale)} ${uk ? "кг" : "kg"}`
                              : exercise.resistanceType === RESISTANCE.BODYWEIGHT
                                ? additionalLoadKg !== undefined && additionalLoadKg >= 0
                                  ? `${uk ? "власна вага" : "bodyweight"} +${formatLoadKg(additionalLoadKg, intlLocale)} ${uk ? "кг" : "kg"}`
                                  : (uk ? "власна вага" : "bodyweight")
                                : "";
                          const clockIso = session.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE
                            ? null
                            : setCompletionTimestampIso(set);
                          return (
                            <li className={styles.historicalSetRow} key={set.id}>
                              <span>
                                {`#${set.setNumber} ${set.reps}${load ? `×${load}` : ""}`}
                              </span>
                              {clockIso ? (
                                <time className={styles.liveSetClock} dateTime={clockIso}>
                                  {formatSetCompletionClock(set, intlLocale)}
                                </time>
                              ) : (
                                <span className={styles.liveSetClock}>
                                  {uk ? "час недоступний" : "time unavailable"}
                                </span>
                              )}
                            </li>
                          );
                        })}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          </div>
        </section>
        </div>
        <SessionAccountingPanel
          session={session}
          uk={uk}
          onMaterialize={() => void runAccountingAction("materialize")}
          onRefresh={() => void runAccountingAction("refresh")}
          refreshing={refreshingAccounting}
          error={accountingError}
        />
      </div>
    </main>
  );
}
