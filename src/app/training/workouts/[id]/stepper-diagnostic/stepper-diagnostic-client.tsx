"use client";

import { fetchCurrentModelRead, ModelRefreshPendingError } from "@/lib/model-refresh-read";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import type { StepperWorkoutDiagnosticV7 } from "@/modules/profile/stepper-workout-diagnostic";
import { useI18n } from "@/i18n/i18n-provider";
import { HeartPulseInlineIcon, StepperMotionIcon, TrainingSubpageNav } from "../../../training-icons";
import { formatTrainingKcal } from "../../../training-labels";
import styles from "./stepper-diagnostic.module.css";

type DiagnosticResponse = { diagnostic?: StepperWorkoutDiagnosticV7; error?: string };

function trainingReturnHref(value: string | null): string {
  return value && /^\/training(?:\?[^#\\\r\n]*)?$/.test(value) ? value : "/training";
}

type IntervalStepEvidence = Extract<StepperWorkoutDiagnosticV7["bracketedSteps"], { availability: "available" }> & {
  intervalCoveragePercent: number;
  observedIntervalStepCount: number;
};

function hasIntervalEvidence(value: StepperWorkoutDiagnosticV7["bracketedSteps"] | undefined): value is IntervalStepEvidence {
  return value?.availability === "available"
    && typeof value.intervalCoveragePercent === "number"
    && typeof value.observedIntervalStepCount === "number";
}

/**
 * Diagnostic vocabulary stays HR-aware (default v7 path), but labels must stay
 * coherent with history/day-fact EnergySourceKind wording: mechanical BodyCast
 * estimate vs device Garmin measurement vs calibrated HR estimate.
 */
function selectedEnergyText(source: StepperWorkoutDiagnosticV7["activeEnergyResolution"]["selected"]["source"], uk: boolean): string {
  if (source === "hr-calibrated-ms100") {
    return uk ? "Оцінка BodyCast (HR-калібрування MS100)" : "BodyCast estimate (MS100 HR calibration)";
  }
  if (source === "mechanical-ms100") {
    return uk ? "Механічна оцінка BodyCast (не Garmin)" : "BodyCast mechanical estimate (not Garmin)";
  }
  if (source === "device-active-energy-fallback") {
    return uk ? "Оцінка пристрою Garmin · fallback" : "Garmin device estimate · fallback";
  }
  return uk ? "Енергія недоступна" : "Energy unavailable";
}

function selectedEnergyNote(source: StepperWorkoutDiagnosticV7["activeEnergyResolution"]["selected"]["source"], uk: boolean): string {
  if (source === "hr-calibrated-ms100") return uk
    ? "Діагностика default v7: часово зважений HR–VO₂ з персональної MS100 калібровки замінює механічну оцінку. Це не Garmin active kcal і не staged selection-v1."
    : "Default v7 diagnostic: a time-weighted HR–VO₂ reading from personal MS100 calibration replaces the mechanical estimate. This is not Garmin active kcal and not staged selection-v1.";
  if (source === "mechanical-ms100") return uk
    ? "Механічна оцінка BodyCast за кроками, масою та припущеннями MS100. Це той самий клас джерела, що bodycast-stepper-mechanical в історії; Garmin active kcal показані окремо і не змішуються."
    : "BodyCast mechanical estimate from steps, mass, and MS100 assumptions. Same source class as bodycast-stepper-mechanical in history; Garmin active kcal are shown separately and are not mixed in.";
  if (source === "device-active-energy-fallback") return uk
    ? "BodyCast не зміг оцінити енергію; production використав активні ккал пристрою Garmin як fallback (garmin-fallback / device estimate)."
    : "BodyCast could not estimate energy; production used Garmin device active kcal as fallback (garmin-fallback / device estimate).";
  return uk ? "Немає даних для оцінки BodyCast або енергії пристрою." : "Neither a BodyCast estimate nor device energy is available.";
}

function formatInstant(value: string, intlLocale: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale, {
    timeZone: DEFAULT_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date);
}

function Instant({ value, intlLocale }: { value: string; intlLocale: string }) {
  return <time dateTime={value}>{formatInstant(value, intlLocale)}</time>;
}

function NumberValue({ value, intlLocale }: { value: number; intlLocale: string }) {
  return <span>{new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 3 }).format(value)}</span>;
}

function CalorieValue({ value, intlLocale }: { value: number; intlLocale: string }) {
  return <span>{formatTrainingKcal(value, intlLocale)}</span>;
}

function Field({ label, children, featured }: { label: string; children: ReactNode; featured?: boolean }) {
  return <div className={featured ? `${styles.field} ${styles.fieldFeatured}` : styles.field}><dt>{label}</dt><dd>{children}</dd></div>;
}

function CodeMeaning({ value, uk }: { value: string; uk?: string }) {
  return <span className={styles.codeMeaning}>{uk ?? value}</span>;
}

function Interval({ value, intlLocale, uk }: {
  value: { startAt: string; endAt: string } | null;
  intlLocale: string;
  uk: boolean;
}) {
  return value === null ? <span className={styles.muted}>—</span> : (
    <span className={styles.interval}>
      <span>{uk ? "Від" : "From"}: <Instant value={value.startAt} intlLocale={intlLocale} /></span>
      <span>{uk ? "До" : "To"}: <Instant value={value.endAt} intlLocale={intlLocale} /></span>
    </span>
  );
}

function Section({ title, subtitle, icon, children, tone }: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  children: ReactNode;
  tone?: "info" | "neutral";
}) {
  return (
    <section className={`${styles.panel} ${tone === "info" ? styles.panelInfo : ""}`}>
      <header className={styles.panelHeader}>
        <div className={styles.sectionHeadingRow}>
          {icon}
          <div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
        </div>
      </header>
      <div className={styles.panelBody}>{children}</div>
    </section>
  );
}

export function StepperDiagnosticClient({ workoutId }: { workoutId: string }) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const searchParams = useSearchParams();
  const trainingHref = trainingReturnHref(searchParams.get("returnTo"));
  const [diagnostic, setDiagnostic] = useState<StepperWorkoutDiagnosticV7 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshPending, setRefreshPending] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void Promise.resolve().then(() => {
    if (!active) return;
    setLoading(true);
    setError(null);
    setRefreshPending(false);
    setDiagnostic(null);
    void fetchCurrentModelRead(`/api/v1/workouts/${encodeURIComponent(workoutId)}/stepper-diagnostic`, {
      signal: controller.signal,
      onPending: () => { if (active) setRefreshPending(true); },
    })
      .then(async (response) => {
        const body = await response.json() as DiagnosticResponse;
        if (!response.ok || !body.diagnostic) throw new Error(body.error ?? "internal_error");
        if (active) {
          setDiagnostic(body.diagnostic);
          setError(null);
          setRefreshPending(false);
        }
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setDiagnostic(null);
        const code = reason instanceof Error ? reason.message : "internal_error";
        const pending = reason instanceof ModelRefreshPendingError
          || code === "training_refresh_pending" || code === "model_refresh_pending";
        setRefreshPending(pending);
        if (pending) {
          setError(uk ? "Розрахунок ще оновлюється. Можна повторити перевірку." : "The calculation is still updating. You can check again.");
          return;
        }
        setError(code === "not_found" ? (uk ? "Тренування не знайдено." : "Workout not found.")
          : code === "not_stair_workout" ? (uk ? "Це тренування не належить до Stair Climbing." : "This workout is not a Stair Climbing event.")
            : (uk ? "Не вдалося завантажити діагностику." : "Could not load diagnostics."));
      })
      .finally(() => { if (active) setLoading(false); });
    });
    return () => { active = false; controller.abort(); };
  }, [uk, workoutId, readAttempt]);

  const steps = diagnostic?.bracketedSteps;
  const intervalEvidence = hasIntervalEvidence(steps) ? steps : null;
  const intervalEvidenceAvailable = intervalEvidence !== null;
  const hr = diagnostic?.heartRate;
  const topology = hr?.samplingTopology;

  return (
    <main className={styles.page}>
      <TrainingSubpageNav uk={uk} />
      <header className={styles.header}>
        <div className={styles.headerTitleGroup}>
          <StepperMotionIcon title={uk ? "Діагностика тренування на степері" : "Stepper workout diagnostics"} />
          <div>
            <p className={styles.eyebrow}>{uk ? "Тренування · фактичні джерела" : "Workout · observed sources"}</p>
            <h1>{uk ? "Діагностика степера" : "Stepper diagnostics"}</h1>
            <p className={styles.intro}>{uk ? "Факти тренування, кроки за інтервалами активності, енергія пристрою та структура зразків пульсу." : "Workout facts, steps from activity intervals, device energy, and heart-rate sampling."}</p>
          </div>
        </div>
        <div className={styles.headerActions}>
          <Link className={styles.secondaryButton} href="/history">{uk ? "Історія" : "History"}</Link>
          <Link className={styles.secondaryButton} href={trainingHref}>{uk ? "← Назад до тренувань" : "← Back to Training"}</Link>
        </div>
      </header>

      {loading && <p className={styles.loading} role="status">{refreshPending ? (uk ? "Оновлення розрахунку. Перевіряємо готовність…" : "Calculation updating. Checking readiness…") : (uk ? "Завантаження діагностики…" : "Loading diagnostics…")}</p>}
      {error && <p className={refreshPending ? styles.loading : styles.error} role={refreshPending ? "status" : "alert"}>{error}</p>}
      {error && !loading && <button type="button" onClick={() => setReadAttempt((value) => value + 1)}>{uk ? "Повторити перевірку" : "Check again"}</button>}

      {diagnostic && (
        <div className={styles.stack}>
          <Section title={uk ? "Тренування" : "Workout"} subtitle={uk ? "Канонічний тип і записаний інтервал" : "Canonical type and recorded interval"} tone="info">
            <dl className={styles.fieldGrid}>
              <Field label={uk ? "Тип тренування" : "Workout type"}><CodeMeaning value={diagnostic.workout.canonicalWorkoutType ?? "null"} uk={uk && diagnostic.workout.canonicalWorkoutType === "Stair Climbing" ? "Степер" : undefined} /></Field>
              <Field label={uk ? "Початок" : "Start"}><Instant value={diagnostic.workout.startAt} intlLocale={intlLocale} /></Field>
              <Field label={uk ? "Завершення" : "End"}><Instant value={diagnostic.workout.endAt} intlLocale={intlLocale} /></Field>
              <Field label={uk ? "Тривалість · хв" : "Duration · min"}>{diagnostic.workout.durationMinutes === null ? "—" : <NumberValue value={diagnostic.workout.durationMinutes} intlLocale={intlLocale} />}</Field>
            </dl>
          </Section>

          <Section title={uk ? "Кроки за інтервалами" : "Steps from intervals"} subtitle={uk ? "Кроки з інтервалів активності, що збігаються з тренуванням" : "Steps from activity intervals overlapping the workout"}>
            <div className={styles.statusRow}>
              <span className={intervalEvidenceAvailable ? styles.badgeSuccess : styles.badgeWarning}>
                {intervalEvidenceAvailable ? (uk ? "Доступно" : "Available") : (uk ? "Недоступно" : "Unavailable")}
              </span>
              {!intervalEvidenceAvailable && <span>{uk ? "Немає інтервалів кроків у межах тренування" : "No step intervals overlap the workout"}</span>}
            </div>
            <dl className={styles.fieldGrid}>
              <Field label={uk ? "Покриття інтервалами кроків" : "Step interval coverage"}>{intervalEvidence ? new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(intervalEvidence.intervalCoveragePercent) + "%" : "—"}</Field>
              <Field label={uk ? "Кроки у виміряних частинах" : "Steps in observed portions"}>{intervalEvidence ? <NumberValue value={intervalEvidence.observedIntervalStepCount} intlLocale={intlLocale} /> : "—"}</Field>
              <Field label={uk ? "Оцінка кроків за тренування" : "Estimated workout steps"}>{intervalEvidence?.derivedStepDelta ? <NumberValue value={intervalEvidence.derivedStepDelta.value} intlLocale={intlLocale} /> : "—"}</Field>
              <Field label={uk ? "Темп · кроків/хв" : "Rate · steps/min"}>{intervalEvidence?.derivedStepRatePerMinute ? <NumberValue value={intervalEvidence.derivedStepRatePerMinute.value} intlLocale={intlLocale} /> : "—"}</Field>
            </dl>
          </Section>

          <Section title={uk ? "Активна енергія" : "Active energy"} subtitle={uk ? "HR оцінка застосовується лише з персональною калібровкою MS100; Garmin наведений окремо" : "HR affects the estimate only with personal MS100 calibration; Garmin is shown separately"}>
            <div className={styles.statusRow}>
              <span className={diagnostic.activeEnergyResolution.selected.source === "hr-calibrated-ms100" ? styles.badgeSuccess : diagnostic.activeEnergyResolution.selected.source === "none" ? styles.badgeMuted : styles.badgeWarning}>
                {selectedEnergyText(diagnostic.activeEnergyResolution.selected.source, uk)}
              </span>
            </div>
            <dl className={styles.fieldGrid}>
              <Field featured label={uk ? "Використано в розрахунку · активні ккал" : "Used in model · active kcal"}>
                {diagnostic.activeEnergyResolution.selected.availability === "available"
                  ? <CalorieValue value={diagnostic.activeEnergyResolution.selected.valueKcal} intlLocale={intlLocale} />
                  : <span className={styles.muted}>{uk ? "Недоступно" : "Unavailable"}</span>}
              </Field>
              <Field label={uk ? "Механічна оцінка · активні ккал" : "Mechanical estimate · active kcal"}>
                {diagnostic.programEnergy.availability === "available" && diagnostic.programEnergy.estimatedActiveKcal !== null
                  ? <CalorieValue value={diagnostic.programEnergy.estimatedActiveKcal} intlLocale={intlLocale} />
                  : <span className={styles.muted}>{uk ? "Недоступно" : "Unavailable"}</span>}
              </Field>
              <Field label={uk ? "Межі механічної оцінки · ккал" : "Mechanical estimate range · kcal"}>
                {diagnostic.programEnergy.lowerBoundKcal !== null && diagnostic.programEnergy.upperBoundKcal !== null
                  ? <span className={styles.valueRange}><CalorieValue value={diagnostic.programEnergy.lowerBoundKcal} intlLocale={intlLocale} /><span>–</span><CalorieValue value={diagnostic.programEnergy.upperBoundKcal} intlLocale={intlLocale} /></span>
                  : "—"}
              </Field>
              <Field label={uk ? "Оцінка пристрою · активні ккал" : "Device estimate · active kcal"}>
                {diagnostic.deviceEnergy.availability === "available"
                  ? <CalorieValue value={diagnostic.deviceEnergy.valueKcal} intlLocale={intlLocale} />
                  : <span className={styles.muted}>{uk ? "Недоступно" : "Unavailable"}</span>}
              </Field>
              <Field label={uk ? "Тип енергії пристрою" : "Device energy semantics"}>
                {diagnostic.deviceEnergy.availability === "available"
                  ? <CodeMeaning value={diagnostic.deviceEnergy.semantics} uk={diagnostic.deviceEnergy.semantics === "active" ? (uk ? "Активна енергія" : "Active energy") : (uk ? "Загальна енергія" : "Gross energy")} />
                  : "—"}
              </Field>
            </dl>
            <p className={styles.muted}>
              {selectedEnergyNote(diagnostic.activeEnergyResolution.selected.source, uk)}
            </p>
          </Section>

          <Section title={uk ? "Пульс" : "Heart rate"} subtitle={uk ? "Статистика описує лише наявні зразки; це не середній пульс за часом" : "Statistics describe observed samples only; this is not a time-weighted mean"} icon={<HeartPulseInlineIcon />}>
            <div className={styles.statusRow}><span className={hr?.availability === "loaded" ? styles.badgeInfo : styles.badgeMuted}>{hr?.availability === "loaded" ? (uk ? "Завантажено" : "Loaded") : (uk ? "Недоступно" : "Unavailable")}</span></div>
            <dl className={styles.fieldGrid}>
              <Field label={uk ? "Середнє спостережених зразків · bpm" : "Observed sample mean · bpm"}>{hr?.summary === null || hr?.summary === undefined ? "—" : <NumberValue value={hr.summary.sampleMeanBpm} intlLocale={intlLocale} />}</Field>
              <Field label={uk ? "Максимум серед зразків · bpm" : "Maximum observed · bpm"}>{hr?.summary === null || hr?.summary === undefined ? "—" : <NumberValue value={hr.summary.maxObservedBpm} intlLocale={intlLocale} />}</Field>
            </dl>
            {topology === null || topology === undefined ? (
              <p className={styles.muted}>{uk ? "Топологія зразків недоступна." : "Sampling topology is unavailable."}</p>
            ) : (
              <div className={styles.topology}>
                <div className={styles.topologyRow}><strong>{uk ? "Охоплений зразками проміжок" : "Sampled span"}</strong><Interval value={topology.sampledSpan} intlLocale={intlLocale} uk={uk} /></div>
              </div>
            )}
          </Section>

          <Section title={uk ? "Обладнання" : "Equipment"}><p>DOMYOS MS100 · {uk ? "фіксована конфігурація" : "fixed configuration"}</p></Section>
        </div>
      )}
    </main>
  );
}
