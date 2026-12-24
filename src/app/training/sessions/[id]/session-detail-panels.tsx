import Image from "next/image";
import {
  ENTRY_MODE,
  MATCH_METHOD,
  MATCH_STATUS,
  RESISTANCE,
  SESSION_STATUS,
} from "@/modules/training/training.constants";
import { setExecutionOverrideReadSchema, signedAssistanceForUi } from "@/modules/training/load-accounting-v1";
import { formatWithUnit } from "@/modules/days/metric-format";
import type { summarizeLiveSessionPace } from "@/modules/training/session-pace";
import type { MatchCandidateDto, StrengthSessionDto } from "@/modules/training/training.types";
import { resolveExerciseImageSrc } from "../../exercise-images";
import {
  formatClock,
  formatLoadKg,
  formatSelectedActiveEnergyText,
  formatSetCompletionClock,
  formatTrainingKcal,
  matchStatusLabel,
  resistanceLabel,
  resistanceLoadValueLabel,
  sessionStatusLabel,
  setCompletionTimestampIso,
} from "../../training-labels";
import styles from "../../training.module.css";
import { workoutTypeLabel } from "@/modules/days/workout-type-label";

// Stateless presentation panels for the completed/live session detail page.
// Mutation state, request lifecycle and event ordering stay in SessionClient;
// these panels receive data and callbacks only.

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

export function SessionSourcesPanel({
  session,
  uk,
  intlLocale,
  sessionPace,
  energyReadError,
  onRetryEnergyRead,
  showWatch = true,
}: {
  session: StrengthSessionDto;
  uk: boolean;
  intlLocale: string;
  /** False when "strength training from watch" is off: no matching status and no device section. */
  showWatch?: boolean;
  sessionPace: ReturnType<typeof summarizeLiveSessionPace>;
  energyReadError: string | null;
  onRetryEnergyRead: () => void;
}) {
  return (
    <section className={`${styles.panel} ${styles.panelInfo}`}>
      <div className={styles.panelHeader}>
        <div>
          <h2>{uk ? "Джерела" : "Sources"}</h2>
          <p>{showWatch ? (uk ? "Щоденник і Garmin окремо" : "Diary and Garmin kept separate") : (uk ? "Запис щоденника" : "Diary entry")}</p>
        </div>
        {showWatch && <span className={
          session.matchStatus === MATCH_STATUS.MATCHED ? styles.badgeSuccess
            : session.matchStatus === MATCH_STATUS.AMBIGUOUS ? styles.badgeWarning
              : session.matchStatus === MATCH_STATUS.UNMATCHED ? styles.badgeWarning
                : session.matchStatus === MATCH_STATUS.PENDING ? styles.badgeInfo
                  : styles.badgeMuted
        }>
          {matchStatusLabel(session.matchStatus, uk)}
        </span>}
      </div>
      <div className={`${styles.panelBody} ${styles.sectionSplit}`}>
        <section>
          <h3>{uk ? "Запис у щоденнику" : "Diary entry (web)"}</h3>
          <dl className={styles.metaGrid}>
            <div>
              <dt>{uk ? "Статус" : "Status"}</dt>
              <dd>{sessionStatusLabel(session.status, uk)}</dd>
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
                </dd>
              </div>
            )}
            <div>
              <dt>{uk ? "Тоннаж снарядів" : "Tonnage of the weights"}</dt>
              <dd>
                {session.ordinaryTonnageKg === null
                  ? (uk ? "лише зовнішня вага" : "external weight only")
                  : `${formatWithUnit(session.ordinaryTonnageKg, "kg", intlLocale, uk)} ${uk ? "(без ваги тіла; на «Карті тіла» вона врахована)" : "(without body mass; the Body Map includes it)"}`}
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
                {energyReadError && <span role="status"> {energyReadError} <button type="button" onClick={onRetryEnergyRead}>{uk ? "Повторити перевірку" : "Check again"}</button></span>}
              </dd>
            </div>
          </dl>
        </section>
        {showWatch && <section>
          <h3>{uk ? "Garmin / пристрій" : "Garmin / device"}</h3>
          {session.matchedWorkout ? (
            <dl className={styles.metaGrid}>
              <div>
                <dt>{uk ? "Тип" : "Type"}</dt>
                <dd>{workoutTypeLabel(session.matchedWorkout.type, uk)}</dd>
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
                    : `${formatTrainingKcal(session.matchedWorkout.activeEnergyKcal, intlLocale)} ${uk ? "ккал" : "kcal"}`}
                </dd>
              </div>
            </dl>
          ) : (
            <p className={styles.cardMeta}>
              {uk ? "З годинника немає зіставленого тренування." : "No matched device workout."}
            </p>
          )}
        </section>}
      </div>
    </section>
  );
}

export function SessionMatchPanel({
  session,
  candidates,
  busy,
  uk,
  intlLocale,
  onMatchWorkout,
  onMarkUnmatched,
  onResumePending,
}: {
  session: StrengthSessionDto;
  candidates: MatchCandidateDto[];
  busy: boolean;
  uk: boolean;
  intlLocale: string;
  onMatchWorkout: (workoutId: number) => void;
  onMarkUnmatched: () => void;
  onResumePending: () => void;
}) {
  return (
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
                  <strong>{workoutTypeLabel(candidate.type, uk)}</strong>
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
                  onClick={() => onMatchWorkout(candidate.id)}
                >
                  {uk ? "Зіставити" : "Match"}
                </button>
              </article>
            ))}
          </div>
        )}
        {session.status === SESSION_STATUS.COMPLETED && session.matchStatus !== MATCH_STATUS.UNMATCHED && (
          <div className={styles.formActions}>
            <button className={styles.textButton} type="button" disabled={busy} onClick={() => onMarkUnmatched()}>
              {uk ? "Позначити без зіставлення" : "Mark unmatched"}
            </button>
          </div>
        )}
        {session.entryMode === ENTRY_MODE.LIVE
            && session.matchStatus === MATCH_STATUS.UNMATCHED
            && session.matchMethod === MATCH_METHOD.MANUAL
            && session.matchedWorkoutId === null && (
          <div className={styles.formActions}>
            <button className={styles.textButton} type="button" disabled={busy} onClick={() => onResumePending()}>
              {uk ? "Знову очікувати Garmin" : "Resume waiting for Garmin"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export function SessionExercisesPanel({
  exercises,
  entryMode,
  uk,
  intlLocale,
}: {
  exercises: StrengthSessionDto["exercises"];
  entryMode: StrengthSessionDto["entryMode"];
  uk: boolean;
  intlLocale: string;
}) {
  const totalLoggedSets = exercises.reduce((sum, ex) => sum + ex.sets.length, 0);
  return (
    <section className={`${styles.panel} ${styles.sessionExercisesPanel}`}>
      <div className={styles.panelHeader}>
        <div>
          <h2>{uk ? "Вправи та підходи" : "Exercises and sets"}</h2>
          <p>{uk ? "Знімок програми на момент старту" : "Program snapshot at start"}</p>
        </div>
        <div className={styles.subpageStatStrip}>
          <span className={styles.subpageStatChip}>
            <b>{exercises.length}</b> {uk ? "вправ" : "exercises"}
          </span>
          <span className={styles.subpageStatChip}>
            <b>{totalLoggedSets}</b> {uk ? "підходів" : "sets"}
          </span>
        </div>
      </div>
      <div className={styles.panelBody}>
        <div className={styles.completedExercisesGrid}>
          {exercises.map((exercise, index) => {
            const imageSrc = resolveExerciseImageSrc({
              stableKey: exercise.stableKey,
              snapshotExerciseName: exercise.snapshotExerciseName,
            });
            const hasPlan = exercise.plannedSets > 0;
            const planMet = hasPlan && exercise.sets.length >= exercise.plannedSets;
            const sortedSets = exercise.sets.slice().sort((a, b) => a.setNumber - b.setNumber);
            return (
              <article className={styles.completedExerciseCard} key={exercise.id}>
                <div className={styles.completedExerciseHead}>
                  {imageSrc && (
                    <Image
                      className={styles.completedExerciseThumb}
                      src={imageSrc}
                      alt=""
                      width={52}
                      height={52}
                      unoptimized={process.env.NODE_ENV !== "production"}
                    />
                  )}
                  <div className={styles.completedExerciseMeta}>
                    <div className={styles.exerciseTitleRow}>
                      <span className={styles.exerciseIndexBadge} aria-hidden="true">{index + 1}</span>
                      <strong>{exercise.snapshotExerciseName}</strong>
                    </div>
                    <p className={styles.cardMeta}>
                      <span>{resistanceLabel(exercise.resistanceType, uk, exercise.stableKey, exercise.snapshotExerciseName)}</span>
                      <span className={planMet ? styles.badgeSuccess : styles.badgeNeutral}>
                        {hasPlan
                          ? `${exercise.sets.length}/${exercise.plannedSets}`
                          : `${exercise.sets.length} ${uk ? "підх." : "sets"}`}
                      </span>
                    </p>
                  </div>
                </div>
                {sortedSets.length > 0 ? (
                  <ul className={styles.completedSetChipGrid}>
                    {sortedSets.map((set) => {
                      const parsedOverride = setExecutionOverrideReadSchema.safeParse(set.loadAccountingOverride);
                      const additionalLoadKg = parsedOverride.success
                        ? parsedOverride.data.additionalLoadKg
                        : undefined;
                      const assistanceLoadKgSigned = signedAssistanceForUi(set.loadAccountingOverride);
                      const load = exercise.resistanceType === RESISTANCE.EXTERNAL_WEIGHT && set.weightKg !== null
                        ? `${formatLoadKg(set.weightKg, intlLocale)} ${uk ? "кг" : "kg"}`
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
                      const clockIso = entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE
                        ? null
                        : setCompletionTimestampIso(set);
                      return (
                        <li className={styles.completedSetChip} key={set.id}>
                          <span className={styles.completedSetMain}>
                            {`#${set.setNumber} ${set.reps}${load ? `×${load}` : ""}`}
                          </span>
                          <span className={styles.completedSetMeta}>
                            {set.rir !== null && <span>RIR {set.rir}</span>}
                            {clockIso ? (
                              <time className={styles.liveSetClock} dateTime={clockIso}>
                                {formatSetCompletionClock(set, intlLocale)}
                              </time>
                            ) : (
                              <span className={styles.liveSetClock}>
                                {uk ? "час недоступний" : "time unavailable"}
                              </span>
                            )}
                          </span>
                          {set.comment && <span className={styles.completedSetComment}>{set.comment}</span>}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className={styles.completedNoSets}>
                    {uk ? "Підходів не записано" : "No sets logged"}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
