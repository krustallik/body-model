"use client";

import type {
  LoadAccountingBreakdownContributionV1,
  LoadAccountingBreakdownRowV1,
  LoadAccountingOutputV1,
  LoadMetricV1,
} from "@/modules/training/load-accounting-v1";
import { CANONICAL_PUSH_UP_CONFIG_VERSION_V1 } from "@/modules/training/load-accounting-v1";
import type { StrengthSessionDto } from "@/modules/training/training.types";
import { RESISTANCE } from "@/modules/training/training.constants";
import { formatCalendarDay } from "@/modules/days/metric-format";
import { resistanceEquipmentLabel, resistanceLoadValueLabel, usesCableResistanceEquipment } from "./training-labels";
import styles from "./training.module.css";

type Props = {
  session: StrengthSessionDto;
  /** True when the session has no weigh-in within 14 days; body-weight figures are then hidden. */
  bodyweightHidden?: boolean;
  uk: boolean;
  onMaterialize?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  error?: string | null;
};

function numberText(value: number, uk: boolean): string {
  return new Intl.NumberFormat(uk ? "uk-UA" : "en-GB", { maximumFractionDigits: 2 }).format(value);
}

function availabilityLabel(value: "available" | "partial" | "unavailable", uk: boolean): string {
  if (value === "available") return uk ? "Доступно" : "Available";
  if (value === "partial") return uk ? "Частково" : "Partial";
  return uk ? "Недоступно" : "Unavailable";
}

type SummaryMetric = Pick<LoadMetricV1<string>, "value" | "availability" | "coverage">;
type DisplayContribution = Omit<LoadAccountingBreakdownContributionV1, "availability"> & {
  availability: "available" | "partial" | "unavailable";
};

function combinedBandMetric(accounting: LoadAccountingOutputV1): SummaryMetric {
  const logged = accounting.bandNominalIndex.perLoggedSide;
  const left = accounting.bandNominalIndex.leftSide;
  const right = accounting.bandNominalIndex.rightSide;
  const streams = [logged, left, right];
  const eligibleRows = Math.max(...streams.map((metric) => metric.coverage.eligibleRows));
  const accountedRows = Math.min(
    eligibleRows,
    logged.coverage.accountedRows + Math.max(left.coverage.accountedRows, right.coverage.accountedRows),
  );
  const values = streams.flatMap((metric) => metric.value === null ? [] : [metric.value]);
  const value = values.length ? values.reduce((total, part) => total + part, 0) : null;
  const omittedRows = Math.max(0, eligibleRows - accountedRows);
  return {
    value,
    availability: accountedRows === 0 ? "unavailable" : omittedRows > 0 ? "partial" : "available",
    coverage: { eligibleRows, accountedRows, omittedRows, omittedReasons: {} },
  };
}

function bandMetricLabel(rows: readonly LoadAccountingBreakdownRowV1[] | undefined, uk: boolean): string {
  const bandRows = rows?.filter((row) => row.enteredLoad.bandNominalKg !== null
    || row.contributions.some((item) => item.category.startsWith("bandNominal"))) ?? [];
  if (bandRows.length === 0) return uk ? "Блок / резинки" : "Cable / resistance bands";
  const hasCable = bandRows.some((row) => usesCableResistanceEquipment(row.stableKey, row.exerciseName));
  const hasBands = bandRows.some((row) => !usesCableResistanceEquipment(row.stableKey, row.exerciseName));
  if (hasCable && hasBands) return uk ? "Блок / резинки" : "Cable / resistance bands";
  return resistanceEquipmentLabel(uk, bandRows[0]?.stableKey, bandRows[0]?.exerciseName);
}

function MetricCard({
  label,
  metric,
  unit,
  tone,
  uk,
}: {
  label: string;
  metric: SummaryMetric;
  unit: string;
  tone: "external" | "bands" | "bodyweight";
  uk: boolean;
}) {
  return (
    <article className={styles.accountingMetric} data-tone={tone}>
      <div className={styles.accountingMetricHead}>
        <span className={styles.accountingMetricMark} aria-hidden="true" />
        <h3>{label}</h3>
        <span className={styles.accountingAvailability} data-state={metric.availability}>
          {availabilityLabel(metric.availability, uk)}
        </span>
      </div>
      <div className={styles.accountingMetricValue}>
        <strong>{metric.value === null ? (uk ? "Немає значення" : "No value") : numberText(metric.value, uk)}</strong>
        <span>{unit}</span>
      </div>
      <p className={styles.accountingMetricCoverage}>
        {uk ? "Враховано підходів" : "Sets counted"}: {metric.coverage.accountedRows}/{metric.coverage.eligibleRows}
      </p>
    </article>
  );
}
function bodyweightDescription(accounting: LoadAccountingOutputV1, uk: boolean): string {
  const ref = accounting.bodyweight.reference;
  const calculationNote = uk
    ? "Еквівалент кг × повторення використовує лише збережене правило вправи; нові віджимання від ручок без налаштованої частки рахують як підходи й повторення."
    : "A kg × reps equivalent uses only the exercise rule saved with the record; new handle push-ups without a configured share remain sets and reps.";
  if (ref.status === "unavailable") {
    return `${uk ? "Історичний референс маси недоступний; значення не замінено нулем." : "Historical bodyweight reference unavailable; no zero value was substituted."} ${calculationNote}`;
  }
  if (ref.status === "observed") {
    return uk
      ? `Точне вимірювання ${formatCalendarDay(ref.localDate, uk ? "uk-UA" : "en-US")} · ${numberText(ref.valueKg, uk)} кг. Це збережений референс сесії. ${calculationNote}`
      : `Exact observation on ${formatCalendarDay(ref.localDate, uk ? "uk-UA" : "en-US")} · ${numberText(ref.valueKg, uk)} kg. This is the session's saved reference. ${calculationNote}`;
  }
  if (ref.status === "nearest-observed") {
    return uk
      ? `Приблизно, вимірювання ${formatCalendarDay(ref.observationLocalDate, uk ? "uk-UA" : "en-US")} (${ref.dayOffset > 0 ? "+" : ""}${ref.dayOffset} дн.) · ${numberText(ref.valueKg, uk)} кг. ${calculationNote}`
      : `Approximate, measured ${formatCalendarDay(ref.observationLocalDate, "en-US")} (${ref.dayOffset > 0 ? "+" : ""}${ref.dayOffset} days) · ${numberText(ref.valueKg, uk)} kg. ${calculationNote}`;
  }
  return uk
    ? `Оцінка на дату ${formatCalendarDay(ref.localDate, uk ? "uk-UA" : "en-US")} · ${numberText(ref.valueKg, uk)} кг. ${calculationNote}`
    : `As-of estimate for ${formatCalendarDay(ref.localDate, uk ? "uk-UA" : "en-US")} · ${numberText(ref.valueKg, uk)} kg. ${calculationNote}`;
}

function basisLabel(basis: LoadAccountingBreakdownContributionV1["basis"], uk: boolean, stableKey: string | null, exerciseName: string): string {
  const labels: Record<LoadAccountingBreakdownContributionV1["basis"], [string, string]> = {
    "per-implement-kg": ["кг на снаряд", "kg per implement"],
    "complete-setup-kg": ["кг на всю систему", "kg for complete setup"],
    "nominal-kg-per-logged-side": ["Резинки", "Resistance bands"],
    "bodyweight-reference": ["референс маси тіла", "bodyweight reference"],
    sets: ["підходи", "sets"],
    repetitions: ["повторення", "repetitions"],
    "additional-load-kg": ["додаткова вага, кг", "added load, kg"],
    "assistance-load-kg": ["допоміжна вага, кг", "assistance load, kg"],
  };
  return basis === "nominal-kg-per-logged-side"
    ? resistanceEquipmentLabel(uk, stableKey, exerciseName)
    : labels[basis][uk ? 0 : 1];
}

function provenanceKindLabel(
  provenance: LoadAccountingBreakdownContributionV1["provenance"][number],
  uk: boolean,
): string {
  if (provenance.kind === "bodyweight-observation") {
    const approximation = provenance.version.includes("nearest");
    const label = approximation
      ? (uk ? "Наближене вимірювання маси" : "Approximate bodyweight measurement")
      : (uk ? "Точне вимірювання маси" : "Exact bodyweight measurement");
    return provenance.localDate
      ? `${label} · ${uk ? "дата вимірювання" : "measured"} ${formatCalendarDay(provenance.localDate, uk ? "uk-UA" : "en-US")}`
      : label;
  }
  if (provenance.kind === "bodycast-as-of-model") {
    const estimate = uk ? "Оцінка моделі на дату" : "Model estimate as of";
    const uncertainty = provenance.uncertaintyStatus === "reported"
      ? (uk ? " · невизначеність вказана" : " · uncertainty reported")
      : "";
    return `${estimate}${provenance.localDate ? ` ${formatCalendarDay(provenance.localDate, uk ? "uk-UA" : "en-US")}` : ""}${uncertainty}`;
  }
  return provenance.kind === "exercise-config" ? (uk ? "Налаштування вправи" : "Exercise settings")
    : provenance.kind === "program-snapshot" ? (uk ? "Знімок програми" : "Program snapshot")
      : provenance.kind === "session-snapshot" ? (uk ? "Знімок сесії" : "Session snapshot")
        : provenance.kind === "legacy-interpretation" ? (uk ? "Стандартне трактування вправи" : "Built-in exercise interpretation")
        : (uk ? "Налаштування підходу" : "Set-specific settings");
}

function contributionProvenanceLabel(
  contribution: DisplayContribution,
  uk: boolean,
  row: LoadAccountingBreakdownRowV1,
): string {
  if (contribution.category === "bodyweightReferenceVolume"
      && contribution.availability === "unavailable"
      && contribution.unavailableReason === "missing-bodyweight-reference") {
    return uk
      ? "Немає доступного історичного вимірювання чи оцінки маси"
      : "No eligible historical measurement or estimate";
  }
  const labels = contribution.provenance.map((entry) => provenanceKindLabel(entry, uk));
  const config = row.config.effective;
  if (contribution.category === "bodyweightReferenceVolume"
      && config?.resistanceType === "bodyweight"
      && typeof config.bodyweightFraction === "number"
      && config.bodyweightFraction < 1) {
    labels.push(uk
      ? "приблизний коефіцієнт вправи ≈" + numberText(config.bodyweightFraction * 100, uk) + "%"
      : "approximate exercise share ≈" + numberText(config.bodyweightFraction * 100, uk) + "%");
  }
  return labels.length
    ? [...new Set(labels)].join(" · ")
    : (uk ? "Джерело внеску не вказане" : "Contribution source not reported");
}
function unavailableReasonLabel(
  reason: LoadAccountingBreakdownContributionV1["unavailableReason"],
  uk: boolean,
): string | null {
  if (!reason) return null;
  const labels: Record<NonNullable<LoadAccountingBreakdownContributionV1["unavailableReason"]>, [string, string]> = {
    "unknown-identity": ["вправа не має підтвердженої відповідності", "exercise identity is not confirmed"],
    "ambiguous-identity": ["відповідність вправи неоднозначна", "exercise identity is ambiguous"],
    "unverified-identity": ["відповідність вправи не перевірена", "exercise identity is unverified"],
    "invalid-configuration": ["налаштування навантаження невалідне", "load settings are invalid"],
    "invalid-set-override": ["налаштування підходу невалідне", "set-specific settings are invalid"],
    "missing-load": ["вагу не записано", "load was not recorded"],
    "invalid-load": ["записана вага невалідна", "recorded load is invalid"],
    "missing-repetitions": ["повторення не записані", "repetitions were not recorded"],
    "missing-bodyweight-reference": ["референс маси недоступний", "bodyweight reference is unavailable"],
    "unconfigured-bodyweight-equivalent": ["частку маси не налаштовано; підходи й повторення збережені", "no body-mass share is configured; sets and reps are retained"],
    "asymmetric-side-breakdown": ["для цього обліку потрібні повтори по сторонах", "side-specific reps are required for this calculation"],
  };
  return labels[reason][uk ? 0 : 1];
}

function contributionValue(contribution: DisplayContribution, uk: boolean): string {
  if (contribution.value === null) return uk ? "Недоступно" : "Unavailable";
  const unit = contribution.unit === "kg-repetitions" ? (uk ? "кг × повтори" : "kg × reps")
    : contribution.unit === "nominal-kg-repetitions-per-logged-side" ? (uk ? "кг × повтори" : "kg × reps")
      : contribution.unit === "nominal-kg-repetitions-per-side" ? (uk ? "кг × повтори" : "kg × reps")
        : contribution.unit === "bodyweight-reference-kg-repetitions" ? (uk ? "кг × повтори" : "kg × reps")
          : contribution.unit;
  return `${numberText(contribution.value, uk)} ${unit}`;
}

function compactCategoryLabel(category: LoadAccountingBreakdownContributionV1["category"], uk: boolean, stableKey: string | null, exerciseName: string): string {
  const labels: Record<LoadAccountingBreakdownContributionV1["category"], [string, string]> = {
    externalLoadVolume: ["Зовнішнє", "External"],
    bandNominalPerLoggedSide: ["Резинки", "Resistance bands"],
    bandNominalLeftSide: ["Резинки", "Resistance bands"],
    bandNominalRightSide: ["Резинки", "Resistance bands"],
    bodyweightSets: ["Власна вага", "Bodyweight"],
    bodyweightRepetitions: ["Власна вага", "Bodyweight"],
    bodyweightReferenceVolume: ["Власна вага", "Bodyweight"],
    additionalLoad: ["Додаткове", "Added"],
    assistanceLoad: ["Допоміжне", "Assistance"],
  };
  return category.startsWith("bandNominal")
    ? resistanceEquipmentLabel(uk, stableKey, exerciseName)
    : labels[category][uk ? 0 : 1];
}

function mechanicsLabel(row: LoadAccountingBreakdownRowV1, uk: boolean): string | null {
  const config = row.config.effective;
  if (config?.resistanceType === "bodyweight") {
    if (config.bodyweightFraction === undefined) return uk ? "Частку маси не налаштовано" : "Body-mass share not configured";
    if (config.configVersion === CANONICAL_PUSH_UP_CONFIG_VERSION_V1) return uk
      ? "Збережена історична оцінка · " + numberText(config.bodyweightFraction * 100, uk) + "%"
      : "Saved historical estimate · " + numberText(config.bodyweightFraction * 100, uk) + "%";
    return uk
      ? "Налаштована оцінка частки маси · " + numberText(config.bodyweightFraction * 100, uk) + "%"
      : "Configured body-mass share estimate · " + numberText(config.bodyweightFraction * 100, uk) + "%";
  }
  if (config?.resistanceType === "external"
      && config.accountingKind === "external-per-implement-per-movement"
      && config.implementsPerMovement > 1) {
    return uk ? "Снарядів на рух · " + config.implementsPerMovement : "Implements per movement · " + config.implementsPerMovement;
  }
  if (row.mechanics && row.mechanics.effectiveMultiplier !== 1) {
    return uk
      ? "Множник ×" + numberText(row.mechanics.effectiveMultiplier, uk)
      : "Multiplier ×" + numberText(row.mechanics.effectiveMultiplier, uk);
  }
  return null;
}

function BreakdownRow({
  row,
  reference,
  uk,
}: {
  row: LoadAccountingBreakdownRowV1;
  reference: LoadAccountingOutputV1["bodyweight"]["reference"];
  uk: boolean;
}) {
  const bodyweightConfig = row.config.effective?.resistanceType === "bodyweight"
    ? row.config.effective
    : null;
  const loadParts = [
    row.enteredLoad.externalKg !== null ? numberText(row.enteredLoad.externalKg, uk) + (uk ? " кг" : " kg") : null,
    row.enteredLoad.bandNominalKg !== null ? resistanceLoadValueLabel(row.enteredLoad.bandNominalKg, uk, row.stableKey, row.exerciseName) : null,
    bodyweightConfig
      ? reference.status === "unavailable"
        ? (uk ? "референс маси недоступний" : "bodyweight reference unavailable")
        : (uk ? "історичний референс " : "historical reference ") + numberText(reference.valueKg, uk) + (uk ? " кг" : " kg")
      : null,
  ].filter(Boolean);

  const band = row.contributions.filter((item) =>
    item.category === "bandNominalPerLoggedSide"
    || item.category === "bandNominalLeftSide"
    || item.category === "bandNominalRightSide");
  const other = row.contributions.filter((item) =>
    item.category !== "bandNominalPerLoggedSide"
    && item.category !== "bandNominalLeftSide"
    && item.category !== "bandNominalRightSide"
    && item.category !== "bodyweightSets"
    && item.category !== "bodyweightRepetitions");
  const applicableBand = band.filter((item) => item.unavailableReason !== "asymmetric-side-breakdown");
  const availableBand = applicableBand.filter((item) => item.availability === "available" && item.value !== null);
  const unavailableBand = applicableBand.filter((item) => item.availability === "unavailable");
  const provenanceByKey = new Map<string, LoadAccountingBreakdownContributionV1["provenance"][number]>();
  for (const item of band) for (const provenance of item.provenance) {
    provenanceByKey.set(JSON.stringify(provenance), provenance);
  }
  const bandContribution = band.length > 0 ? {
    ...band[0]!,
    category: "bandNominalPerLoggedSide" as const,
    basis: "nominal-kg-per-logged-side" as const,
    unit: "nominal-kg-repetitions-per-logged-side" as const,
    value: availableBand.length ? availableBand.reduce((total, item) => total + (item.value ?? 0), 0) : null,
    availability: availableBand.length === 0 ? "unavailable" as const
      : unavailableBand.length > 0 ? "partial" as const : "available" as const,
    unavailableReason: unavailableBand[0]?.unavailableReason ?? null,
    provenance: [...provenanceByKey.values()],
  } : null;
  const contributions: DisplayContribution[] = bandContribution ? [...other, bandContribution] : other;
  const mechanicsText = mechanicsLabel(row, uk);
  const setLoad = loadParts.length ? loadParts.join(" + ") : (uk ? "вага не вказана" : "load not entered");

  return (
    <article className={styles.accountingBreakdownRow}>
      <p className={styles.accountingBreakdownSetLine}>
        <span>{uk ? "Підхід " + row.setNumber : "Set " + row.setNumber}</span>
        <strong>{row.scalarReps ?? (uk ? "н/д" : "n/a")} × {setLoad}</strong>
      </p>
      <ul className={styles.accountingContributionList}>
        {contributions.map((contribution, index) => (
          <li className={styles.accountingBreakdownContribution} key={contribution.category + "-" + index}>
            <div className={styles.accountingBreakdownContributionLine}>
              <strong>{compactCategoryLabel(contribution.category, uk, row.stableKey, row.exerciseName)}</strong>
              <span className={styles.accountingContributionValue}>
                {contribution.value === null ? "—" : contributionValue(contribution, uk)}
              </span>
              <span className={styles.accountingAvailability} data-state={contribution.availability}>
                {availabilityLabel(contribution.availability, uk)}
              </span>
            </div>
            {contribution.availability !== "available" && unavailableReasonLabel(contribution.unavailableReason, uk) && (
              <small className={styles.accountingBreakdownUnavailableReason}>
                {unavailableReasonLabel(contribution.unavailableReason, uk)}
              </small>
            )}
            <details className={styles.accountingBreakdownMeta}>
              <summary>{uk ? "База й походження" : "Basis and source"}</summary>
              <div>
                <span>{basisLabel(contribution.basis, uk, row.stableKey, row.exerciseName)}</span>
                {mechanicsText && <span>{mechanicsText}</span>}
                <span>{(uk ? "Джерело внеску: " : "Contribution source: ") + contributionProvenanceLabel(contribution, uk, row)}</span>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </article>
  );
}

function groupBreakdownRows(rows: LoadAccountingBreakdownRowV1[]) {
  const groups = new Map<number, { exerciseOrder: number; exerciseName: string; rows: LoadAccountingBreakdownRowV1[] }>();
  for (const row of rows) {
    const group = groups.get(row.sessionExerciseId) ?? {
      exerciseOrder: row.exerciseOrder,
      exerciseName: row.exerciseName,
      rows: [],
    };
    group.rows.push(row);
    groups.set(row.sessionExerciseId, group);
  }
  return [...groups.entries()]
    .sort(([, left], [, right]) => left.exerciseOrder - right.exerciseOrder)
    .map(([sessionExerciseId, group]) => ({
      sessionExerciseId,
      ...group,
      rows: group.rows.slice().sort((left, right) => left.setNumber - right.setNumber),
    }));
}
export function SessionAccountingPanel({ session, bodyweightHidden = false, uk, onMaterialize, onRefresh, refreshing = false, error = null }: Props) {
  const dateOnly = session.entryMode === "MANUAL_RETROSPECTIVE";
  const reportedState = session.materializationState ?? (session.loadAccountingV1 ? "current" : "missing");
  const state = reportedState === "current" && !session.loadAccountingV1 ? "error" : reportedState;
  const hasBodyweightSets = session.exercises.some((exercise) => exercise.resistanceType === RESISTANCE.BODYWEIGHT && exercise.sets.length > 0);
  // No weigh-in within 14 days: the load figures include body weight, so they stay hidden.
  const figuresHidden = bodyweightHidden && hasBodyweightSets;
  const accounting = state === "current" && !figuresHidden ? session.loadAccountingV1 : undefined;
  const breakdown = state === "current" && !figuresHidden ? session.loadAccountingBreakdown : undefined;
  const stateText = state === "current" ? (uk ? "Актуальний збережений знімок" : "Current saved snapshot")
    : state === "missing" ? (uk ? "Знімок ще не створено" : "No saved snapshot yet")
        : state === "pending" ? (uk ? "Облік очікує завершення" : "Accounting is pending")
          : state === "stale" ? (uk ? "Знімок застарів після змін" : "Snapshot is stale after changes")
            : (uk ? "Не вдалося прочитати знімок обліку" : "Could not read the accounting snapshot");
  return (
    <section className={`${styles.panel} ${styles.accountingPanel}`} aria-labelledby="session-accounting-title">
      <div className={styles.panelHeader}>
        <div>
          <h2 id="session-accounting-title">{uk ? "Облік навантаження" : "Training load accounting"}</h2>
          <p>{stateText}</p>
        </div>
        <span className={styles.accountingState} data-state={state}>{stateText}</span>
      </div>
      <div className={styles.panelBody}>
        {dateOnly && <p className={styles.accountingStateHint}>{uk
          ? "У ручного запису збережена лише дата; часовий знімок навантаження недоступний."
          : "Manual entries store only a date; time-based load accounting is unavailable."}</p>}
        {figuresHidden && <p className={styles.accountingStateHint} role="status">{uk
          ? "Немає зважування за останні 2 тижні, тому показники з вагою тіла приховано. Внесіть вагу в щоденнику або синхронізуйте її, щоб їх побачити."
          : "No weigh-in in the last 2 weeks, so body-weight figures are hidden. Record your weight in the diary or sync it to see them."}</p>}
        {error && <p className={styles.accountingError} role="alert">{error}</p>}
        {(state === "missing" || state === "stale" || state === "error") && (
          <p className={styles.accountingStateHint}>
            {state === "missing"
              ? (uk ? "Підсумки з’являться після першого розрахунку навантаження." : "Saved totals appear after an accounting snapshot is created.")
              : state === "stale"
                ? (uk ? "Поточні цифри приховано, доки знімок не буде оновлено." : "Saved figures are hidden until the snapshot is refreshed.")
                : (uk ? "Розрахунок готовий, але його цифри не прийшли. Оновіть сторінку." : "The server marked the snapshot current but did not return persisted metrics.")}
          </p>
        )}
        {state === "pending" && <p className={styles.accountingStateHint}>{uk ? "Зачекайте на завершення обробки, потім оновіть дані сесії." : "Wait for processing to finish, then reload the session."}</p>}
        {accounting && (
          <>
            <div className={styles.accountingMetricGrid} aria-label={uk ? "Підсумки навантаження" : "Load summary"}>
              <MetricCard
                label={uk ? "Зовнішнє навантаження" : "External load"}
                metric={accounting.externalLoadVolume}
                unit={uk ? "кг × повтори" : "kg × reps"}
                tone="external"
                uk={uk}
              />
              <MetricCard
                label={bandMetricLabel(breakdown?.status === "available" ? breakdown.value.rows : undefined, uk)}
                metric={combinedBandMetric(accounting)}
                unit={uk ? "кг × повтори" : "kg × reps"}
                tone="bands"
                uk={uk}
              />
              <MetricCard
                label={uk ? "Власна вага" : "Bodyweight"}
                metric={accounting.bodyweight.referenceVolume}
                unit={uk ? "кг × повтори" : "kg × reps"}
                tone="bodyweight"
                uk={uk}
              />
            </div>
            <p className={styles.accountingBodyweightNote}>{bodyweightDescription(accounting, uk)}</p>
            <div className={styles.accountingBreakdown}>
              {breakdown?.status === "available" ? (
                <details>
                  <summary>{uk ? `Деталі за вправами й підходами (${breakdown.value.rows.length})` : `Exercise and set details (${breakdown.value.rows.length})`}</summary>
                  {breakdown.value.rows.length === 0
                    ? <p className={styles.accountingStateHint}>{uk ? "У знімку немає рядків." : "No rows in this snapshot."}</p>
                    : <div className={styles.accountingBreakdownList}>
                      {groupBreakdownRows(breakdown.value.rows).map((group) => (
                        <section className={styles.accountingBreakdownExercise} key={group.sessionExerciseId}>
                          <h3>{group.exerciseName}</h3>
                          <div className={styles.accountingBreakdownSetGrid}>
                            {group.rows.map((row) => (
                              <BreakdownRow key={row.strengthSetId} row={row} reference={accounting.bodyweight.reference} uk={uk} />
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>}
                </details>
              ) : breakdown?.status === "unavailable" ? (
                <p className={styles.accountingLegacyNote}>{uk ? "Підсумки цього старого знімка збережені, але деталі за підходами недоступні." : "This older snapshot keeps its totals, but set-level details are unavailable."}</p>
              ) : null}
            </div>
          </>
        )}
        {!dateOnly && (state === "missing" ? onMaterialize : onRefresh) && state !== "pending" && (
          <div className={styles.accountingRefreshRow}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={state === "missing" ? onMaterialize : onRefresh}
              disabled={refreshing}
            >
              {refreshing
                ? (uk ? "Оновлення обліку…" : "Refreshing accounting…")
                : state === "missing"
                  ? (uk ? "Створити знімок обліку" : "Create accounting snapshot")
                  : (uk ? "Оновити облік" : "Refresh accounting")}
            </button>
            <span>{uk ? "Окрема дія; звичайне перезавантаження сторінки не змінює знімок." : "Separate action; reloading this page does not refresh the snapshot."}</span>
          </div>
        )}
      </div>
    </section>
  );
}
