"use client";

import { confirmExerciseRemoval } from "@/app/training/exercise-removal-confirm";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import { ExercisePicker } from "../../../exercise-picker";
import { ENTRY_MODE, SESSION_STATUS } from "@/modules/training/training.constants";
import type {
  ExerciseCatalogDto,
  StrengthSessionDto,
  StrengthSessionExerciseDto,
  StrengthSetDto,
} from "@/modules/training/training.types";
import {
  exerciseSearchValue,
  indexOfExerciseId,
  neighborExerciseId,
  parseExerciseSearchParam,
  resolveFocusedExerciseId,
} from "../../../exercise-pager";
import { readApiError, trainingSessionTitle } from "../../../training-labels";
import {
  emptySetDraft,
  TrainingExerciseWorkspace,
  type SetDraft,
} from "../../../training-exercise-workspace";
import { safeTrainingReturnHref } from "../../../training-url-state";
import styles from "../../../training.module.css";
import {
  listSetCreateOperations,
  removeSetCreateOperation,
  storeSetCreateOperation,
  replaceSetCreateOperation,
  markSetCreateOperationTerminal,
  type StoredSetCreateOperation,
} from "../../../set-create-operation-store";
import { readTrainingErrorCode, setCreatePayloadDigest, setMatchesPayload, stableJson } from "../../../set-create-request";
import { buildSetDraftPayload, draftOfStoredSet } from "../../../set-draft-payload";
import { setSaveMessages } from "../../../set-save-messages";
import { fetchWithTrainingTimeout } from "../session-request-lifecycle";
import { useResendWhenOnline, waitingSetMessage } from "../../../use-resend-when-online";

type MenuPanel = "closed" | "root" | "add";

type PendingSetVerification =
  | { kind: "create"; operationId: string; exerciseId: number; payload: Record<string, unknown>; draft: SetDraft; createdAt: number; terminalState?: "new-intent-required"; terminalReason?: "not-committed" | "tombstoned" }
  | { kind: "update"; exerciseId: number; setId: number; original: StrengthSetDto; payload: Record<string, unknown>; draft: SetDraft }
  | { kind: "delete"; exerciseId: number; setId: number };

type PendingCreate = Extract<PendingSetVerification, { kind: "create" }>;

function pendingCreateAction(operation: StoredSetCreateOperation): PendingCreate {
  return {
    kind: "create",
    operationId: operation.operationId,
    exerciseId: operation.exerciseId,
    payload: operation.payload,
    draft: operation.draft as SetDraft,
    createdAt: operation.createdAt,
    terminalState: operation.terminalState === "new-intent-required" ? operation.terminalState : undefined,
    terminalReason: operation.terminalReason,
  };
}

export function SessionEditClient({ sessionId }: { sessionId: number }) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const messages = setSaveMessages(uk);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const requestedReturnHref = searchParams.get("returnTo");
  const [session, setSession] = useState<StrengthSessionDto | null>(null);
  const [catalog, setCatalog] = useState<ExerciseCatalogDto[]>([]);
  const [focusedExerciseId, setFocusedExerciseId] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuPanel>("closed");
  const [addCatalogId, setAddCatalogId] = useState<number | "">("");
  const [draft, setDraft] = useState(emptySetDraft());
  const [editingSet, setEditingSet] = useState<StrengthSetDto | null>(null);
  const [additionalLoadDirtySetId, setAdditionalLoadDirtySetId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSetVerification, setPendingSetVerification] = useState<PendingSetVerification | null>(null);
  const [draftStorageAvailable, setDraftStorageAvailable] = useState(false);
  const saveSetInFlightRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [setMutationRevision, setSetMutationRevision] = useState(0);
  const sessionActionsBlocked = busy || pendingSetVerification !== null;

  async function persistTerminalCreateOperation(
    operation: StoredSetCreateOperation,
  ): Promise<StoredSetCreateOperation | null> {
    if (operation.terminalState !== "new-intent-required") return null;
    try {
      const canonical = await markSetCreateOperationTerminal(operation);
      if (!canonical) throw new Error("The saved set operation is missing.");
      setPendingSetVerification(pendingCreateAction(canonical));
      setDraft(canonical.draft as SetDraft);
      return canonical;
    } catch {
      setDraftStorageAvailable(false);
      setPendingSetVerification(pendingCreateAction(operation));
      setDraft(operation.draft as SetDraft);
      return null;
    }
  }

  /** The server refused or lost this creation: the draft stays, and "Create again" sends it as a new request. */
  async function keepDraftForNewIntent(
    action: PendingCreate,
    terminalReason: "not-committed" | "tombstoned",
    message: string,
  ): Promise<"kept" | "replaced-elsewhere"> {
    const canonical = await persistTerminalCreateOperation({
      operationId: action.operationId,
      sessionId,
      exerciseId: action.exerciseId,
      payload: action.payload,
      draft: action.draft,
      createdAt: action.createdAt,
      terminalState: "new-intent-required",
      terminalReason,
    });
    const replaced = canonical !== null && canonical.operationId !== action.operationId;
    setError(replaced ? messages.replacedElsewhere : message);
    return replaced ? "replaced-elsewhere" : "kept";
  }

  const applySession = useCallback((next: StrengthSessionDto, preferId: number | null = focusedExerciseId) => {
    const ordered = next.exercises.slice().sort((a, b) => a.order - b.order);
    const urlIndex = parseExerciseSearchParam(searchParams.get("exercise"), ordered.length);
    const nextFocus = resolveFocusedExerciseId(
      ordered,
      preferId ?? ordered[urlIndex]?.id ?? null,
    );
    setSession(next);
    setFocusedExerciseId(nextFocus);
    setEditingSet(null);
    setAdditionalLoadDirtySetId(null);
    setDraft(emptySetDraft());
  }, [focusedExerciseId, searchParams, setSession, setFocusedExerciseId, setEditingSet, setAdditionalLoadDirtySetId, setDraft]);

  const load = useCallback(async () => {
    let pendingCreate: PendingSetVerification | null = null;
    try {
      const operations = await listSetCreateOperations(sessionId);
      setDraftStorageAvailable(true);
      const earliest = operations.sort((a, b) => a.createdAt - b.createdAt)[0];
      if (earliest) pendingCreate = pendingCreateAction(earliest);
    } catch {
      setDraftStorageAvailable(false);
      setError(uk
        ? "Не вдалося відкрити локальне сховище чернеток. Створення підходу заблоковано."
        : "Could not open local draft storage. Set creation is disabled.");
    }
    if (pendingCreate) setPendingSetVerification(pendingCreate);
    try {
      const [sessionRes, catalogRes] = await Promise.all([
        fetch(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" }),
        fetch("/api/v1/training/exercises", { cache: "no-store" }),
      ]);
      if (!sessionRes.ok) {
        setError(await readApiError(sessionRes, uk));
        setSession(null);
        return;
      }
      const sessionBody = await sessionRes.json() as { session: StrengthSessionDto };
      const catalogBody = catalogRes.ok
        ? await catalogRes.json() as { exercises: ExerciseCatalogDto[] }
        : { exercises: [] };
      setCatalog(catalogBody.exercises);
      applySession(sessionBody.session, pendingCreate?.exerciseId ?? focusedExerciseId);
      if (pendingCreate) {
        setPendingSetVerification(pendingCreate);
        setDraft(pendingCreate.draft);
        setFocusedExerciseId(pendingCreate.exerciseId);
        setError(waitingSetMessage(uk));
      } else if (draftStorageAvailable) setError(null);
    } catch {
      setError(uk ? "Не вдалося завантажити редактор." : "Could not load the editor.");
    } finally {
      setLoading(false);
    }
  }, [applySession, draftStorageAvailable, focusedExerciseId, sessionId, uk, setError, setSession, setCatalog, setLoading]);

  useEffect(() => {
    let cancelled = false;
    void listSetCreateOperations(sessionId).then((operations) => {
      setDraftStorageAvailable(true);
      const latest = operations.sort((a, b) => b.createdAt - a.createdAt)[0];
      if (cancelled || !latest) return;
      setPendingSetVerification(pendingCreateAction(latest));
      setError(waitingSetMessage(uk));
    }).catch(() => {
      if (cancelled) return;
      setDraftStorageAvailable(false);
      setError(uk
        ? "Не вдалося відкрити локальне сховище чернеток. Створення підходу заблоковано."
        : "Could not open local draft storage. Set creation is disabled.");
    });
    return () => { cancelled = true; };
  }, [sessionId, uk]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const exercises = useMemo(
    () => (session?.exercises ?? []).slice().sort((a, b) => a.order - b.order),
    [session],
  );
  const exerciseIndex = indexOfExerciseId(exercises, focusedExerciseId);
  const current = exercises.find((exercise) => exercise.id === focusedExerciseId) ?? exercises[0] ?? null;
  const previousExercise = exerciseIndex > 0 ? exercises[exerciseIndex - 1] ?? null : null;
  const nextExercise = exerciseIndex < exercises.length - 1 ? exercises[exerciseIndex + 1] ?? null : null;
  const backfillHref = session
    ? `/training/backfill?refresh=${session.revision}-${encodeURIComponent(session.updatedAt)}-${setMutationRevision}`
    : "/training/backfill";
  const returnHref = safeTrainingReturnHref(requestedReturnHref, backfillHref);
  const sessionDetailHref = session
    ? `/training/sessions/${session.id}?exercise=${exerciseIndex + 1}&returnTo=${encodeURIComponent(returnHref)}`
    : "/training";

  function goToNeighbor(delta: -1 | 1) {
    if (busy || pendingSetVerification) return;
    const nextId = neighborExerciseId(exercises, focusedExerciseId, delta);
    if (nextId == null) return;
    setFocusedExerciseId(nextId);
    setEditingSet(null);
    setAdditionalLoadDirtySetId(null);
    setMenu("closed");
    setError(null);
    setDraft(emptySetDraft());
  }

  useEffect(() => {
    if (!session || exercises.length === 0) return;
    const next = exerciseSearchValue(exerciseIndex);
    if (searchParams.get("exercise") === next) return;
    const query = new URLSearchParams(searchParams.toString());
    query.set("exercise", next);
    router.replace(`${pathname}?${query.toString()}`, { scroll: false });
  }, [exerciseIndex, exercises.length, pathname, router, searchParams, session]);

  async function mutate(path: string, init: RequestInit): Promise<StrengthSessionDto | null> {
    if (sessionActionsBlocked) return null;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(path, {
        ...init,
        headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      });
      if (!response.ok) {
        if (response.status >= 500) {
          const current = await readAuthoritativeSessionAfterUnknownWrite();
          setError(current
            ? (uk
              ? "Не вдалося підтвердити зміну. Поточну сесію оновлено; перевірте її перед повтором."
              : "Could not confirm the change. The latest session is loaded; check it before trying again.")
            : (uk ? "Не вдалося підтвердити результат зміни." : "Could not confirm the mutation outcome."));
          return null;
        }
        setError(await readApiError(response, uk));
        return null;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      applySession(body.session, focusedExerciseId);
      return body.session;
    } catch {
      const current = await readAuthoritativeSessionAfterUnknownWrite();
      setError(current
        ? (uk
          ? "Не вдалося підтвердити зміну. Поточну сесію оновлено; перевірте її перед повтором."
          : "Could not confirm the change. The latest session is loaded; check it before trying again.")
        : (uk ? "Не вдалося підтвердити результат зміни." : "Could not confirm the mutation outcome."));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function readAuthoritativeSessionAfterUnknownWrite(): Promise<StrengthSessionDto | null | undefined> {
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" }, 2_000);
      if (response.status === 404) return null;
      if (!response.ok) return undefined;
      const body = await response.json() as { session: StrengthSessionDto };
      applySession(body.session, focusedExerciseId);
      return body.session;
    } catch {
      return undefined;
    }
  }

  async function deleteDiary(question?: string) {
    if (sessionActionsBlocked) return;
    const ok = window.confirm(
      question ?? (uk
        ? "Видалити запис щоденника? Тренування з годинника залишиться без змін."
        : "Delete this diary entry? The watch workout will stay unchanged."),
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}`, { method: "DELETE" });
      if (!response.ok) {
        if (response.status >= 500 || response.status === 404) {
          const current = await readAuthoritativeSessionAfterUnknownWrite();
          if (current === null) {
            router.push(`/training/backfill?refresh=${Date.now()}`);
            return;
          }
        }
        setError(await readApiError(response, uk));
        return;
      }
      router.push(`/training/backfill?refresh=${Date.now()}`);
    } catch {
      const current = await readAuthoritativeSessionAfterUnknownWrite();
      if (current === null) router.push(`/training/backfill?refresh=${Date.now()}`);
      else setError(uk ? "Не вдалося підтвердити видалення запису." : "Could not confirm the diary deletion.");
    } finally {
      setBusy(false);
    }
  }

  async function addExercise() {
    if (sessionActionsBlocked) return;
    if (typeof addCatalogId !== "number") return;
    const next = await mutate(`/api/v1/training/sessions/${sessionId}/exercises`, {
      method: "POST",
      body: JSON.stringify({
        catalogId: addCatalogId,
        // Only a free workout gets exercises here, and it carries no planned set count.
        plannedSets: 0,
      }),
    });
    if (next) {
      const ordered = next.exercises.slice().sort((a, b) => a.order - b.order);
      const created = ordered[ordered.length - 1];
      if (created) {
        setFocusedExerciseId(created.id);
        setDraft(emptySetDraft());
      }
      setAddCatalogId("");
      setMenu("closed");
    }
  }

  async function removeExercise(exercise: StrengthSessionExerciseDto) {
    if (sessionActionsBlocked || !confirmExerciseRemoval(exercise, uk)) return;
    if (exercise.sets.length > 0) {
      if (session?.programId === null || exercise.plannedSets <= exercise.sets.length) {
        setError(uk
          ? "Записані підходи залишаються в історії. Для вільного тренування немає запланованих підходів, які можна пропустити."
          : "Recorded sets stay in history. This free workout has no planned sets to skip.");
        return;
      }
      const next = await mutate(`/api/v1/training/sessions/${sessionId}/exercises/${exercise.id}`, {
        method: "PATCH",
        body: JSON.stringify({ plannedSets: exercise.sets.length }),
      });
      if (next) setMenu("closed");
      return;
    }
    const next = await mutate(`/api/v1/training/sessions/${sessionId}/exercises/${exercise.id}`, {
      method: "DELETE",
      body: JSON.stringify({ confirm: false }),
    });
    if (next) setMenu("closed");
    else {
      const current = await readAuthoritativeSessionAfterUnknownWrite();
      if (current && !current.exercises.some((item) => item.id === exercise.id)) {
        setMenu("closed");
        setError(null);
      }
    }
  }

  async function readCurrentSession(): Promise<StrengthSessionDto> {
    const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" }, 2_000);
    if (!response.ok) throw new Error("Could not verify the saved session.");
    const body = await response.json() as { session?: StrengthSessionDto };
    if (!body.session || body.session.id !== sessionId) throw new Error("The session verification response was invalid.");
    return body.session;
  }

  function observePersistedMutation(action: PendingSetVerification): () => void {
    // A set create is resolved only by its server operation ID. Matching a
    // row in a stale tab snapshot would attribute another tab's set to this intent.
    if (action.kind === "create") return () => undefined;
    if (session?.status !== SESSION_STATUS.COMPLETED) return () => undefined;
    let cancelled = false;
    void (async () => {
      for (const delayMs of [180, 420, 900]) {
        await new Promise((resolve) => window.setTimeout(resolve, delayMs));
        if (cancelled) return;
        let fresh: StrengthSessionDto;
        try {
          fresh = await readCurrentSession();
        } catch {
          continue;
        }
        if (cancelled) return;
        const exercise = fresh.exercises.find((candidate) => candidate.id === action.exerciseId);
        let committed = false;
        if (action.kind === "update") {
          const saved = exercise?.sets.find((set) => set.id === action.setId);
          committed = saved !== undefined
            && stableJson(saved) !== stableJson(action.original)
            && setMatchesPayload(saved, action.payload);
        } else {
          committed = !exercise?.sets.some((set) => set.id === action.setId);
        }
        if (!committed) continue;
        setSession(fresh);
        setSetMutationRevision((revision) => revision + 1);
        const verb = action.kind === "delete"
          ? (uk ? "Підхід видалено." : "Set deleted.")
          : (uk ? "Підхід збережено." : "Set saved.");
        setNotice(verb);
        if (action.kind === "update") {
          setDraft(emptySetDraft());
          setEditingSet(null);
          setAdditionalLoadDirtySetId(null);
        }
        return;
      }
    })();
    return () => { cancelled = true; };
  }

  function showMutationNotice(action: "saved" | "deleted" | "present" = "saved") {
    const verb = action === "deleted"
      ? (uk ? "Підхід видалено" : "Set deleted")
      : action === "present"
        ? (uk ? "Підхід уже є в історії" : "The set is already present")
        : (uk ? "Підхід збережено" : "Set saved");
    setNotice(`${verb}.`);
  }

  async function recoverNextStoredCreate(): Promise<PendingSetVerification | null> {
    try {
      const operations = await listSetCreateOperations(sessionId);
      const earliest = operations.sort((a, b) => a.createdAt - b.createdAt)[0];
      const next = earliest ? pendingCreateAction(earliest) : null;
      setDraftStorageAvailable(true);
      setPendingSetVerification(next);
      if (next) {
        setDraft(next.draft);
        setError(waitingSetMessage(uk));
      }
      return next;
    } catch {
      setDraftStorageAvailable(false);
      setError(uk
        ? "Не вдалося оновити локальне сховище. Створення підходів заблоковано."
        : "Could not update local recovery storage. Further set creates are disabled.");
      return null;
    }
  }

  async function reconcileSetMutation(
    action: PendingSetVerification,
    _publicationStatus?: string,
    requestSucceeded = false,
  ): Promise<"satisfied" | "not-committed" | "unknown" | "new-intent-required"> {
    if (action.kind === "create") {
      let response: Response | null = null;
      let digest: string;
      try {
        digest = await setCreatePayloadDigest({ sessionId, exerciseId: action.exerciseId, payload: action.payload });
      } catch {
        setPendingSetVerification(action);
        setDraft(action.draft);
        return "unknown";
      }
      for (const delayMs of [0, 100, 250]) {
        if (delayMs > 0) await new Promise((resolve) => window.setTimeout(resolve, delayMs));
        try {
          const candidate = await fetchWithTrainingTimeout(
            `/api/v1/training/set-create-operations/${action.operationId}?digest=${digest}`,
            { cache: "no-store" },
            2_000,
          );
          if (candidate.status === 404 || candidate.status === 202) continue;
          response = candidate;
          break;
        } catch {
          // A transport error and NOT_FOUND both leave the transaction outcome unknown.
        }
      }
      if (!response) {
        setPendingSetVerification(action);
        setDraft(action.draft);
        setError(waitingSetMessage(uk));
        return "unknown";
      }
      if (response.status === 409) {
        const body = await response.json().catch(() => null) as { state?: string; error?: string } | null;
        if (body?.state === "REJECTED") {
          return await keepDraftForNewIntent(action, "not-committed", messages.notStored) === "kept" ? "new-intent-required" : "unknown";
        }
        setPendingSetVerification(action);
        setDraft(action.draft);
        setError(uk
          ? "Ідентифікатор операції належить іншому запиту. Чернетку збережено; результат не зараховано."
          : "This operation ID belongs to a different request. Your draft is saved and was not marked successful.");
        return "unknown";
      }
      if (response.status === 410) {
        return await keepDraftForNewIntent(action, "tombstoned", messages.deletedLater) === "kept" ? "new-intent-required" : "unknown";
      }
      if (response.status === 404 || response.status === 202 || !response.ok) {
        setPendingSetVerification(action);
        setDraft(action.draft);
        setError(waitingSetMessage(uk));
        return "unknown";
      }
      const body = await response.json() as { state?: string; set?: StrengthSetDto };
      if (body.state !== "COMMITTED" || !body.set) {
        setPendingSetVerification(action);
        return "unknown";
      }
      // Status lookup is operation-ID-only. A mismatched canonical payload can
      // belong to another intent that reused the key; preserve this draft.
      if (body.set.sessionExerciseId !== action.exerciseId
          || !setMatchesPayload(body.set, action.payload, true)) {
        setPendingSetVerification(action);
        setDraft(action.draft);
        setError(uk
          ? "Ідентифікатор операції пов’язаний з іншим підходом. Чернетку збережено; перевірте її перед продовженням."
          : "This operation ID belongs to a different set. Your draft is saved; verify it before continuing.");
        return "unknown";
      }
      const fresh = await readCurrentSession().catch(() => session);
      if (fresh) {
        const next: StrengthSessionDto = {
          ...fresh,
          exercises: fresh.exercises.map((exercise) => exercise.id === action.exerciseId
            ? { ...exercise, sets: [...exercise.sets.filter((set) => set.id !== body.set!.id), body.set!] }
            : exercise),
        };
        applySession(next, action.exerciseId);
      }
      await removeSetCreateOperation(action.operationId);
      setSetMutationRevision((revision) => revision + 1);
      const nextPending = await recoverNextStoredCreate();
      if (!nextPending) setDraft(emptySetDraft());
      if (!nextPending) setError(null);
      showMutationNotice(requestSucceeded ? "saved" : "present");
      return "satisfied";
    }
    let fresh: StrengthSessionDto;
    try {
      fresh = await readCurrentSession();
    } catch {
      setNotice(null);
      if (action.kind === "update") {
        setEditingSet(action.original);
        setDraft(action.draft);
      }
      setPendingSetVerification(action);
      setError(uk
        ? "Не вдалося підтвердити збереження. Перевірте стан перед повторною спробою."
        : "Could not confirm the save. Check its status before trying again.");
      return "unknown";
    }

    setSession(fresh);
    const exercise = fresh.exercises.find((candidate) => candidate.id === action.exerciseId);
    let outcome: "satisfied" | "not-committed" | "unknown" = "unknown";
    const saved = exercise?.sets.find((set) => set.id === action.setId);
    if (action.kind === "update") {
      if (saved && setMatchesPayload(saved, action.payload)) {
        outcome = "satisfied";
      } else if (saved && stableJson(saved) === stableJson(action.original)) {
        outcome = "not-committed";
      }
    } else if (!saved) {
      outcome = "satisfied";
    } else {
      outcome = "not-committed";
    }

    if (outcome === "satisfied") {
      setSetMutationRevision((revision) => revision + 1);
      applySession(fresh, action.exerciseId);
      const nextPending = await recoverNextStoredCreate();
      if (!nextPending) setError(null);
      showMutationNotice(action.kind === "delete" ? "deleted" : "saved");
      return outcome;
    }
    if (outcome === "not-committed") {
      setPendingSetVerification(null);
      if (action.kind === "update") {
        setEditingSet(action.original);
        setDraft(action.draft);
      }
      setNotice(null);
      return outcome;
    }
    if (action.kind === "update") {
      // Keep submitted values available if another writer changed this row
      // after an early read observed our update.
      setEditingSet(action.original);
      setDraft(action.draft);
    }
    setPendingSetVerification(action);
    setError(uk
      ? "Стан підходу змінився паралельно або результат невідомий. Перевірте стан перед повторною спробою."
      : "The set changed concurrently or its outcome is unknown. Check its status before trying again.");
    return outcome;
  }

  async function submitNewIntentFromTerminalCreate(
    operation: PendingCreate,
  ): Promise<void> {
    if (saveSetInFlightRef.current) return;
    saveSetInFlightRef.current = true;
    setBusy(true);
    const replacement: StoredSetCreateOperation = {
      operationId: crypto.randomUUID(),
      sessionId,
      exerciseId: operation.exerciseId,
      payload: operation.payload,
      draft: operation.draft,
      createdAt: Date.now(),
    };
    try {
      const selected = await replaceSetCreateOperation(operation.operationId, replacement);
      if (!selected) throw new Error("The terminal intent changed before replacement.");
      if (selected.operationId !== replacement.operationId
          || selected.replacementOperationId
          || selected.terminalState === "replaced") {
        setPendingSetVerification(pendingCreateAction(selected));
        setDraft(selected.draft as SetDraft);
        setError(messages.changedElsewhere);
        saveSetInFlightRef.current = false;
        setBusy(false);
        return;
      }
      replacement.operationId = selected.operationId;
      replacement.payload = selected.payload;
      replacement.draft = selected.draft;
      replacement.createdAt = selected.createdAt;
      replacement.terminalState = selected.terminalState;
      replacement.terminalReason = selected.terminalReason;
    } catch {
      setError(messages.draftNotUpdated);
      saveSetInFlightRef.current = false;
      setBusy(false);
      return;
    }
    if (replacement.terminalState === "new-intent-required") {
      setPendingSetVerification(pendingCreateAction(replacement));
      setDraft(replacement.draft as SetDraft);
      setError(uk
        ? "Інший запит уже створив нову чернетку. Перевірте її стан перед повторенням."
        : "Another tab already replaced this draft. Review its state before trying again.");
      saveSetInFlightRef.current = false;
      setBusy(false);
      return;
    }
    const nextAction = pendingCreateAction(replacement);
    setPendingSetVerification(nextAction);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}/exercises/${operation.exerciseId}/sets`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": replacement.operationId },
        body: JSON.stringify(replacement.payload),
      });
      if (!response.ok && response.status === 400) {
        await removeSetCreateOperation(replacement.operationId).catch(() => undefined);
        const next = await recoverNextStoredCreate();
        if (!next) setDraft(operation.draft);
        setError(await readApiError(response, uk));
        return;
      }
      if (!response.ok && response.status === 409
          && await readTrainingErrorCode(response) === "training_concurrent_mutation") {
        const authoritative = await readAuthoritativeSessionAfterUnknownWrite().catch(() => null);
        if (authoritative) applySession(authoritative, operation.exerciseId);
        await keepDraftForNewIntent(nextAction, "not-committed", uk
          ? "Опір вправи знову змінився до збереження. Сесію оновлено; чернетку збережено. Натисніть «Створити знову», щоб спробувати ще раз."
          : "The exercise resistance changed again before the set was saved. The session was refreshed and the draft kept. Choose “Create again” to try a new intent.");
        return;
      }
      const outcome = await reconcileSetMutation(nextAction, undefined, response.ok);
      if (outcome === "unknown") {
        setError(waitingSetMessage(uk));
      }
    } catch {
      const outcome = await reconcileSetMutation(nextAction);
      if (outcome === "unknown") {
        setError(waitingSetMessage(uk));
      }
    } finally {
      setBusy(false);
      saveSetInFlightRef.current = false;
    }
  }

  async function verifyPendingSetMutation() {
    if (!pendingSetVerification || busy) return;
    if (pendingSetVerification.kind === "create"
        && pendingSetVerification.terminalState === "new-intent-required") {
      await submitNewIntentFromTerminalCreate(pendingSetVerification);
      return;
    }
    setBusy(true);
    try {
      let status = await reconcileSetMutation(pendingSetVerification);
      if (status === "new-intent-required") return;
      if (status === "unknown" && pendingSetVerification.kind === "create") {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 8_000);
        let retryResponse: Response | null = null;
        try {
          retryResponse = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}/exercises/${pendingSetVerification.exerciseId}/sets`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "Idempotency-Key": pendingSetVerification.operationId,
            },
            body: JSON.stringify(pendingSetVerification.payload),
            signal: controller.signal,
          });
        } catch {
          // The same key serializes against an in-flight original; digest-bound reads resolve its result.
        } finally {
          window.clearTimeout(timeout);
        }
        if (retryResponse?.status === 409
            && await readTrainingErrorCode(retryResponse) === "training_concurrent_mutation") {
          const authoritative = await readAuthoritativeSessionAfterUnknownWrite().catch(() => null);
          if (authoritative) applySession(authoritative, pendingSetVerification.exerciseId);
          await keepDraftForNewIntent(pendingSetVerification, "not-committed", messages.resistanceChanged);
          return;
        }
        if (retryResponse?.status === 409) {
          setPendingSetVerification(pendingSetVerification);
          setDraft(pendingSetVerification.draft);
          setError(messages.conflict);
          return;
        }
        status = await reconcileSetMutation(pendingSetVerification);
      }
      if (status === "not-committed") {
        setError(uk ? "Зміни не збережено. Чернетку залишено для повторної спроби." : "The change was not saved. Your draft is ready to retry.");
      }
    } finally {
      setBusy(false);
    }
  }

  useResendWhenOnline(
    pendingSetVerification?.kind === "create" && !pendingSetVerification.terminalState ? pendingSetVerification.operationId : null,
    () => void verifyPendingSetMutation(),
  );

  async function saveSet() {
    if (!current || pendingSetVerification || busy || saveSetInFlightRef.current) return;
    if (editingSet === null && !draftStorageAvailable) {
      setError(uk
        ? "Чернетки ще не відновлені. Створення підходу заблоковано."
        : "Draft recovery is not ready. Set creation is disabled.");
      return;
    }
    const checked = buildSetDraftPayload({
      exercise: current,
      editingSet,
      draft,
      additionalLoadTouched: additionalLoadDirtySetId === editingSet?.id,
      clearOtherLoads: false,
      uk,
    });
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    const payload = checked.payload;
    saveSetInFlightRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    const operationId = editingSet === null ? crypto.randomUUID() : null;
    const createdAt = editingSet === null ? Date.now() : null;
    const action: PendingSetVerification = editingSet
      ? { kind: "update", exerciseId: current.id, setId: editingSet.id, original: editingSet, payload, draft: { ...draft } }
      : { kind: "create", operationId: operationId!, exerciseId: current.id, payload, draft: { ...draft }, createdAt: createdAt! };
    if (action.kind === "create") {
      try {
        await storeSetCreateOperation({
          operationId: action.operationId,
          sessionId,
          exerciseId: action.exerciseId,
          payload: action.payload,
          draft: action.draft,
          createdAt: action.createdAt,
        });
        setDraftStorageAvailable(true);
      } catch {
        saveSetInFlightRef.current = false;
        setBusy(false);
        setDraftStorageAvailable(false);
        setError(uk
          ? "Не вдалося безпечно зберегти стан запиту. Підхід не відправлено."
          : "Could not safely retain the operation and draft. The set was not sent.");
        return;
      }
    }
    const stopPersistedObserver = observePersistedMutation(action);
    try {
      const response = await (editingSet
        ? fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}/sets/${editingSet.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
        : fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}/exercises/${current.id}/sets`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(action.kind === "create" ? { "Idempotency-Key": action.operationId } : {}),
          },
          body: JSON.stringify(payload),
        }));
      stopPersistedObserver();
      if (!response.ok) {
        const errorCode = action.kind === "create" && response.status === 409
          ? await readTrainingErrorCode(response)
          : null;
        const apiError = await readApiError(response, uk);
        if (action.kind === "create" && response.status === 409) {
          if (errorCode === "training_concurrent_mutation") {
            const authoritative = await readAuthoritativeSessionAfterUnknownWrite().catch(() => null);
            if (authoritative) applySession(authoritative, action.exerciseId);
            await keepDraftForNewIntent(action, "not-committed", messages.resistanceChanged);
            return;
          }
          setPendingSetVerification(action);
          setDraft(action.draft);
          setError(messages.conflict);
          return;
        }
        if (action.kind === "create" && response.status === 400) {
          // Request/schema validation happens before the create transaction.
          await removeSetCreateOperation(action.operationId).catch(() => undefined);
          const next = await recoverNextStoredCreate();
          if (!next) setDraft(action.draft);
          setError(apiError);
          return;
        }
        const outcome = await reconcileSetMutation(action);
        if (outcome === "not-committed") setError(apiError);
        return;
      }
      const outcome = await reconcileSetMutation(action, undefined, true);
      if (outcome === "not-committed") {
        setError(uk
          ? "Сервер підтвердив запит, але не вдалося підтвердити збереження. Чернетку залишено."
          : "The server accepted the request, but the saved state could not be confirmed. Your draft was kept.");
      }
    } catch {
      stopPersistedObserver();
      const outcome = await reconcileSetMutation(action);
      if (outcome === "not-committed") {
        setError(uk ? "Не вдалося зберегти підхід." : "Could not save set.");
      }
    } finally {
      stopPersistedObserver();
      saveSetInFlightRef.current = false;
      setBusy(false);
    }
  }

  async function deleteSet(setId: number) {
    if (pendingSetVerification || !current || busy) return;
    if (session?.status === SESSION_STATUS.COMPLETED && exercises.flatMap((exercise) => exercise.sets).length === 1) {
      // A finished workout without a single set would stay in the diary as an empty record.
      await deleteDiary(uk
        ? "Це останній підхід. Без нього тренування порожнє, тому видалиться весь запис щоденника. Видалити?"
        : "This is the last set. Without it the workout is empty, so the whole diary entry will be deleted. Delete it?");
      return;
    }
    if (!window.confirm(uk ? "Видалити підхід?" : "Delete this set?")) return;
    const action: PendingSetVerification = { kind: "delete", exerciseId: current.id, setId };
    setBusy(true);
    setError(null);
    setNotice(null);
    const stopPersistedObserver = observePersistedMutation(action);
    try {
      const response = await fetchWithTrainingTimeout(`/api/v1/training/sessions/${sessionId}/sets/${setId}`, {
        method: "DELETE",
      });
      stopPersistedObserver();
      if (!response.ok) {
        const apiError = await readApiError(response, uk);
        const outcome = await reconcileSetMutation(action);
        if (outcome === "not-committed") setError(apiError);
        return;
      }
      const outcome = await reconcileSetMutation(action, undefined, true);
      if (outcome === "not-committed") {
        setError(uk ? "Підхід не видалено." : "The set was not deleted.");
      }
    } catch {
      stopPersistedObserver();
      const outcome = await reconcileSetMutation(action);
      if (outcome === "not-committed") {
        setError(uk ? "Не вдалося видалити підхід." : "Could not delete set.");
      }
    } finally {
      stopPersistedObserver();
      setBusy(false);
    }
  }

  if (sessionId < 1 || loading) {
    return (
      <main className={styles.workoutShell}>
        <p className={styles.cardMeta}>{uk ? "Завантаження…" : "Loading…"}</p>
      </main>
    );
  }

  if (!session) {
    return (
      <main className={styles.workoutShell}>
        {error && <div className={styles.errorBanner} role="alert">{error}</div>}
        <Link className={styles.liveBack} href="/training/backfill">{uk ? "← Назад" : "← Back"}</Link>
      </main>
    );
  }

  if (!current) {
    if (session.programId !== null) {
      return (
        <main className={styles.workoutShell}>
          {error && <div className={styles.errorBanner} role="alert">{error}</div>}
          <Link className={styles.liveBack} href={sessionDetailHref}>
            {uk ? "← До сесії" : "← Session details"}
          </Link>
        </main>
      );
    }
    return (
      <main className={`${styles.page} ${styles.sessionDetailPage} ${styles.workoutShell}`}>
        <div className={styles.navRow}><strong>BodyCast</strong><Link className={styles.linkLike} href={sessionDetailHref}>{uk ? "До сесії" : "Session details"}</Link></div>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>{uk ? "Редагування вільного тренування" : "Edit free workout"}</p>
            <h1>{trainingSessionTitle(session.programName, uk)}</h1>
          </div>
        </header>
        {error && <div className={styles.errorBanner} role="alert">{error}</div>}
        <section className={styles.panel}>
          <div className={styles.panelBody}>
            <div className={styles.editMenuForm}>
              <div className={styles.denseCardActions}>
                <button
                  type="button"
                  className={styles.liveSave}
                  disabled={sessionActionsBlocked}
                  onClick={() => {
                    setAddCatalogId("");
                    setMenu("add");
                  }}
                >
                  {uk ? "Додати вправу" : "Add exercise"}
                </button>
                <Link className={styles.liveSecondary} href={sessionDetailHref}>
                  {uk ? "Скасувати" : "Cancel"}
                </Link>
              </div>
            </div>
          </div>
        </section>
        {menu === "add" && (
          <ExercisePicker
            open
            exercises={catalog}
            uk={uk}
            selectedId={typeof addCatalogId === "number" ? addCatalogId : null}
            busy={sessionActionsBlocked}
            onSelect={(exercise) => setAddCatalogId(exercise.id)}
            onConfirm={() => void addExercise()}
            onClose={() => setMenu("closed")}
            confirmLabel={uk ? "Додати вправу" : "Add exercise"}
          />
        )}
      </main>
    );
  }

  const planEditHref = `/training/sessions/${session.id}/plan?returnTo=${encodeURIComponent(`/training/sessions/${session.id}/edit?exercise=${exerciseIndex + 1}&returnTo=${encodeURIComponent(returnHref)}`)}`;
  const menuContent = (
    <>
      {menu === "root" && (
        <div className={styles.editMenuList}>
          <Link
            className={styles.editMenuItem}
            href={planEditHref}
            onClick={() => setMenu("closed")}
          >
            {uk ? "Редагування" : "Edit workout"}
          </Link>
          <button
            type="button"
            className={styles.editMenuDanger}
            disabled={sessionActionsBlocked}
            onClick={() => void removeExercise(current)}
          >
            {current.sets.length > 0
              ? (uk ? "Завершити · пропустити решту" : "Finish · skip remaining")
              : (uk ? "Видалити вправу" : "Delete exercise")}
          </button>
          {session.status !== SESSION_STATUS.ACTIVE && (
            <button
              type="button"
              className={styles.editMenuDanger}
              disabled={sessionActionsBlocked}
              onClick={() => void deleteDiary()}
            >
              {uk ? "Видалити запис" : "Delete diary"}
            </button>
          )}
        </div>
      )}
    </>
  );

  return (
    <TrainingExerciseWorkspace
      uk={uk}
      mode="edit"
      sessionId={sessionId}
      backHref={returnHref}
      programName={trainingSessionTitle(session.programName, uk)}
      dateOnlySession={session.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE}
      exercise={current}
      previousExercise={previousExercise}
      nextExercise={nextExercise}
      exerciseIndex={exerciseIndex}
      exerciseCount={exercises.length}
      draft={draft}
      editingSetId={editingSet?.id ?? null}
      busy={busy}
      error={error}
      notice={notice}
      mutationUncertain={pendingSetVerification !== null}
      mutationActionLabel={pendingSetVerification?.kind === "create"
          && pendingSetVerification.terminalState === "new-intent-required"
        ? (uk ? "Створити знову" : "Create again")
        : undefined}
      onVerifyPendingMutation={() => void verifyPendingSetMutation()}
      clockStartedAt={session.webStartedAt ?? session.matchedWorkout?.startAt ?? null}
      clockEndedAt={session.webEndedAt ?? session.matchedWorkout?.endAt ?? null}
      clockTicking={false}
      menuOpen={menu !== "closed" && menu !== "add"}
      onToggleMenu={() => { if (!sessionActionsBlocked) setMenu((value) => (value === "closed" ? "root" : "closed")); }}
      onCloseMenu={() => setMenu("closed")}
      menuContent={menuContent}
      desktopPrimaryActions={(
        <Link
          className={styles.workoutDesktopActionBtn}
          href={planEditHref}
        >
          {uk ? "Редагування" : "Edit workout"}
        </Link>
      )}
      desktopDangerActions={(
        <>
          <button
            type="button"
            className={styles.workoutDesktopDangerBtn}
            disabled={sessionActionsBlocked}
            onClick={() => void removeExercise(current)}
          >
            {current.sets.length > 0
              ? (uk ? "Завершити · пропустити решту" : "Finish · skip remaining")
              : (uk ? "Видалити вправу" : "Delete exercise")}
          </button>
          {session.status !== SESSION_STATUS.ACTIVE && (
            <button
              type="button"
              className={styles.workoutDesktopDangerBtn}
              disabled={sessionActionsBlocked}
              onClick={() => void deleteDiary()}
            >
              {uk ? "Видалити запис" : "Delete diary"}
            </button>
          )}
        </>
      )}
      onPrev={() => goToNeighbor(-1)}
      onNext={() => goToNeighbor(1)}
      onDraftChange={(nextDraft) => {
        if (editingSet !== null && nextDraft.additionalLoadKg !== draft.additionalLoadKg) {
          setAdditionalLoadDirtySetId(editingSet.id);
        }
        setDraft(nextDraft);
      }}
      onSaveSet={() => void saveSet()}
      onBeginEditSet={(set) => {
        setAdditionalLoadDirtySetId(null);
        setEditingSet(set);
        setDraft(draftOfStoredSet(set));
      }}
      onCancelEditSet={() => {
        setEditingSet(null);
        setAdditionalLoadDirtySetId(null);
        setDraft(emptySetDraft());
      }}
      onDeleteSet={(setId) => void deleteSet(setId)}
    />
  );
}
