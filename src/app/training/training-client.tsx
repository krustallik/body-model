"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { MovementBarbellIcon } from "@/components/dashboard/dashboard-icons";
import { LiveElapsedTimer } from "@/components/dashboard/dashboard-motion";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime, localDateTimeToInstant } from "@/model/time-zone";
import { useI18n } from "@/i18n/i18n-provider";
import type {
  StepperWorkoutDto,
  StrengthSessionDto,
  TrainingProgramSummaryDto,
} from "@/modules/training/training.types";
import { TrainingAttentionPanel } from "./training-paginated-sections";
import { TrainingCalendarPanel } from "./training-calendar-panel";
import { TrainingStartModal, type StartModalStep } from "./training-start-modal";
import { TrainingStepperDrawer, type DeviceWornChoice } from "./training-stepper-form";
import {
  formatDateTime,
  readApiError,
  stepperOverlapMessage,
  trainingSessionTitle,
} from "./training-labels";
import { currentTrainingHref, updateTrainingSearchParams, useTrainingSearchParam } from "./training-url-state";
import {
  listStepperCreateOperations,
  markStepperCreateOperationRejected,
  markStepperCreateOperationTombstoned,
  removeStepperCreateOperation,
  replaceStepperCreateOperation,
  storeStepperCreateOperation,
  type StoredStepperCreateOperation,
} from "@/app/training/set-create-operation-store";
import { useHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import styles from "./training.module.css";

type StepperCreatePayload = {
  startAt: string;
  durationMinutes: number;
  manualStepCount: number | null;
  /** Legacy field kept in the payload shape (and digest); the form no longer asks for it. */
  manualActiveEnergyKcal: number | null;
  /** Null for operations queued before the question existed. */
  manualDeviceWorn?: boolean | null;
};

const STEPPER_REQUEST_TIMEOUT_MS = 15_000;

async function stepperCreateOperationStatusUrl(operation: StoredStepperCreateOperation): Promise<string> {
  const payload = operation.payload as StepperCreatePayload;
  // Keep this canonical shape in sync with stepperCreatePayloadDigest in the
  // repository. Property order is the repository's sorted canonical JSON order.
  const canonicalPayload = {
    durationMinutes: payload.durationMinutes,
    manualActiveEnergyKcal: payload.manualActiveEnergyKcal ?? null,
    ...(payload.manualDeviceWorn === null || payload.manualDeviceWorn === undefined
      ? {}
      : { manualDeviceWorn: payload.manualDeviceWorn }),
    manualStepCount: payload.manualStepCount ?? null,
    startAt: new Date(payload.startAt).toISOString(),
    version: 1,
  };
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonicalPayload)));
  const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `/api/v1/training/stepper-create-operations/${operation.operationId}?payloadDigest=${digest}`;
}

async function withStepperRequestTimeout<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("stepper_request_timeout"));
        }, STEPPER_REQUEST_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function deviceWornToChoice(value: boolean | null | undefined): DeviceWornChoice {
  return value === true ? "yes" : value === false ? "no" : "";
}

function applyStepperPayload(payload: StepperCreatePayload) {
  return {
    startAt: workoutLocalDateTime(payload.startAt),
    duration: String(payload.durationMinutes),
    steps: payload.manualStepCount === null ? "" : String(payload.manualStepCount),
    deviceWorn: deviceWornToChoice(payload.manualDeviceWorn),
  };
}

function nowLocalDateTime(): string {
  const { date, time } = instantToLocalDateTime(new Date(), DEFAULT_TIME_ZONE);
  return `${date}T${time}`;
}

function workoutLocalDateTime(value: string): string {
  const { date, time } = instantToLocalDateTime(new Date(value), DEFAULT_TIME_ZONE);
  return `${date}T${time}`;
}

function defaultStartAtForDate(date?: string): string {
  const { date: today, time } = instantToLocalDateTime(new Date(), DEFAULT_TIME_ZONE);
  if (!date || date === today) return `${today}T${time}`;
  return `${date}T12:00`;
}

const STEPPER_DRAFT_STORAGE_KEY = "bodycast:training-stepper-draft:v1";

type PersistedStepperDraft = {
  startAt: string;
  duration: string;
  steps: string;
  deviceWorn: DeviceWornChoice;
};

function readPersistedStepperDraft(): PersistedStepperDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(STEPPER_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedStepperDraft>;
    if (typeof parsed.startAt !== "string" || typeof parsed.duration !== "string") return null;
    const deviceWorn: DeviceWornChoice = parsed.deviceWorn === "yes" || parsed.deviceWorn === "no" ? parsed.deviceWorn : "";
    return {
      startAt: parsed.startAt,
      duration: parsed.duration,
      steps: typeof parsed.steps === "string" ? parsed.steps : "",
      deviceWorn,
    };
  } catch {
    return null;
  }
}

function writePersistedStepperDraft(draft: PersistedStepperDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STEPPER_DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch { /* Storage full or restricted — non-fatal. */ }
}

function clearPersistedStepperDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(STEPPER_DRAFT_STORAGE_KEY);
  } catch { /* Non-fatal. */ }
}

function parseStartModalStep(value: string | null): StartModalStep | null {
  if (value === "type" || value === "program" || value === "stepper") return value;
  return null;
}

export function TrainingClient() {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const { preferences: syncPrefs, loaded: syncPrefsLoaded } = useHealthSyncPreferences();
  const watchEnabled = syncPrefsLoaded && syncPrefs.watchForStrengthTraining;
  const stepperEnabled = syncPrefs.stepperSync;
  const { value: startModalParam, ready: startModalReady } = useTrainingSearchParam("startModal");
  const startModalStep = startModalReady ? parseStartModalStep(startModalParam) : null;
  const [active, setActive] = useState<StrengthSessionDto | null>(null);
  const [programs, setPrograms] = useState<TrainingProgramSummaryDto[]>([]);
  const [listsRevision, setListsRevision] = useState(0);
  const [editingStepper, setEditingStepper] = useState<StepperWorkoutDto | null>(null);
  const [stepperStartAt, setStepperStartAt] = useState(() => readPersistedStepperDraft()?.startAt ?? nowLocalDateTime());
  const [stepperDuration, setStepperDuration] = useState(() => readPersistedStepperDraft()?.duration ?? "20");
  const [stepperSteps, setStepperSteps] = useState(() => readPersistedStepperDraft()?.steps ?? "");
  const [stepperDeviceWorn, setStepperDeviceWorn] = useState<DeviceWornChoice>(() => readPersistedStepperDraft()?.deviceWorn ?? "");
  const [stepperBusy, setStepperBusy] = useState(false);
  const [pendingStepperCreate, setPendingStepperCreate] = useState<StoredStepperCreateOperation | null>(null);
  const [stepperCreateQueue, setStepperCreateQueue] = useState<StoredStepperCreateOperation[]>([]);
  const [tombstonedStepperCreates, setTombstonedStepperCreates] = useState<StoredStepperCreateOperation[]>([]);
  const [rejectedStepperCreates, setRejectedStepperCreates] = useState<StoredStepperCreateOperation[]>([]);
  const [stepperOperationRecoveryReady, setStepperOperationRecoveryReady] = useState(false);
  const [stepperRecoveryError, setStepperRecoveryError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [busySessionId, setBusySessionId] = useState<number | null>(null);
  const [reconBusyId, setReconBusyId] = useState<number | null>(null);
  const { value: programsRefresh, ready: programsRefreshReady } = useTrainingSearchParam("programsRefresh");
  const hubReturnHref = programsRefreshReady ? currentTrainingHref() : "/training";

  const setStartModalStep = useCallback((nextStep: StartModalStep | null) => {
    updateTrainingSearchParams({ startModal: nextStep }, true);
  }, []);

  const persistStepperDraft = useCallback((next: Partial<PersistedStepperDraft>) => {
    if (editingStepper || pendingStepperCreate) return;
    writePersistedStepperDraft({
      startAt: next.startAt ?? stepperStartAt,
      duration: next.duration ?? stepperDuration,
      steps: next.steps ?? stepperSteps,
      deviceWorn: next.deviceWorn ?? stepperDeviceWorn,
    });
  }, [editingStepper, pendingStepperCreate, stepperDeviceWorn, stepperDuration, stepperStartAt, stepperSteps]);

  const closeStartModal = useCallback(() => {
    setStartModalStep(null);
    setEditingStepper(null);
    if (!pendingStepperCreate && tombstonedStepperCreates.length === 0 && rejectedStepperCreates.length === 0) {
      clearPersistedStepperDraft();
    }
  }, [pendingStepperCreate, rejectedStepperCreates.length, setStartModalStep, tombstonedStepperCreates.length]);

  const recoverStepperCreateOperations = useCallback(async () => {
    try {
      const operations = await listStepperCreateOperations();
      const unresolved = operations.filter((operation) => operation.terminalState === undefined);
      const tombstoned = operations.filter((operation) => operation.terminalState === "tombstoned" && !operation.replacementOperationId);
      const rejected = operations.filter((operation) => operation.terminalState === "rejected" && !operation.replacementOperationId);
      const pending = unresolved[0] ?? null;
      setStepperCreateQueue(unresolved);
      setTombstonedStepperCreates(tombstoned);
      setRejectedStepperCreates(rejected);
      if (pending) {
        const draft = applyStepperPayload(pending.payload as StepperCreatePayload);
        setPendingStepperCreate(pending);
        setStepperStartAt(draft.startAt);
        setStepperDuration(draft.duration);
        setStepperSteps(draft.steps);
        setStepperDeviceWorn(draft.deviceWorn);
        setStartModalStep("stepper");
      } else if (tombstoned[0]) {
        const draft = applyStepperPayload(tombstoned[0].payload as StepperCreatePayload);
        setStepperStartAt(draft.startAt);
        setStepperDuration(draft.duration);
        setStepperSteps(draft.steps);
        setStepperDeviceWorn(draft.deviceWorn);
        setStartModalStep("stepper");
      } else if (rejected[0]) {
        const draft = applyStepperPayload(rejected[0].payload as StepperCreatePayload);
        setPendingStepperCreate(null);
        setStepperStartAt(draft.startAt);
        setStepperDuration(draft.duration);
        setStepperSteps(draft.steps);
        setStepperDeviceWorn(draft.deviceWorn);
        setStartModalStep("stepper");
      }
      setStepperOperationRecoveryReady(true);
      setStepperRecoveryError(false);
    } catch {
      setError(uk ? "Не вдалося відновити незавершений запис степера." : "Could not restore an unresolved Stepper draft.");
      setStepperRecoveryError(true);
      setStepperOperationRecoveryReady(false);
    }
  }, [setStartModalStep, uk]);

  useEffect(() => {
    const recoveryTimer = window.setTimeout(() => {
      void recoverStepperCreateOperations();
    }, 0);
    return () => window.clearTimeout(recoveryTimer);
  }, [recoverStepperCreateOperations]);

  async function activateNextStepperCreate(resolvedOperationId?: string) {
    if (resolvedOperationId) await removeStepperCreateOperation(resolvedOperationId);
    const operations = await listStepperCreateOperations();
    const unresolved = operations.filter((operation) => operation.terminalState === undefined);
    const tombstoned = operations.filter((operation) => operation.terminalState === "tombstoned" && !operation.replacementOperationId);
    const rejected = operations.filter((operation) => operation.terminalState === "rejected" && !operation.replacementOperationId);
    const next = unresolved[0] ?? null;
    setStepperCreateQueue(unresolved);
    setTombstonedStepperCreates(tombstoned);
    setRejectedStepperCreates(rejected);
    setPendingStepperCreate(next);
    if (next) {
      const draft = applyStepperPayload(next.payload as StepperCreatePayload);
      setStepperStartAt(draft.startAt);
      setStepperDuration(draft.duration);
      setStepperSteps(draft.steps);
      setStepperDeviceWorn(draft.deviceWorn);
      setStartModalStep("stepper");
    } else if (tombstoned[0]) {
      const draft = applyStepperPayload(tombstoned[0].payload as StepperCreatePayload);
      setStepperStartAt(draft.startAt);
      setStepperDuration(draft.duration);
      setStepperSteps(draft.steps);
      setStepperDeviceWorn(draft.deviceWorn);
      setStartModalStep("stepper");
    } else if (rejected[0]) {
      const draft = applyStepperPayload(rejected[0].payload as StepperCreatePayload);
      setStartModalStep("stepper");
      setStepperStartAt(draft.startAt);
      setStepperDuration(draft.duration);
      setStepperSteps(draft.steps);
      setStepperDeviceWorn(draft.deviceWorn);
    } else {
      setStartModalStep(null);
      setEditingStepper(null);
      clearPersistedStepperDraft();
      setStepperStartAt(nowLocalDateTime());
      setStepperDuration("20");
      setStepperSteps("");
      setStepperDeviceWorn("");
    }
    return next;
  }

  async function beginFreshStepperIntent() {
    const prior = tombstonedStepperCreates[0] ?? rejectedStepperCreates[0];
    if (!prior || pendingStepperCreate) return;
    const confirmMessage = prior.terminalState === "tombstoned"
      ? (uk
        ? "Старий запис має підтверджений статус видаленого. Перевірте журнал і підтвердьте створення нового наміру зі збереженою чернеткою."
        : "The prior operation is confirmed deleted. Verify the diary and confirm a new intent from the preserved draft.")
      : (uk
        ? "Попередній запит відхилено до запису. Перевірте або виправте чернетку та підтвердьте створення з новим ключем."
        : "The prior request was rejected before writing. Review or edit the draft and confirm a new create with a fresh key.");
    if (!window.confirm(confirmMessage)) return;
    setStepperBusy(true);
    setError(null);
    try {
      const [date, time] = stepperStartAt.split("T");
      const payload: StepperCreatePayload = {
        startAt: localDateTimeToInstant(date!, time!, DEFAULT_TIME_ZONE).toISOString(),
        durationMinutes: Number(stepperDuration),
        manualStepCount: stepperSteps.trim() === "" ? null : Number(stepperSteps),
        manualActiveEnergyKcal: null,
        manualDeviceWorn: stepperDeviceWorn === "" ? null : stepperDeviceWorn === "yes",
      };
      const operation = { operationId: crypto.randomUUID(), payload, createdAt: Date.now() };
      await replaceStepperCreateOperation(prior.operationId, operation);
      setPendingStepperCreate(operation);
      setStepperCreateQueue((current) => [...current, operation]);
      setTombstonedStepperCreates((current) => current.filter(({ operationId }) => operationId !== prior.operationId));
      setRejectedStepperCreates((current) => current.filter(({ operationId }) => operationId !== prior.operationId));
      setStartModalStep("stepper");
    } catch {
      try {
        const canonical = await activateNextStepperCreate();
        if (canonical && canonical.operationId !== prior.operationId) {
          setError(uk ? "Інша вкладка вже створила новий намір. Відновлено його той самий ключ." : "Another tab already created the new intent. Its canonical key has been restored.");
          return;
        }
      } catch { /* Keep this tab fail-closed; the next recovery attempt may adopt the winner. */ }
      setError(uk ? "Не вдалося зберегти нову чернетку. Запис не надсилався." : "Could not persist the new draft. No create request was sent.");
    } finally {
      setStepperBusy(false);
    }
  }

  const load = useCallback(async () => {
    try {
      const [activeRes, programsRes] = await Promise.all([
        fetch("/api/v1/training/sessions/active", { cache: "no-store" }),
        fetch("/api/v1/training/programs", { cache: "no-store" }),
      ]);
      if (!activeRes.ok || !programsRes.ok) {
        setError(uk ? "Не вдалося завантажити тренування." : "Could not load training data.");
        return;
      }
      const activeBody = await activeRes.json() as { session: StrengthSessionDto | null };
      const programsBody = await programsRes.json() as { programs: TrainingProgramSummaryDto[] };
      setError(null);
      setActive(activeBody.session);
      setPrograms(programsBody.programs);
    } catch {
      setError(uk ? "Не вдалося завантажити тренування." : "Could not load training data.");
    }
  }, [uk]);

  const openNewStepperForm = useCallback((forDate?: string) => {
    setEditingStepper(null);
    setError(null);
    if (pendingStepperCreate) {
      const draft = applyStepperPayload(pendingStepperCreate.payload as StepperCreatePayload);
      setStepperStartAt(draft.startAt);
      setStepperDuration(draft.duration);
      setStepperSteps(draft.steps);
      setStepperDeviceWorn(draft.deviceWorn);
      setStartModalStep("stepper");
      return;
    }
    if (tombstonedStepperCreates[0]) {
      const draft = applyStepperPayload(tombstonedStepperCreates[0].payload as StepperCreatePayload);
      setStepperStartAt(draft.startAt);
      setStepperDuration(draft.duration);
      setStepperSteps(draft.steps);
      setStepperDeviceWorn(draft.deviceWorn);
      setStartModalStep("stepper");
      return;
    }
    if (rejectedStepperCreates[0]) {
      const draft = applyStepperPayload(rejectedStepperCreates[0].payload as StepperCreatePayload);
      setStepperStartAt(draft.startAt);
      setStepperDuration(draft.duration);
      setStepperSteps(draft.steps);
      setStepperDeviceWorn(draft.deviceWorn);
      setStartModalStep("stepper");
      return;
    }
    const nextStartAt = defaultStartAtForDate(forDate);
    setStepperStartAt(nextStartAt);
    setStepperDuration("20");
    setStepperSteps("");
    setStepperDeviceWorn("");
    writePersistedStepperDraft({ startAt: nextStartAt, duration: "20", steps: "", deviceWorn: "" });
    setStartModalStep("stepper");
  }, [pendingStepperCreate, rejectedStepperCreates, setStartModalStep, tombstonedStepperCreates]);

  const openEditStepperForm = useCallback((workout: StepperWorkoutDto) => {
    if (pendingStepperCreate) {
      setError(uk ? "Спершу підтвердьте або відновіть незавершений запис степера." : "Resolve the pending Stepper create before editing another workout.");
      return;
    }
    setError(null);
    setEditingStepper(workout);
    setStepperStartAt(workoutLocalDateTime(workout.startAt));
    setStepperDuration(String(workout.durationMinutes ?? 20));
    setStepperSteps(workout.manualStepCount === null ? "" : String(workout.manualStepCount));
    setStepperDeviceWorn(deviceWornToChoice(workout.manualDeviceWorn));
    setStartModalStep("stepper");
  }, [pendingStepperCreate, setStartModalStep, uk]);

  async function saveStepperWorkout(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingStepper && pendingStepperCreate === null && (tombstonedStepperCreates.length > 0 || rejectedStepperCreates.length > 0)) {
      setError(uk ? "Підтвердіть окремою кнопкою створення нового наміру. Попередній запит не буде повторено." : "Use the explicit new-intent action. The prior operation will not be retried.");
      return;
    }
    setStepperBusy(true);
    setError(null);
    let operation = pendingStepperCreate;
    let operationPersisted = pendingStepperCreate !== null;
    let postAttempted = false;
    try {
      const [date, time] = stepperStartAt.split("T");
      const instant = localDateTimeToInstant(date!, time!, DEFAULT_TIME_ZONE).toISOString();
      const payload: StepperCreatePayload = {
        startAt: instant,
        durationMinutes: Number(stepperDuration),
        manualStepCount: stepperSteps.trim() === "" ? null : Number(stepperSteps),
        manualActiveEnergyKcal: null,
        manualDeviceWorn: stepperDeviceWorn === "" ? null : stepperDeviceWorn === "yes",
      };
      if (!editingStepper && operation === null) {
        operation = {
          operationId: crypto.randomUUID(),
          payload,
          createdAt: Date.now(),
        };
        await storeStepperCreateOperation(operation);
        operationPersisted = true;
        setPendingStepperCreate(operation);
      }
      const response = editingStepper
        ? await withStepperRequestTimeout((signal) => fetch(`/api/v1/training/stepper-workouts/${editingStepper.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal,
        }))
        : await (async () => {
          const statusUrl = await stepperCreateOperationStatusUrl(operation!);
          const resolved = await withStepperRequestTimeout((signal) => fetch(statusUrl, { cache: "no-store", signal }));
          if (resolved.status === 200) return resolved;
          if (resolved.status === 410) throw new Error("stepper_operation_tombstoned");
          if (resolved.status !== 404) throw new Error("stepper_operation_status_unavailable");
          postAttempted = true;
          return withStepperRequestTimeout((signal) => fetch("/api/v1/training/stepper-workouts", {
            method: "POST",
            headers: { "content-type": "application/json", "Idempotency-Key": operation!.operationId },
            body: JSON.stringify(operation!.payload),
            signal,
          }));
        })();
      if (!response.ok) {
        if (!editingStepper && response.status === 410) {
          await markStepperCreateOperationTombstoned(operation!);
          await activateNextStepperCreate();
          setError(uk ? "Цей запис підтверджено як видалений. Чернетку збережено; перевірте журнал, потім підтвердьте новий намір." : "This operation is confirmed deleted. The draft is preserved; verify the diary, then confirm a new intent.");
          return;
        }
        const overlap = response.status === 422 ? await withStepperRequestTimeout(() => stepperOverlapMessage(response, uk, intlLocale)) : null;
        if (!editingStepper && postAttempted && (response.status === 400 || overlap !== null)) {
          await markStepperCreateOperationRejected(operation!);
          await activateNextStepperCreate();
          setError(overlap ?? (uk
            ? "Сервер відхилив запит до запису. Чернетку збережено; виправте її та підтвердіть створення нового наміру."
            : "The server rejected the request before writing. The draft is preserved; edit it and confirm a new create intent."));
          return;
        }
        setError(overlap ?? await withStepperRequestTimeout(() => readApiError(response, uk)));
        return;
      }
      if (!editingStepper && operation && operationPersisted) {
        const result = await withStepperRequestTimeout(() => response.json()) as { state?: string };
        if (result.state !== "COMMITTED") throw new Error("stepper_operation_unresolved");
        await activateNextStepperCreate(operation.operationId);
        setListsRevision((current) => current + 1);
        return;
      }
      setStartModalStep(null);
      setEditingStepper(null);
      clearPersistedStepperDraft();
      setListsRevision((current) => current + 1);
    } catch (caught) {
      if (!editingStepper && operation && operationPersisted) {
        const operationId = operation.operationId;
        try {
          const statusUrl = await stepperCreateOperationStatusUrl(operation);
          const status = await withStepperRequestTimeout((signal) => fetch(statusUrl, { cache: "no-store", signal }));
          if (status.status === 200) {
            const result = await withStepperRequestTimeout(() => status.json()) as { state?: string };
            if (result.state === "COMMITTED") {
              await activateNextStepperCreate(operationId);
              setListsRevision((current) => current + 1);
              return;
            }
          } else if (status.status === 410) {
            await markStepperCreateOperationTombstoned(operation);
            await activateNextStepperCreate();
            setError(uk ? "Цей запис підтверджено як видалений. Чернетку збережено; перевірте журнал, потім підтвердьте новий намір." : "This operation is confirmed deleted. The draft is preserved; verify the diary, then confirm a new intent.");
            return;
          }
        } catch { /* Keep the exact key and draft for later reconciliation. */ }
        setError(caught instanceof Error && caught.message === "stepper_operation_tombstoned"
          ? (uk ? "Цей запис уже видалено. Чернетку збережено; перевірте журнал перед новим наміром." : "This operation was deleted. The draft is preserved; verify the diary before creating a new intent.")
          : (uk ? "Результат запису не підтверджений. Чернетку збережено; повторна спроба використає той самий ключ." : "The save outcome is unresolved. The draft is preserved; retry will use the same operation key."));
      } else {
        setError(postAttempted
          ? (uk ? "Не вдалося зберегти тренування." : "Could not save the workout.")
          : (uk ? "Не вдалося зберегти чернетку. Запис не надсилався." : "Could not persist the draft. No create request was sent."));
      }
    } finally {
      setStepperBusy(false);
    }
  }

  async function deleteStepperWorkout(workout: StepperWorkoutDto) {
    if (!window.confirm(uk ? "Видалити цей запис степера?" : "Delete this stepper workout?")) return;
    setStepperBusy(true);
    setError(null);
    try {
      const response = await withStepperRequestTimeout((signal) => fetch(`/api/v1/training/stepper-workouts/${workout.id}`, { method: "DELETE", signal }));
      if (!response.ok) {
        setError(await withStepperRequestTimeout(() => readApiError(response, uk)));
        return;
      }
      if (editingStepper?.id === workout.id) {
        setStartModalStep(null);
        setEditingStepper(null);
      }
      setListsRevision((current) => current + 1);
    } catch {
      setError(uk ? "Не вдалося видалити тренування." : "Could not delete the workout.");
    } finally {
      setStepperBusy(false);
    }
  }

  async function confirmStepperReconciliation(workout: StepperWorkoutDto) {
    if (workout.reconciliationPeerWorkoutId === null || workout.reconciliationRole === null) return;
    const manualWorkoutId = workout.reconciliationRole === "manual" ? workout.id : workout.reconciliationPeerWorkoutId;
    const garminWorkoutId = workout.reconciliationRole === "garmin" ? workout.id : workout.reconciliationPeerWorkoutId;
    if (!window.confirm(uk
      ? "Підтвердити пару? Garmin лишається канонічним джерелом; ручний запис — для аудиту. Visibility не змінюється."
      : "Confirm this pair? Garmin stays the canonical source; the manual row remains for audit. Visibility does not change.")) return;
    setReconBusyId(workout.id);
    setError(null);
    try {
      const response = await withStepperRequestTimeout((signal) => fetch("/api/v1/training/stepper-reconciliation/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          manualWorkoutId,
          garminWorkoutId,
          // Confirm only. Authorized activation is a separate operator step.
          activateVisibility: false,
        }),
        signal,
      }));
      if (!response.ok) {
        setError(await withStepperRequestTimeout(() => readApiError(response, uk)));
        return;
      }
      setListsRevision((current) => current + 1);
    } catch {
      setError(uk ? "Не вдалося підтвердити узгодження." : "Could not confirm reconciliation.");
    } finally {
      setReconBusyId(null);
    }
  }

  async function rejectStepperReconciliation(workout: StepperWorkoutDto) {
    if (workout.reconciliationGroupId === null) return;
    if (!window.confirm(uk
      ? "Відхилити цю пару узгодження?"
      : "Reject this reconciliation pair?")) return;
    setReconBusyId(workout.id);
    setError(null);
    try {
      const response = await withStepperRequestTimeout((signal) => fetch("/api/v1/training/stepper-reconciliation/reject", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groupId: workout.reconciliationGroupId }),
        signal,
      }));
      if (!response.ok) {
        setError(await withStepperRequestTimeout(() => readApiError(response, uk)));
        return;
      }
      setListsRevision((current) => current + 1);
    } catch {
      setError(uk ? "Не вдалося відхилити узгодження." : "Could not reject reconciliation.");
    } finally {
      setReconBusyId(null);
    }
  }

  useEffect(() => {
    if (!programsRefreshReady) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await load();
    })();
    return () => {
      cancelled = true;
    };
  }, [load, programsRefresh, programsRefreshReady]);

  async function startProgram(programId: number) {
    setBusyId(programId);
    setError(null);
    try {
      const response = await fetch("/api/v1/training/sessions/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          programId,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE,
        }),
      });
      if (response.status === 409) {
        const body = await response.json() as { activeSessionId?: number };
        if (body.activeSessionId) {
          router.push(`/training/sessions/${body.activeSessionId}?returnTo=${encodeURIComponent(hubReturnHref)}`);
          return;
        }
      }
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      router.push(`/training/sessions/${body.session.id}?returnTo=${encodeURIComponent(hubReturnHref)}`);
    } catch {
      setError(uk ? "Не вдалося почати тренування." : "Could not start the session.");
    } finally {
      setBusyId(null);
    }
  }

  async function startDynamicSession() {
    setBusyId(-1);
    setError(null);
    try {
      const response = await fetch("/api/v1/training/sessions/start-dynamic", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE }),
      });
      if (response.status === 409) {
        const body = await response.json() as { activeSessionId?: number };
        if (body.activeSessionId) {
          router.push(`/training/sessions/${body.activeSessionId}?returnTo=${encodeURIComponent(hubReturnHref)}`);
          return;
        }
      }
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      const body = await response.json() as { session: StrengthSessionDto };
      router.push(`/training/sessions/${body.session.id}?returnTo=${encodeURIComponent(hubReturnHref)}`);
    } catch {
      setError(uk ? "Не вдалося почати вільне тренування." : "Could not start a free workout.");
    } finally {
      setBusyId(null);
    }
  }

  async function archiveProgram(programId: number) {
    if (!window.confirm(uk ? "Архівувати програму?" : "Archive this program?")) return;
    setBusyId(programId);
    setError(null);
    try {
      const response = await fetch(`/api/v1/training/programs/${programId}/archive`, { method: "POST" });
      if (!response.ok) {
        const apiError = await readApiError(response, uk);
        try {
          const programsResponse = await fetch("/api/v1/training/programs", { cache: "no-store" });
          if (!programsResponse.ok) throw new Error("Could not verify archived program.");
          const body = await programsResponse.json() as { programs: TrainingProgramSummaryDto[] };
          setPrograms(body.programs);
          if (!body.programs.some((program) => program.id === programId)) {
            setError(null);
            setListsRevision((current) => current + 1);
            setNotice(uk ? "Програму архівовано, хоча відповідь сервера повідомила про помилку." : "Program archived, although the server reported an error.");
            return;
          }
        } catch {
          // Keep the draft state visible until an authoritative list can be read.
        }
        setError(apiError);
        return;
      }
      setPrograms((current) => current.filter((program) => program.id !== programId));
      setListsRevision((current) => current + 1);
    } catch {
      try {
        const programsResponse = await fetch("/api/v1/training/programs", { cache: "no-store" });
        if (!programsResponse.ok) throw new Error("Could not verify archived program.");
        const body = await programsResponse.json() as { programs: TrainingProgramSummaryDto[] };
        setPrograms(body.programs);
        if (!body.programs.some((program) => program.id === programId)) {
          setListsRevision((current) => current + 1);
          setNotice(uk ? "Програму архівовано, але початкову відповідь не отримано." : "Program archived, but the original response was not received.");
          setError(null);
          return;
        }
      } catch {
        // The request outcome stays visible as unresolved; it is never replayed here.
      }
      setError(uk ? "Не вдалося підтвердити архівування програми. Перевірте список перед повторною дією." : "Could not confirm program archival. Check the list before trying again.");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteSession(sessionId: number) {
    if (!window.confirm(
      uk
        ? "Назавжди видалити запис BodyCast разом із вправами, підходами та знімками обліку? Зіставлені записи тренувань Garmin та Apple Health залишаться без змін."
        : "Permanently delete this BodyCast diary session, including its exercises, sets, and accounting snapshots? Matched Garmin and Apple Health workout records will remain unchanged.",
    )) return;
    setBusySessionId(sessionId);
    setError(null);
    try {
      const response = await fetch(`/api/v1/training/sessions/${sessionId}`, { method: "DELETE" });
      if (!response.ok) {
        const apiError = await readApiError(response, uk);
        try {
          const current = await fetch(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" });
          if (current.status === 404) {
            setListsRevision((revision) => revision + 1);
            setError(null);
            setNotice(uk ? "Запис тренування відсутній; журнал оновлено." : "The workout record is absent; the diary is up to date.");
            return;
          }
        } catch {
          // Preserve a visible error if the authoritative check is unavailable.
        }
        setError(apiError);
        return;
      }
      setListsRevision((current) => current + 1);
      setNotice(uk ? "Тренування видалено." : "Session deleted.");
    } catch {
      setListsRevision((current) => current + 1);
      try {
        const current = await fetch(`/api/v1/training/sessions/${sessionId}`, { cache: "no-store" });
        if (current.status === 404) {
          setError(null);
          setNotice(uk ? "Тренування видалено, але початкову відповідь не отримано." : "Session deleted, but the original response was not received.");
          return;
        }
      } catch {
        // No retry: retain the unresolved-outcome message below.
      }
      setError(uk ? "Не вдалося підтвердити видалення. Перевірте журнал перед повторною дією." : "Could not confirm deletion. Check the diary before trying again.");
    } finally {
      setBusySessionId(null);
    }
  }

  const stepperModalContent = (
    <TrainingStepperDrawer
      uk={uk}
      open={startModalStep === "stepper"}
      embeddedInModal
      editingStepper={editingStepper}
      stepperStartAt={stepperStartAt}
      stepperDuration={stepperDuration}
      stepperSteps={stepperSteps}
      stepperDeviceWorn={stepperDeviceWorn}
      stepperBusy={stepperBusy}
      pendingStepperCreate={pendingStepperCreate}
      stepperCreateQueue={stepperCreateQueue}
      tombstonedStepperCreates={tombstonedStepperCreates}
      rejectedStepperCreates={rejectedStepperCreates}
      stepperRecoveryError={stepperRecoveryError}
      onStartAtChange={(value) => {
        setStepperStartAt(value);
        persistStepperDraft({ startAt: value });
      }}
      onDurationChange={(value) => {
        setStepperDuration(value);
        persistStepperDraft({ duration: value });
      }}
      onStepsChange={(value) => {
        setStepperSteps(value);
        persistStepperDraft({ steps: value });
      }}
      onDeviceWornChange={(value) => {
        setStepperDeviceWorn(value);
        persistStepperDraft({ deviceWorn: value });
      }}
      onSubmit={(event) => void saveStepperWorkout(event)}
      onBeginFreshIntent={() => void beginFreshStepperIntent()}
      onRetryRecovery={() => void recoverStepperCreateOperations()}
      onClose={closeStartModal}
    />
  );

  const stepperRecoveryBanner = stepperRecoveryError ? (
    <div role="alert" className={styles.errorBanner}>
      <span>{uk ? "Чернетки не перевірені. Створення заблоковано до успішного відновлення." : "Saved drafts could not be checked. Creating is disabled until recovery succeeds."}</span>
      {" "}
      <button className={styles.secondaryButton} type="button" disabled={stepperBusy} onClick={() => void recoverStepperCreateOperations()}>
        {uk ? "Повторити відновлення" : "Retry draft recovery"}
      </button>
    </div>
  ) : null;

  return (
    <main className={`${styles.page} ${styles.trainingHubPage}`}>
      <div className={styles.navRow}>
        <Link className={styles.brand} href="/dashboard" title={uk ? "Перейти на головний огляд BodyCast" : "Open BodyCast Dashboard"}>
          BodyCast<span>{uk ? "Панель здоров’я" : "Health console"}</span>
        </Link>
        <AppNav active="training" />
      </div>

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <MovementBarbellIcon title={uk ? "Щоденник силових тренувань, програм і степера" : "Strength programs, diary, and stepper workouts"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Щоденник тренувань" : "Training diary"}</p>
            <h1>{uk ? "Тренування" : "Training"}</h1>
          </div>
        </div>
        <div className={styles.headerActions}>
          {watchEnabled && (
            <Link
              className={styles.headerSubtleLink}
              href={`/training/backfill?returnTo=${encodeURIComponent(hubReturnHref)}`}
              title={uk ? "Історія силових тренувань Garmin та прив’язка щоденника" : "Garmin workout history and diary backfill"}
            >
              {uk ? "Історія Garmin" : "Garmin history"}
            </Link>
          )}
          <Link
            className={styles.headerSubtleLink}
            href={`/training/programs/new?returnTo=${encodeURIComponent(hubReturnHref)}`}
            title={uk ? "Створити нову силову програму тренувань" : "Create a new strength training program"}
          >
            {uk ? "Нова програма" : "New program"}
          </Link>
          <button
            type="button"
            className={`${styles.primaryButton} ${styles.startTrainingCta}`}
            title={uk ? "Обрати тип тренування (силове або степер) і почати" : "Choose workout type and start"}
            onClick={() => {
              setError(null);
              setEditingStepper(null);
              setStartModalStep(stepperEnabled ? "type" : "program");
            }}
          >
            <span className={styles.startCtaIcon} aria-hidden="true">▶</span>
            {uk ? "Почати тренування" : "Start workout"}
          </button>
        </div>
      </header>

      {error && !startModalStep && <div className={styles.errorBanner} role="alert">{error}</div>}
      {notice && <p className={styles.emptyCompact} role="status">{notice}</p>}

      <div className={styles.stack}>
        {watchEnabled && <TrainingAttentionPanel uk={uk} intlLocale={intlLocale} refreshVersion={listsRevision} />}

        {active && (
          <section className={`${styles.panel} ${styles.panelActive} ${styles.panelLiveBanner}`} aria-label={uk ? "Активна сесія" : "Active session"}>
            <div className={styles.liveBannerInner}>
              <div className={styles.liveBannerInfo}>
                <div className={styles.liveBannerMeta}>
                  <span className={styles.livePill}>
                    <span className={styles.livePulseDot} aria-hidden="true" />
                    LIVE
                  </span>
                  {active.webStartedAt && (
                    <LiveElapsedTimer startedAt={active.webStartedAt} uk={uk} className={styles.liveTimerText} />
                  )}
                </div>
                <h2>{trainingSessionTitle(active.programName, uk)}</h2>
                <p className={styles.cardMeta}>
                  {uk ? "Почато" : "Started"} {formatDateTime(active.webStartedAt, intlLocale)}
                </p>
              </div>
              <Link className={styles.primaryButton} href={`/training/sessions/${active.id}?returnTo=${encodeURIComponent(hubReturnHref)}`}>
                {uk ? "Продовжити" : "Resume"}
              </Link>
            </div>
          </section>
        )}

        <div className={`${styles.trainingHubGrid} ${styles.trainingCalendarSoloWrap}`}>
          <TrainingCalendarPanel
            uk={uk}
            intlLocale={intlLocale}
            refreshVersion={listsRevision}
            showMatchStatus={watchEnabled}
            stepperEnabled={stepperEnabled}
            workEnabled={syncPrefs.workTracking}
            stepperAddDisabled={!stepperOperationRecoveryReady || stepperBusy}
            stepperBusy={stepperBusy}
            busySessionId={busySessionId}
            reconBusyId={reconBusyId}
            stepperDrawer={stepperRecoveryBanner}
            onAddStepper={openNewStepperForm}
            onDeleteSession={(id) => void deleteSession(id)}
            onEditStepper={openEditStepperForm}
            onDeleteStepper={(workout) => void deleteStepperWorkout(workout)}
            onConfirmReconciliation={(workout) => void confirmStepperReconciliation(workout)}
            onRejectReconciliation={(workout) => void rejectStepperReconciliation(workout)}
          />
        </div>
      </div>

      {startModalStep && (
        <TrainingStartModal
          uk={uk}
          step={startModalStep}
          stepperEnabled={stepperEnabled}
          stepperAddDisabled={!stepperOperationRecoveryReady || stepperBusy}
          isEditingStepper={editingStepper !== null}
          error={error}
          programs={programs}
          active={active}
          busyId={busyId}
          hubReturnHref={hubReturnHref}
          stepperFormContent={stepperModalContent}
          onStepChange={(nextStep) => {
            setError(null);
            if (nextStep !== "stepper") setEditingStepper(null);
            setStartModalStep(nextStep);
          }}
          onClose={closeStartModal}
          onStartProgram={(id) => void startProgram(id)}
          onStartDynamic={() => void startDynamicSession()}
          onArchiveProgram={(id) => void archiveProgram(id)}
          onChooseStepper={() => openNewStepperForm()}
        />
      )}
    </main>
  );
}
