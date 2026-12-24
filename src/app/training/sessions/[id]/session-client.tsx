"use client";

import { fetchCurrentModelRead, ModelRefreshPendingError } from "@/lib/model-refresh-read";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import { TrainingSubpageNav } from "../../training-icons";
import { SESSION_STATUS } from "@/modules/training/training.constants";
import { sessionPlanCompletion } from "@/modules/training/session-plan-completion";
import { shouldAutoAdvanceAfterSet } from "@/modules/training/auto-advance";
import {
  fetchWithTrainingTimeout,
  isLatestSessionRequest,
  SESSION_RECONCILIATION_TIMEOUT_MS,
  SET_CREATE_RESULT_RETRY_DELAYS_MS,
} from "./session-request-lifecycle";
import type {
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
  readApiError,
  trainingSessionTitle,
} from "../../training-labels";
import { CompletedSessionView, type SessionMatchInput } from "./completed-session-view";
import { EmptyLiveSessionView } from "./empty-live-session-view";
import {
  emptySetDraft,
  TrainingExerciseWorkspace,
} from "../../training-exercise-workspace";
import { ExercisePicker } from "../../exercise-picker";
import { FinishOfferDialog, useFinishOffer } from "./finish-offer-dialog";
import { useSessionExercisePicker } from "./use-session-exercise-picker";
import { safeTrainingReturnHref } from "../../training-url-state";
import { useWatchStrengthTrainingEnabled } from "@/components/use-health-sync-preferences";
import styles from "../../training.module.css";
import {
  listSetCreateOperations,
  removeSetCreateOperation,
  storeSetCreateOperation,
  replaceSetCreateOperation,
  markSetCreateOperationTerminal,
  type StoredSetCreateOperation,
} from "../../set-create-operation-store";
import { readTrainingErrorCode, setCreatePayloadDigest, setMatchesPayload } from "../../set-create-request";
import { buildSetDraftPayload, draftOfStoredSet } from "../../set-draft-payload";
import { setSaveMessages } from "../../set-save-messages";
import { useResendWhenOnline, waitingSetMessage } from "../../use-resend-when-online";

/** Whether an edit whose answer was lost did reach the stored set. */
function editStored(
  session: StrengthSessionDto | null | undefined,
  exerciseId: number,
  before: StrengthSetDto | null,
  payload: Record<string, unknown>,
): boolean {
  const stored = session?.exercises.find((exercise) => exercise.id === exerciseId)?.sets
    .find((set) => set.id === before?.id);
  return stored !== undefined && stored.updatedAt !== before?.updatedAt && setMatchesPayload(stored, payload);
}

export function SessionClient({ sessionId }: { sessionId: number }) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const messages = setSaveMessages(uk);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const returnHref = safeTrainingReturnHref(searchParams.get("returnTo"), "/training");
  const sessionContextHref = `${pathname}${searchParams.size > 0 ? `?${searchParams.toString()}` : ""}`;
  const [session, setSession] = useState<StrengthSessionDto | null>(null);
  const [bodyweightWeighInCurrent, setBodyweightWeighInCurrent] = useState(true);
  const [focusedExerciseId, setFocusedExerciseId] = useState<number | null>(null);
  const [draft, setDraft] = useState(emptySetDraft());
  const [editingSetId, setEditingSetId] = useState<number | null>(null);
  const [additionalLoadDirtySetId, setAdditionalLoadDirtySetId] = useState<number | null>(null);
  const [candidates, setCandidates] = useState<MatchCandidateDto[]>([]);
  const watchEnabled = useWatchStrengthTrainingEnabled();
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
  const picker = useSessionExercisePicker(uk);
  const finishOffer = useFinishOffer();
  const [autoAdvanceNonce, setAutoAdvanceNonce] = useState(0);
  const saveInFlightRef = useRef(false);
  const detailRequestIdRef = useRef(0);
  const finishInFlightRef = useRef(false);

  const load = useCallback(async (readOnly = false) => {
    if (saveInFlightRef.current) return;
    const requestId = ++detailRequestIdRef.current;
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}${readOnly ? "?readOnly=true" : ""}`, { cache: "no-store" });
      if (!response.ok) {
        if (!isLatestSessionRequest(requestId, detailRequestIdRef.current) || saveInFlightRef.current) return;
        const apiError = await readApiError(response, uk);
        if (!isLatestSessionRequest(requestId, detailRequestIdRef.current) || saveInFlightRef.current) return;
        setError(apiError);
        setSession(null);
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto; bodyweightWeighInCurrent?: boolean };
      if (!isLatestSessionRequest(requestId, detailRequestIdRef.current) || saveInFlightRef.current) return;
      const ordered = body.session.exercises.slice().sort((a, b) => a.order - b.order);
      const urlIndex = parseExerciseSearchParam(searchParams.get("exercise"), ordered.length);
      setSession(body.session);
      setBodyweightWeighInCurrent(body.bodyweightWeighInCurrent !== false);
      setFocusedExerciseId((current) => resolveFocusedExerciseId(
        ordered,
        current ?? ordered[urlIndex]?.id ?? null,
      ));
    } catch {
      if (isLatestSessionRequest(requestId, detailRequestIdRef.current) && !saveInFlightRef.current) {
        setError(uk ? "Не вдалося завантажити сесію." : "Could not load the session.");
      }
    } finally {
      if (isLatestSessionRequest(requestId, detailRequestIdRef.current) && !saveInFlightRef.current) setLoading(false);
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
      setError(waitingSetMessage(uk));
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

  function clearSetForm() {
    setDraft(emptySetDraft());
    setEditingSetId(null);
    setAdditionalLoadDirtySetId(null);
  }

  /** The stored session after a write with an unknown outcome: null when it is gone, undefined when it cannot be read. */
  async function readAuthoritativeSessionAfterUnknownWrite(): Promise<StrengthSessionDto | null | undefined> {
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" }, SESSION_RECONCILIATION_TIMEOUT_MS);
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

  /** The server refused or lost this creation: the draft stays, and "Create again" sends it as a new request. */
  async function keepDraftForNewIntent(
    operation: StoredSetCreateOperation,
    terminalReason: "not-committed" | "tombstoned",
    message: string,
  ): Promise<void> {
    const canonical = await persistTerminalCreateOperation({ ...operation, terminalState: "new-intent-required", terminalReason });
    setError(canonical && canonical.operationId !== operation.operationId ? messages.replacedElsewhere : message);
  }

  async function readSetCreateResult(operation: StoredSetCreateOperation): Promise<StrengthSetDto | "TOMBSTONED" | "REJECTED" | null> {
    let digest: string;
    try {
      digest = await setCreatePayloadDigest(operation);
    } catch {
      return null;
    }
    for (const delayMs of SET_CREATE_RESULT_RETRY_DELAYS_MS) {
      if (delayMs > 0) await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      try {
        const response = await fetchWithTrainingTimeout(
          `/api/v1/training/set-create-operations/${operation.operationId}?digest=${digest}`,
          { cache: "no-store" },
          SESSION_RECONCILIATION_TIMEOUT_MS,
        );
        if (response.status === 404 || response.status === 202) continue;
        if (response.status === 410) {
          await keepDraftForNewIntent(operation, "tombstoned", messages.deletedLater);
          return "TOMBSTONED";
        }
        if (response.status === 409) {
          const body = await response.json().catch(() => null) as { state?: string; error?: string } | null;
          if (body?.state === "REJECTED") {
            await keepDraftForNewIntent(operation, "not-committed", messages.notStored);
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
              || !setMatchesPayload(body.set, operation.payload)) return null;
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
    clearSetForm();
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
      setError(waitingSetMessage(uk));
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
    } else if (completedPlannedExercise && lastExercise) {
      finishOffer.offerOnce();
    }
  }

  async function retryPendingSetCreate() {
    if (!pendingCreateOperation || busy || saveInFlightRef.current) return;
    if (pendingCreateOperation.replacementOperationId || pendingCreateOperation.terminalState === "replaced") {
      await refreshPendingCreateOperations();
      setError(messages.changedElsewhere);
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
            setError(messages.changedElsewhere);
            return;
          }
          operation = selected;
        } catch {
          setCreateRecoveryReady(false);
          setError(messages.draftNotUpdated);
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
          await readAuthoritativeSessionAfterUnknownWrite();
          await keepDraftForNewIntent(operation, "not-committed", messages.resistanceChanged);
          return;
        }
        setPendingCreateOperation(operation);
        setDraft(operation.draft as ReturnType<typeof emptySetDraft>);
        setError(messages.conflict);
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
        setError(waitingSetMessage(uk));
      }
    } finally {
      setBusy(false);
      saveInFlightRef.current = false;
    }
  }

  useResendWhenOnline(
    pendingCreateOperation && !pendingCreateOperation.terminalState ? pendingCreateOperation.operationId : null,
    () => void retryPendingSetCreate(),
  );

  function goToNeighbor(delta: -1 | 1) {
    const nextId = neighborExerciseId(exercises, focusedExerciseId, delta);
    if (nextId == null) return;
    setFocusedExerciseId(nextId);
    clearSetForm();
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
    if (!session || session.status === SESSION_STATUS.ACTIVE || !watchEnabled) return;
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
  }, [session, sessionId, watchEnabled]);

  async function saveSet() {
    if (!session || !current || saveInFlightRef.current) return;
    if (!createRecoveryReady || pendingCreateOperation) {
      setError(uk
        ? "Попередній підхід ще не записано. Зачекайте або натисніть «Перевірити стан»."
        : "The previous set is not recorded yet. Wait or choose “Check status”.");
      return;
    }
    const editingSet = current.sets.find((set) => set.id === editingSetId) ?? null;
    const checked = buildSetDraftPayload({
      exercise: current,
      editingSet,
      draft,
      additionalLoadTouched: additionalLoadDirtySetId === editingSetId,
      clearOtherLoads: true,
      uk,
    });
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    const payload = checked.payload;
    const adding = editingSetId === null;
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
            if (createConflictCode === "training_concurrent_mutation") {
              await readAuthoritativeSessionAfterUnknownWrite();
              await keepDraftForNewIntent(createOperation, "not-committed", messages.resistanceChanged);
              return;
            }
            setPendingCreateOperation(createOperation);
            setDraft(createOperation.draft as ReturnType<typeof emptySetDraft>);
            setError(messages.conflict);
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
          setError(waitingSetMessage(uk));
          return;
        }
        if (response.status === 409 || response.status >= 500) {
          const fresh = await readAuthoritativeSessionAfterUnknownWrite();
          if (editStored(fresh, current.id, editingSet, payload)) {
            clearSetForm();
            return;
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
          sets: exercise.sets.map((set) => set.id === body.set.id ? body.set : set),
        }),
      } : previous);
      clearSetForm();
    } catch {
      const fresh = await readAuthoritativeSessionAfterUnknownWrite();
      if (editStored(fresh, current.id, editingSet, payload)) {
        clearSetForm();
        return;
      }
      // Otherwise keep the draft and never repeat the mutation automatically.
      if (createOperation) {
        const saved = await readSetCreateResult(createOperation);
        if (saved === "TOMBSTONED" || saved === "REJECTED") return;
        if (saved) {
          await applyCreatedSet(createOperation, saved);
          return;
        }
        setPendingCreateOperation(createOperation);
        setDraft(createOperation.draft as ReturnType<typeof emptySetDraft>);
        setError(waitingSetMessage(uk));
        return;
      }
      setError(uk
        ? "Не вдалося підтвердити збереження підходу. Перевірте сесію перед повторною спробою."
        : "Could not confirm the set save. Check the session before trying again.");
    } finally {
      setBusy(false);
      saveInFlightRef.current = false;
    }
  }

  async function addCatalogExercise() {
    if (!session || picker.selectedId === null) return;
    setBusy(true);
    setError(null);
    try {
      const beforeIds = new Set(session.exercises.map((exercise) => exercise.id));
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}/exercises`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          catalogId: picker.selectedId,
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
      picker.close();
      picker.select(null);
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
    setAdditionalLoadDirtySetId(null);
    setEditingSetId(set.id);
    setDraft(draftOfStoredSet(set));
  }

  async function finishSession(skipConfirm = false) {
    if (!session || finishInFlightRef.current || !session.exercises.some((exercise) => exercise.sets.length > 0)) return;
    if (!skipConfirm) {
      finishOffer.offer();
      return;
    }
    finishInFlightRef.current = true;
    finishOffer.close();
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
      const detail = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${session.id}`, { cache: "no-store" }, SESSION_RECONCILIATION_TIMEOUT_MS);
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

  /** After a cancel with an unknown outcome: the session is gone or already cancelled. */
  async function sessionLeftActive(): Promise<boolean> {
    const stored = await readAuthoritativeSessionAfterUnknownWrite();
    return stored === null || stored?.status === SESSION_STATUS.CANCELLED;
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
        if (response.status >= 500 && await sessionLeftActive()) {
          router.push(returnHref);
          return;
        }
        setError(await readApiError(response, uk));
        return;
      }
      router.push(returnHref);
    } catch {
      if (await sessionLeftActive()) {
        router.push(returnHref);
        return;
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
        if ((response.status >= 500 || response.status === 404) && await readAuthoritativeSessionAfterUnknownWrite() === null) {
          router.push(returnHref);
          return;
        }
        setError(await readApiError(response, uk));
        return;
      }
      router.push(returnHref);
    } catch {
      if (await readAuthoritativeSessionAfterUnknownWrite() === null) router.push(returnHref);
      else setError(uk ? "Не вдалося підтвердити видалення скасованого тренування." : "Could not confirm the cancelled workout deletion.");
    } finally {
      setBusy(false);
    }
  }

  async function matchWorkout(input: SessionMatchInput) {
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
      await readAuthoritativeSessionAfterUnknownWrite();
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

  const pickerDialog = picker.open && (
    <ExercisePicker
      open
      exercises={picker.catalog}
      uk={uk}
      selectedId={picker.selectedId}
      loading={picker.catalog.length === 0 && !picker.error}
      busy={busy}
      error={picker.error}
      onSelect={(exercise) => picker.select(exercise.id)}
      onConfirm={() => void addCatalogExercise()}
      onClose={picker.close}
      onRetry={picker.retry}
      confirmLabel={uk ? "Додати вправу" : "Add exercise"}
    />
  );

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
        <TrainingSubpageNav uk={uk} />
        {error && <div className={styles.errorBanner} role="alert">{error}</div>}
        <Link className={styles.linkLike} href={returnHref}>{uk ? "До тренувань" : "Back to training"}</Link>
      </main>
    );
  }

  if (session.status === SESSION_STATUS.ACTIVE && !current) {
    return (
      <EmptyLiveSessionView
        title={trainingSessionTitle(session.programName, uk)}
        hasLoggedSet={hasLoggedSet}
        busy={busy}
        error={error}
        uk={uk}
        returnHref={returnHref}
        pickerDialog={pickerDialog}
        onAddExercise={picker.show}
        onFinish={() => void finishSession()}
        onCancel={() => void cancelSession()}
      />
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
        inertBackground={picker.open || finishOffer.open}
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen((value) => !value)}
        onCloseMenu={() => setMenuOpen(false)}
        menuContent={(
          <div className={styles.editMenuList}>
            <Link
              className={styles.editMenuItem}
              href={`/training/sessions/${session.id}/plan?returnTo=${encodeURIComponent(sessionContextHref)}`}
              onClick={() => setMenuOpen(false)}
            >
              {uk ? "Редагування" : "Edit workout"}
            </Link>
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
            <Link
              className={styles.workoutDesktopActionBtn}
              href={`/training/sessions/${session.id}/plan?returnTo=${encodeURIComponent(sessionContextHref)}`}
            >
              {uk ? "Редагування" : "Edit workout"}
            </Link>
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
          clearSetForm();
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
          {pickerDialog}
          {finishOffer.open && (
            <FinishOfferDialog
              completion={completion}
              busy={busy}
              uk={uk}
              keepTrainingRef={finishOffer.keepTrainingRef}
              onKeepTraining={finishOffer.close}
              onFinish={() => void finishSession(true)}
            />
          )}
          </>
        )}
      />
    );
  }

  return (
    <CompletedSessionView
      session={session}
      exercises={exercises}
      completion={completion}
      candidates={candidates}
      watchEnabled={watchEnabled}
      bodyweightHidden={!bodyweightWeighInCurrent}
      busy={busy}
      error={error}
      energyReadError={energyReadError}
      accountingError={accountingError}
      refreshingAccounting={refreshingAccounting}
      uk={uk}
      intlLocale={intlLocale}
      returnHref={returnHref}
      editHref={`/training/sessions/${session.id}/edit?exercise=${exerciseIndex + 1}&returnTo=${encodeURIComponent(sessionContextHref)}`}
      onRetryEnergyRead={() => { void load(true).then(() => setEnergyReadAttempt((value) => value + 1)); }}
      onMatch={(input) => void matchWorkout(input)}
      onDelete={() => void deleteCancelledSession()}
      onAccounting={(mode) => void runAccountingAction(mode)}
    />
  );
}
