"use client";

import { useMemo } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import {
  BODY_MAP_COARSE_GROUPS_V2,
  coarseGroupById,
  type BodyMapCoarseGroupIdV2,
  type BodyMapExerciseStatsV2,
  type BodyMapMuscleGroupStatsV2,
  type BodyMapPeriodV2,
  type BodyMapStatsResponseV2,
} from "@/modules/training/body-map-stats-v2";
import {
  ExerciseTopSetChart,
  ExerciseVolumeChart,
  MuscleDistributionBars,
  OverviewTonnageChart,
  RirDistributionCard,
  WeeklyRhythmChart,
} from "./body-map-charts-v2";
import styles from "./body-map-stats-panel-v2.module.css";

const PERIOD_OPTIONS: readonly { value: BodyMapPeriodV2; labelUk: string; labelEn: string }[] = [
  { value: "1m", labelUk: "1 міс", labelEn: "1m" },
  { value: "2m", labelUk: "2 міс", labelEn: "2m" },
  { value: "3m", labelUk: "3 міс", labelEn: "3m" },
  { value: "6m", labelUk: "6 міс", labelEn: "6m" },
  { value: "all", labelUk: "Увесь час", labelEn: "All time" },
];

export function fmt(value: number | null, intlLocale: string, maxDecimals = 1): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(intlLocale, { maximumFractionDigits: maxDecimals }).format(value);
}

export function fmtShortDate(iso: string, intlLocale: string): string {
  return new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${iso}T00:00:00.000Z`),
  );
}

export function fmtRange(from: string, to: string, intlLocale: string): string {
  if (from === to) return fmtShortDate(from, intlLocale);
  return `${fmtShortDate(from, intlLocale)} – ${fmtShortDate(to, intlLocale)}`;
}

export function formatSetBrief(
  set: { weightKg: number | null; reps: number; rir?: number | null },
  intlLocale: string,
  uk: boolean,
): string {
  const unitKg = uk ? "кг" : "kg";
  if (set.weightKg !== null && set.weightKg >= 0) {
    return `${fmt(set.weightKg, intlLocale)} ${unitKg} × ${set.reps}`;
  }
  return `${set.reps} ${uk ? "повт." : "reps"}`;
}

export function BodyMapStatsPanelV2({
  period,
  onPeriodChange,
  stats,
  requestState,
  selectedGroupId,
  selectedExerciseKey,
  onSelectGroup,
  onClearGroup,
  onSelectExercise,
  onClearExercise,
}: {
  period: BodyMapPeriodV2;
  onPeriodChange: (period: BodyMapPeriodV2) => void;
  stats: BodyMapStatsResponseV2 | null;
  requestState: "loading" | "ready" | "unauthorized" | "error";
  selectedGroupId: BodyMapCoarseGroupIdV2 | null;
  selectedExerciseKey: string | null;
  onSelectGroup: (groupId: BodyMapCoarseGroupIdV2) => void;
  onClearGroup: () => void;
  onSelectExercise: (exerciseKey: string) => void;
  onClearExercise: () => void;
}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const unitKg = uk ? "кг" : "kg";

  const selectedGroup: BodyMapMuscleGroupStatsV2 | null = useMemo(() => {
    if (!stats || !selectedGroupId) return null;
    return stats.groups.find((group) => group.groupId === selectedGroupId) ?? null;
  }, [stats, selectedGroupId]);

  const selectedExercise: BodyMapExerciseStatsV2 | null = useMemo(() => {
    if (!selectedGroup || !selectedExerciseKey) return null;
    return selectedGroup.exercises.find((exercise) => exercise.key === selectedExerciseKey) ?? null;
  }, [selectedGroup, selectedExerciseKey]);

  const selectedGroupDef = selectedGroupId ? coarseGroupById(selectedGroupId) : null;
  const selectedGroupLabel = selectedGroupDef ? (uk ? selectedGroupDef.labelUk : selectedGroupDef.labelEn) : null;

  return (
    <div className={styles.panel} data-testid="body-map-stats-v2">
      <div className={styles.controlsBar}>
        <div className={styles.periodPills} role="group" aria-label={uk ? "Період статистики" : "Statistics period"}>
          {PERIOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              data-testid={`period-${option.value}`}
              aria-pressed={period === option.value}
              onClick={() => onPeriodChange(option.value)}
            >
              {uk ? option.labelUk : option.labelEn}
            </button>
          ))}
        </div>

        <label className={styles.muscleSelectWrap}>
          <span>{uk ? "Група м’язів" : "Muscle group"}</span>
          <select
            data-testid="coarse-muscle-select"
            value={selectedGroupId ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value as BodyMapCoarseGroupIdV2 | "";
              if (!value) onClearGroup();
              else onSelectGroup(value);
            }}
          >
            <option value="">{uk ? "Усі м’язи (Огляд)" : "All muscles (Overview)"}</option>
            {BODY_MAP_COARSE_GROUPS_V2.map((group) => {
              const count = stats?.groups.find((item) => item.groupId === group.id)?.totalSets ?? 0;
              const name = uk ? group.labelUk : group.labelEn;
              return (
                <option key={group.id} value={group.id}>
                  {count > 0 ? `${name} (${count})` : name}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      {requestState === "loading" && (
        <div className={styles.statusBox} role="status">
          <span className={styles.inlineSpinner} aria-hidden="true" />
          <span>{uk ? "Завантаження статистики тренувань…" : "Loading training statistics…"}</span>
        </div>
      )}

      {requestState === "unauthorized" && (
        <div className={styles.statusBox} role="status">
          {uk ? "Увійди в обліковий запис, щоб переглядати статистику тренувань." : "Sign in to view your training statistics."}
        </div>
      )}

      {requestState === "error" && (
        <div className={styles.errorBox} role="alert">
          {uk ? "Не вдалося завантажити статистику тренувань. Спробуй оновити сторінку." : "Could not load training statistics. Please try again."}
        </div>
      )}

      {requestState === "ready" && stats && stats.overview.sessionCount === 0 && (
        <section className={styles.emptyCard} data-testid="bodymap-empty-state">
          <h2>{uk ? "Завершених тренувань ще немає" : "No completed workouts yet"}</h2>
          <p>
            {uk
              ? "Щойно запишеш тренування у щоденнику, тут з’являться графіки, медіани та теплова підсвітка м’язів."
              : "Once you log workouts in your training diary, charts, medians, and the muscle activity map will appear here."}
          </p>
        </section>
      )}

      {requestState === "ready" && stats && stats.overview.sessionCount > 0 && !selectedGroup && (
        <div className={styles.stack} data-testid="bodymap-overview-view">
          <div className={styles.viewHeader}>
            <div>
              <p className={styles.kicker}>{uk ? "ЗАГАЛЬНА СТАТИСТИКА" : "TRAINING OVERVIEW"}</p>
              <h2>{fmtRange(stats.effectivePeriod.from, stats.effectivePeriod.to, intlLocale)}</h2>
            </div>
            <div className={styles.summaryPills}>
              <span>{stats.overview.sessionCount} {uk ? "трен." : "sess."}</span>
              <span>{stats.overview.totalSetCount} {uk ? "підх." : "sets"}</span>
              {stats.overview.sessionsPerWeek !== null && (
                <span>{fmt(stats.overview.sessionsPerWeek, intlLocale)} / {uk ? "тиж." : "wk"}</span>
              )}
            </div>
          </div>

          <section className={styles.halvesCard} data-testid="bodymap-overview-halves">
            <div className={styles.halvesHeading}>
              <h3>{uk ? "Медіана за тренування: початок і кінець періоду" : "Median per session: 1st vs 2nd half"}</h3>
            </div>
            <div className={styles.halvesGrid}>
              <div className={styles.halfCell}>
                <span className={styles.halfLabel}>{uk ? "1-ша половина" : "1st half"}</span>
                <small>{fmtRange(stats.overview.halves.first.from, stats.overview.halves.first.to, intlLocale)}</small>
                <strong>
                  {stats.overview.halves.first.medianTonnageKg !== null
                    ? `${fmt(stats.overview.halves.first.medianTonnageKg, intlLocale, 0)} ${unitKg}`
                    : "—"}
                </strong>
                <small>
                  {stats.overview.halves.first.medianSets !== null
                    ? `${fmt(stats.overview.halves.first.medianSets, intlLocale)} ${uk ? "підх./трен." : "sets/sess."}`
                    : (uk ? "Немає сесій" : "No sessions")}
                </small>
              </div>
              <div className={styles.halfCell}>
                <span className={styles.halfLabel}>{uk ? "2-га половина" : "2nd half"}</span>
                <small>{fmtRange(stats.overview.halves.second.from, stats.overview.halves.second.to, intlLocale)}</small>
                <strong>
                  {stats.overview.halves.second.medianTonnageKg !== null
                    ? `${fmt(stats.overview.halves.second.medianTonnageKg, intlLocale, 0)} ${unitKg}`
                    : "—"}
                </strong>
                <small>
                  {stats.overview.halves.second.medianSets !== null
                    ? `${fmt(stats.overview.halves.second.medianSets, intlLocale)} ${uk ? "підх./трен." : "sets/sess."}`
                    : (uk ? "Немає сесій" : "No sessions")}
                </small>
              </div>
            </div>
          </section>

          <OverviewTonnageChart
            data={stats.overview.sessionSeries}
            aggregation={stats.aggregation}
            uk={uk}
            intlLocale={intlLocale}
          />
          <MuscleDistributionBars
            groups={stats.groups}
            uk={uk}
            intlLocale={intlLocale}
            onSelectGroup={onSelectGroup}
          />
          <WeeklyRhythmChart
            data={stats.overview.weeklyRhythm}
            uk={uk}
            intlLocale={intlLocale}
          />
          <RirDistributionCard
            rir={stats.overview.rirDistribution}
            uk={uk}
            intlLocale={intlLocale}
          />
        </div>
      )}

      {requestState === "ready" && stats && selectedGroup && !selectedExercise && (
        <div className={styles.stack} data-testid="bodymap-group-view">
          <div className={styles.viewHeader}>
            <div>
              <button type="button" className={styles.backLink} onClick={onClearGroup}>
                ← {uk ? "До загального огляду" : "Back to overview"}
              </button>
              <h2>{selectedGroupLabel}</h2>
            </div>
            <div className={styles.summaryPills}>
              <span>{selectedGroup.totalSets} {uk ? "підх." : "sets"}</span>
              {selectedGroup.weeklyMedianSets !== null && (
                <span>{fmt(selectedGroup.weeklyMedianSets, intlLocale)} / {uk ? "тиж." : "wk"}</span>
              )}
            </div>
          </div>

          {selectedGroup.exercises.length === 0 ? (
            <section className={styles.emptyCard}>
              <p>
                {uk
                  ? `У вибраному періоді не знайдено вправ на групу «${selectedGroupLabel}».`
                  : `No exercises recorded for ${selectedGroupLabel} in this period.`}
              </p>
            </section>
          ) : (
            <>
              <section className={styles.halvesCard} data-testid="bodymap-group-halves">
                <div className={styles.halvesHeading}>
                  <h3>{uk ? "Медіана ваги на групу за тренування" : "Median group tonnage per session"}</h3>
                </div>
                <div className={styles.halvesGrid}>
                  <div className={styles.halfCell}>
                    <span className={styles.halfLabel}>{uk ? "1-ша половина" : "1st half"}</span>
                    <small>{fmtRange(selectedGroup.halves.first.from, selectedGroup.halves.first.to, intlLocale)}</small>
                    <strong>
                      {selectedGroup.halves.first.medianTonnageKg !== null
                        ? `${fmt(selectedGroup.halves.first.medianTonnageKg, intlLocale, 0)} ${unitKg}`
                        : "—"}
                    </strong>
                    <small>{selectedGroup.halves.first.sessionCount} {uk ? "трен." : "sess."}</small>
                  </div>
                  <div className={styles.halfCell}>
                    <span className={styles.halfLabel}>{uk ? "2-га половина" : "2nd half"}</span>
                    <small>{fmtRange(selectedGroup.halves.second.from, selectedGroup.halves.second.to, intlLocale)}</small>
                    <strong>
                      {selectedGroup.halves.second.medianTonnageKg !== null
                        ? `${fmt(selectedGroup.halves.second.medianTonnageKg, intlLocale, 0)} ${unitKg}`
                        : "—"}
                    </strong>
                    <small>{selectedGroup.halves.second.sessionCount} {uk ? "трен." : "sess."}</small>
                  </div>
                </div>
              </section>

              <section className={styles.exerciseSection}>
                <h3>{uk ? "Вправи за період" : "Exercises in period"}</h3>
                <div className={styles.exerciseList}>
                  {selectedGroup.exercises.map((exercise) => (
                    <button
                      key={exercise.key}
                      type="button"
                      className={styles.exerciseCard}
                      data-testid={`exercise-select-${exercise.key}`}
                      onClick={() => onSelectExercise(exercise.key)}
                    >
                      <div className={styles.exerciseCardTop}>
                        <strong>{uk ? exercise.nameUk : exercise.name}</strong>
                        <span className={exercise.role === "primary" ? styles.rolePrimary : styles.roleAssisting}>
                          {exercise.role === "primary" ? (uk ? "Основна" : "Primary") : (uk ? "Допоміжна" : "Assisting")}
                        </span>
                      </div>
                      <div className={styles.exerciseCardMeta}>
                        <span>{exercise.sessionCount} {uk ? "трен." : "sess."} · {exercise.totalSets} {uk ? "підх." : "sets"}</span>
                        {exercise.bestSet && (
                          <span>{uk ? "Макс:" : "Best:"} {formatSetBrief(exercise.bestSet, intlLocale, uk)}</span>
                        )}
                      </div>
                      {(exercise.halves.first.medianTonnageKg !== null || exercise.halves.second.medianTonnageKg !== null) && (
                        <div className={styles.exerciseCardMedian}>
                          {uk ? "Медіана за трен.:" : "Median/sess.:"}{" "}
                          {exercise.halves.first.medianTonnageKg !== null ? `${fmt(exercise.halves.first.medianTonnageKg, intlLocale, 0)} ${unitKg}` : "—"}
                          {" → "}
                          {exercise.halves.second.medianTonnageKg !== null ? `${fmt(exercise.halves.second.medianTonnageKg, intlLocale, 0)} ${unitKg}` : "—"}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {requestState === "ready" && stats && selectedGroup && selectedExercise && (
        <div className={styles.stack} data-testid="bodymap-exercise-view">
          <div className={styles.viewHeader}>
            <div>
              <button type="button" className={styles.backLink} onClick={onClearExercise}>
                ← {selectedGroupLabel}
              </button>
              <h2>{uk ? selectedExercise.nameUk : selectedExercise.name}</h2>
            </div>
            <div className={styles.summaryPills}>
              <span>{selectedExercise.sessionCount} {uk ? "трен." : "sess."}</span>
              <span>{selectedExercise.totalSets} {uk ? "підх." : "sets"}</span>
            </div>
          </div>

          <section className={styles.halvesCard} data-testid="bodymap-exercise-halves">
            <div className={styles.halvesHeading}>
              <h3>{uk ? "Медіана за тренування: 1-ша половина проти 2-ї" : "Median per session: 1st vs 2nd half"}</h3>
              {selectedExercise.bestSet && (
                <span className={styles.bestBadge}>
                  {uk ? "Макс. підхід:" : "Top set:"} {formatSetBrief(selectedExercise.bestSet, intlLocale, uk)} ({fmtShortDate(selectedExercise.bestSet.date, intlLocale)})
                </span>
              )}
            </div>
            <div className={styles.halvesGrid}>
              <div className={styles.halfCell}>
                <span className={styles.halfLabel}>{uk ? "1-ша половина" : "1st half"}</span>
                <small>{fmtRange(selectedExercise.halves.first.from, selectedExercise.halves.first.to, intlLocale)}</small>
                <strong>
                  {selectedExercise.halves.first.medianTonnageKg !== null
                    ? `${fmt(selectedExercise.halves.first.medianTonnageKg, intlLocale, 0)} ${unitKg}`
                    : selectedExercise.halves.first.medianTopReps !== null
                      ? `${fmt(selectedExercise.halves.first.medianTopReps, intlLocale)} ${uk ? "повт." : "reps"}`
                      : "—"}
                </strong>
                <small>
                  {selectedExercise.halves.first.medianTopWeightKg !== null
                    ? `${uk ? "Топ-підхід:" : "Top set:"} ${fmt(selectedExercise.halves.first.medianTopWeightKg, intlLocale)} ${unitKg} × ${fmt(selectedExercise.halves.first.medianTopReps, intlLocale)}`
                    : `${selectedExercise.halves.first.sessionCount} ${uk ? "трен." : "sess."}`}
                </small>
              </div>
              <div className={styles.halfCell}>
                <span className={styles.halfLabel}>{uk ? "2-га половина" : "2nd half"}</span>
                <small>{fmtRange(selectedExercise.halves.second.from, selectedExercise.halves.second.to, intlLocale)}</small>
                <strong>
                  {selectedExercise.halves.second.medianTonnageKg !== null
                    ? `${fmt(selectedExercise.halves.second.medianTonnageKg, intlLocale, 0)} ${unitKg}`
                    : selectedExercise.halves.second.medianTopReps !== null
                      ? `${fmt(selectedExercise.halves.second.medianTopReps, intlLocale)} ${uk ? "повт." : "reps"}`
                      : "—"}
                </strong>
                <small>
                  {selectedExercise.halves.second.medianTopWeightKg !== null
                    ? `${uk ? "Топ-підхід:" : "Top set:"} ${fmt(selectedExercise.halves.second.medianTopWeightKg, intlLocale)} ${unitKg} × ${fmt(selectedExercise.halves.second.medianTopReps, intlLocale)}`
                    : `${selectedExercise.halves.second.sessionCount} ${uk ? "трен." : "sess."}`}
                </small>
              </div>
            </div>
          </section>

          <ExerciseTopSetChart
            data={selectedExercise.topSetSeries}
            resistanceType={selectedExercise.resistanceType}
            aggregation={stats.aggregation}
            uk={uk}
            intlLocale={intlLocale}
          />
          <ExerciseVolumeChart
            data={selectedExercise.volumeSeries}
            aggregation={stats.aggregation}
            uk={uk}
            intlLocale={intlLocale}
          />

          <details className={styles.rawLog} data-testid="bodymap-exercise-raw-log">
            <summary>
              {uk ? "Усі записані підходи" : "Recorded sets log"} ({selectedExercise.sessions.length})
            </summary>
            <ul className={styles.rawLogList}>
              {selectedExercise.sessions.map((session) => (
                <li key={session.sessionId}>
                  <time dateTime={session.date}>{fmtShortDate(session.date, intlLocale)}</time>
                  <span>
                    {session.sets.map((set) => {
                      const base = formatSetBrief(set, intlLocale, uk);
                      return set.rir !== null ? `${base} (RIR ${set.rir})` : base;
                    }).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </div>
  );
}
