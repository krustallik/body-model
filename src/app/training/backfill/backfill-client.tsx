"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import { BackfillWatchIcon, TrainingSubpageNav } from "../training-icons";
import { DIARY_COMPLETENESS } from "@/modules/training/training.constants";
import type {
  HistoricalStrengthWorkoutDto,
  TrainingProgramSummaryDto,
} from "@/modules/training/training.types";
import {
  diaryCompletenessBadgeTone,
  formatClock,
  formatDateTime,
  formatTrainingKcal,
  readApiError,
} from "../training-labels";
import { TrainingPagination } from "../training-pagination";
import {
  handleTrainingPaginationNavigate,
  parseTrainingPage,
  trainingSearchParamHref,
  updateTrainingSearchParams,
  useTrainingSearchParam,
  currentTrainingHref,
  safeTrainingReturnHref,
} from "../training-url-state";
import styles from "../training.module.css";

const GARMIN_PAGE_SIZE = 10;

function completenessLabel(
  value: HistoricalStrengthWorkoutDto["diaryCompleteness"],
  uk: boolean,
): string {
  switch (value) {
    case DIARY_COMPLETENESS.NO_DIARY:
      return uk ? "Немає запису" : "No diary";
    case DIARY_COMPLETENESS.DIARY_EMPTY:
      return uk ? "Запис без підходів" : "Diary, no sets";
    case DIARY_COMPLETENESS.DIARY_PARTIAL:
      return uk ? "Частково заповнено" : "Partially filled";
    case DIARY_COMPLETENESS.DIARY_WITH_SETS:
      return uk ? "Є підходи" : "Has sets";
    default:
      return value;
  }
}

function completenessBadgeClass(
  value: HistoricalStrengthWorkoutDto["diaryCompleteness"],
): string {
  switch (diaryCompletenessBadgeTone(value)) {
    case "ok":
      return styles.badgeSuccess;
    case "warn":
      return styles.badgeWarning;
    case "neutral":
      return styles.badgeNeutral;
    default:
      return styles.badgeMuted;
  }
}

export function BackfillClient() {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const router = useRouter();
  const { value: pageValue, ready } = useTrainingSearchParam("garminPage");
  const { value: missingValue } = useTrainingSearchParam("onlyMissingDiary");
  const { value: refreshValue } = useTrainingSearchParam("refresh");
  const { value: returnToValue, ready: returnToReady } = useTrainingSearchParam("returnTo");
  const backHref = returnToReady ? safeTrainingReturnHref(returnToValue, "/training") : "/training";
  const page = parseTrainingPage(pageValue);
  const onlyMissing = missingValue === "true";
  const pageHref = useCallback((nextPage: number): string => {
    return trainingSearchParamHref("garminPage", nextPage <= 1 ? null : String(nextPage), "/training/backfill");
  }, []);
  const [workouts, setWorkouts] = useState<HistoricalStrengthWorkoutDto[]>([]);
  const [programs, setPrograms] = useState<TrainingProgramSummaryDto[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkProgramId, setBulkProgramId] = useState<number | "">("");
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listRevision, setListRevision] = useState(0);
  const requestSequence = useRef(0);
  const requestKey = `${page}:${onlyMissing}:${refreshValue ?? ""}:${listRevision}`;
  const loading = loadedRequestKey !== requestKey;

  const loadPrograms = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/training/programs", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const body = await response.json() as { programs: TrainingProgramSummaryDto[] };
      setPrograms(body.programs);
      setBulkProgramId((current) => current === "" && body.programs[0] ? body.programs[0].id : current);
    } catch {
      setError(uk ? "Не вдалося завантажити програми." : "Could not load programs.");
    }
  }, [uk]);

  // Start an async program fetch; state changes happen after the response.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void loadPrograms(); }, [loadPrograms]);

  useEffect(() => {
    if (!ready || (pageValue !== null && page === 1 && pageValue !== "1")) return;
    const requestId = ++requestSequence.current;
    const controller = new AbortController();
    let current = true;
    const query = new URLSearchParams({
      limit: String(GARMIN_PAGE_SIZE + 1),
      offset: String((page - 1) * GARMIN_PAGE_SIZE),
      ...(onlyMissing ? { onlyMissingDiary: "true" } : {}),
    }).toString();
    void (async () => {
      try {
        const response = await fetch(`/api/v1/training/workouts/historical?${query}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити історію." : "Could not load history.");
        const body = await response.json() as { workouts: HistoricalStrengthWorkoutDto[]; totalCount?: number };
        if (!current || requestId !== requestSequence.current) return;
        const count = body.totalCount ?? Math.max(0, (page - 1) * GARMIN_PAGE_SIZE + body.workouts.length);
        const totalPages = Math.max(1, Math.ceil(count / GARMIN_PAGE_SIZE));
        if (page > totalPages) {
          updateTrainingSearchParams({ garminPage: totalPages === 1 ? null : String(totalPages) }, true);
          return;
        }
        setWorkouts(body.workouts.slice(0, GARMIN_PAGE_SIZE));
        setTotalCount(count);
        setError(null);
        setLoadedRequestKey(requestKey);
      } catch (cause) {
        if (!current || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : (uk ? "Не вдалося завантажити історію." : "Could not load history."));
        setLoadedRequestKey(requestKey);
      }
    })();
    return () => { current = false; controller.abort(); };
  }, [listRevision, onlyMissing, page, pageValue, ready, requestKey, uk]);

  useEffect(() => {
    if (!ready) return;
    const invalidPage = pageValue !== null && parseTrainingPage(pageValue) === 1 && pageValue !== "1";
    const invalidFilter = missingValue !== null && missingValue !== "true" && missingValue !== "false";
    if (!invalidPage && !invalidFilter) return;
    updateTrainingSearchParams({
      ...(invalidPage ? { garminPage: null } : {}),
      ...(invalidFilter ? { onlyMissingDiary: null } : {}),
    }, true);
  }, [missingValue, pageValue, ready]);

  const eligibleIds = useMemo(
    () => workouts.filter((row) => row.linkedSessionId == null && row.sameTimeSessionId == null).map((row) => row.workoutId),
    [workouts],
  );

  const canBulk = programs.length > 0 && eligibleIds.length > 0;
  const createDisabled = busy || selected.length === 0 || typeof bulkProgramId !== "number";

  function setFilter(missing: boolean): void {
    updateTrainingSearchParams({ onlyMissingDiary: missing ? "true" : null, garminPage: null });
  }

  function toggle(workoutId: number) {
    setSelected((current) => (
      current.includes(workoutId)
        ? current.filter((id) => id !== workoutId)
        : [...current, workoutId]
    ));
  }

  async function runBulk() {
    if (typeof bulkProgramId !== "number" || selected.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/training/sessions/from-workouts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workoutIds: selected, programId: bulkProgramId }),
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      setSelected([]);
      setListRevision((revision) => revision + 1);
    } catch {
      setError(uk ? "Не вдалося створити записи." : "Could not create diary entries.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <TrainingSubpageNav uk={uk} />

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleGroup}>
          <BackfillWatchIcon title={uk ? "Історичні силові тренування Garmin" : "Historical Garmin strength workouts"} />
          <div className={styles.headerTitleBlock}>
            <p className={styles.eyebrow}>{uk ? "Ретроспектива" : "Retrospective"}</p>
            <h1>{uk ? "Історичні силові" : "Historical strength"}</h1>
            <p className={styles.subpageSubtitle}>
              {uk
                ? "Тренування з годинника Garmin, у яких ще немає підходів. Додайте програму й підходи; дані годинника не змінюються."
                : "Garmin workouts without sets — attach a program and fill sets. Garmin source stays untouched."}
            </p>
          </div>
        </div>
        <Link className={styles.headerSubtleLink} href={backHref}>{uk ? "Назад" : "Back"}</Link>
      </header>

      {error && <div className={styles.errorBanner} role="alert">{error}</div>}

      <div className={styles.stack}>
        <section className={`${styles.panel} ${styles.panelInfo}`}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Фільтр списку" : "List filter"}</h2>
              <p>
                {uk
                  ? "Показує лише тренування Garmin без запису в щоденнику"
                  : "Show only Garmin workouts that still need a diary"}
              </p>
            </div>
          </div>
          <div className={styles.panelBody}>
            <div className={styles.toggleRow}>
              <button
                type="button"
                className={styles.togglePill}
                aria-pressed={onlyMissing}
                onClick={() => setFilter(!onlyMissing)}
              >
                {uk ? "Лише без запису" : "Missing diary only"}
              </button>
              <button
                type="button"
                className={styles.togglePill}
                aria-pressed={!onlyMissing}
                onClick={() => setFilter(false)}
              >
                {uk ? "Усі силові" : "All strength"}
              </button>
            </div>
          </div>
        </section>

        {canBulk && (
          <section className={`${styles.panel} ${styles.panelActive}`}>
            <div className={styles.panelHeader}>
              <div>
                <h2>{uk ? "Масове створення записів" : "Bulk create diaries"}</h2>
                <p>
                  {uk
                    ? "Позначте тренування в списку нижче, оберіть програму й натисніть «Створити». Підходи ви впишете самі."
                    : "Step 1: select workouts below → 2: pick program → 3: create. Sets are never fabricated."}
                </p>
              </div>
            </div>
            <div className={styles.panelBody}>
              <div className={styles.bulkSteps}>
                <div className={styles.bulkStep}>
                  <p className={styles.bulkStepLabel}>
                    {uk
                      ? `1 · Вибрано ${selected.length} · ${eligibleIds.length} доступно на сторінці`
                      : `1 · Selected ${selected.length} · ${eligibleIds.length} available on this page`}
                  </p>
                  <div className={styles.rowActions}>
                    <button
                      className={styles.secondaryButton}
                      type="button"
                      onClick={() => setSelected(eligibleIds)}
                    >
                      {uk ? "Вибрати без запису на сторінці" : "Select missing on this page"}
                    </button>
                    <button
                      className={styles.textButton}
                      type="button"
                      disabled={selected.length === 0}
                      onClick={() => setSelected([])}
                    >
                      {uk ? "Скинути" : "Clear"}
                    </button>
                  </div>
                </div>
                <div className={styles.bulkStep}>
                  <p className={styles.bulkStepLabel}>{uk ? "2 · Програма" : "2 · Program"}</p>
                  <label className={styles.field}>
                    <span>{uk ? "Програма" : "Program"}</span>
                    <select
                      value={bulkProgramId}
                      onChange={(event) => setBulkProgramId(Number(event.target.value))}
                    >
                      {programs.map((program) => (
                        <option key={program.id} value={program.id}>{program.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className={styles.bulkStep}>
                  <p className={styles.bulkStepLabel}>{uk ? "3 · Створити" : "3 · Create"}</p>
                  <button
                    className={styles.primaryButton}
                    type="button"
                    disabled={createDisabled}
                    aria-busy={busy || undefined}
                    onClick={() => void runBulk()}
                  >
                    {busy
                      ? (uk ? "Створення…" : "Creating…")
                      : (uk
                        ? `Створити записи (${selected.length})`
                        : `Create diaries (${selected.length})`)}
                  </button>
                  {createDisabled && !busy && (
                    <p className={styles.selectHint}>
                      {selected.length === 0
                        ? (uk
                          ? "Спочатку позначте тренування у списку нижче."
                          : "Select workouts in the list below first.")
                        : (uk ? "Оберіть програму." : "Pick a program.")}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>
        )}

        <section className={`${styles.panel} ${styles.panelInfo}`} aria-label={uk ? "Історичні тренування" : "Historical workouts"}>
          <div className={styles.panelHeader}>
            <div>
              <h2>{uk ? "Силові Garmin" : "Garmin strength"}</h2>
              <p>
                {loading
                  ? (uk ? "Завантаження…" : "Loading…")
                  : (uk
                    ? `${workouts.length} на сторінці · галочка потрібна лише для масового створення`
                    : `${workouts.length} on this page · checkbox is for bulk create only`)}
              </p>
            </div>
            {!loading && (
              <div className={styles.subpageStatStrip}>
                <span className={styles.subpageStatChip}>
                  <b>{totalCount}</b> {uk ? "усього" : "total"}
                </span>
                <span className={styles.subpageStatChip}>
                  <b>{eligibleIds.length}</b> {uk ? "без запису" : "missing"}
                </span>
              </div>
            )}
          </div>
          <div className={styles.panelBody}>
            {workouts.length === 0 ? (
              <div className={styles.empty}>
                <span>{page > 1
                  ? (uk ? "На цій сторінці записів немає. Поверніться назад." : "No workouts on this page. Go back a page.")
                  : (uk ? "Силових тренувань з годинника немає." : "No canonical strength workouts.")}</span>
              </div>
            ) : (
              <div className={styles.list}>
                {workouts.map((workout) => {
                  const sameTimeSessionId = workout.linkedSessionId == null ? workout.sameTimeSessionId ?? null : null;
                  const eligible = workout.linkedSessionId == null && sameTimeSessionId === null;
                  const checked = selected.includes(workout.workoutId);
                  return (
                    <article
                      className={checked ? `${styles.card} ${styles.cardSelected}` : styles.card}
                      key={workout.workoutId}
                    >
                      <div className={styles.workoutSelectRow}>
                        <input
                          type="checkbox"
                          checked={eligible ? checked : false}
                          disabled={!eligible}
                          aria-label={
                            eligible
                              ? (uk ? "Вибрати для масового створення" : "Select for bulk create")
                              : (uk ? "Запис уже є, тому масове створення недоступне" : "Already has diary — not bulk-eligible")
                          }
                          onChange={() => {
                            if (eligible) toggle(workout.workoutId);
                          }}
                        />
                        <div>
                          <strong>{formatDateTime(workout.startAt, intlLocale)}</strong>
                          <p className={styles.cardMeta}>
                            {formatClock(workout.startAt, intlLocale)}
                            {" · "}
                            {workout.durationMinutes == null
                              ? "—"
                              : `${workout.durationMinutes} ${uk ? "хв" : "min"}`}
                            {" · "}
                            {formatTrainingKcal(workout.activeEnergyKcal, intlLocale) === null
                              ? (uk ? "ккал —" : "kcal —")
                              : `${formatTrainingKcal(workout.activeEnergyKcal, intlLocale)} ${uk ? "ккал за годинником" : "kcal by the watch"}`}
                          </p>
                          {sameTimeSessionId !== null && (
                            <p className={styles.selectHint}>
                              {uk
                                ? "У щоденнику вже є тренування на цей час. З’єднайте їх, інакше калорії порахуються двічі."
                                : "The diary already has a workout at this time. Link them, or the calories count twice."}
                            </p>
                          )}
                          {workout.linkedSessionId != null && (
                            <p className={styles.selectHint}>
                              {uk
                                ? `Уже є запис${workout.linkedProgramName ? ` · ${workout.linkedProgramName}` : ""}`
                                : `Diary exists${workout.linkedProgramName ? ` · ${workout.linkedProgramName}` : ""} — not for bulk`}
                            </p>
                          )}
                        </div>
                        <span className={completenessBadgeClass(workout.diaryCompleteness)}>
                          {workout.sameTimeSessionId ? (uk ? "Не з’єднано" : "Not linked") : completenessLabel(workout.diaryCompleteness, uk)}
                        </span>
                      </div>
                      <div className={styles.denseCardActions}>
                        {sameTimeSessionId !== null ? (
                          <button
                            className={styles.primaryButton}
                            type="button"
                            onClick={() => router.push(`/training/sessions/${sameTimeSessionId}?returnTo=${encodeURIComponent(currentTrainingHref())}`)}
                          >
                            {uk ? "З’єднати із записом" : "Link to the diary entry"}
                          </button>
                        ) : eligible ? (
                          <button
                            className={styles.primaryButton}
                            type="button"
                            onClick={() => router.push(`/training/backfill/from/${workout.workoutId}?returnTo=${encodeURIComponent(currentTrainingHref())}`)}
                          >
                            {uk ? "Додати запис" : "Add diary"}
                          </button>
                        ) : (
                          <button
                            className={styles.secondaryButton}
                            type="button"
                            onClick={() => router.push(`/training/sessions/${workout.linkedSessionId}/edit?returnTo=${encodeURIComponent(currentTrainingHref())}`)}
                          >
                            {uk ? "Редагувати" : "Edit"}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
            {(totalCount > GARMIN_PAGE_SIZE || page > 1) && (
              <TrainingPagination
                currentPage={page}
                totalPages={Math.max(1, Math.ceil(totalCount / GARMIN_PAGE_SIZE))}
                hrefForPage={pageHref}
                label={uk ? "Сторінки Garmin" : "Garmin pages"}
                onNavigate={handleTrainingPaginationNavigate}
                uk={uk}
              />
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
