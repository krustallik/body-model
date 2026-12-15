"use client";

import { useState } from "react";
import {
  calculateLoadAccountingV1,
  LEGACY_LOAD_CONFIGS_V1,
  loadConfigV1Schema,
  type LoadConfigV1,
} from "@/modules/training/load-accounting-v1";
import { RESISTANCE, type ResistanceType } from "@/modules/training/training.constants";
import { parseTrainingDecimal } from "@/modules/training/parse-training-decimal";
import { readApiError, resistanceEquipmentLabel } from "./training-labels";
import styles from "./training.module.css";

type ConfigMode =
  | "external-per-side"
  | "external-whole-setup"
  | "band-logged-side"
  | "band-each-side"
  | "bodyweight-per-movement"
  | "bodyweight-per-side";

const EXAMPLE_LOCAL_DATE = "2026-10-01";
const EXAMPLE_REPS = 12;
const EXAMPLE_LOAD_KG = 20;
const EXAMPLE_BODYWEIGHT_KG = 80;

function matchesResistance(config: LoadConfigV1 | null, resistanceType: ResistanceType): boolean {
  return config !== null && (
    (resistanceType === RESISTANCE.EXTERNAL_WEIGHT && config.resistanceType === "external")
    || (resistanceType === RESISTANCE.RESISTANCE_BAND && config.resistanceType === "band-nominal")
    || (resistanceType === RESISTANCE.BODYWEIGHT && config.resistanceType === "bodyweight")
    || (resistanceType === RESISTANCE.ASSISTANCE && config.resistanceType === "bodyweight")
  );
}

function legacyDefaultFor(stableKey: string | null | undefined): LoadConfigV1 | null {
  if (!stableKey || !Object.hasOwn(LEGACY_LOAD_CONFIGS_V1, stableKey)) return null;
  return LEGACY_LOAD_CONFIGS_V1[stableKey as keyof typeof LEGACY_LOAD_CONFIGS_V1] ?? null;
}

function modeFor(config: LoadConfigV1 | null, resistanceType: ResistanceType): ConfigMode {
  if (config && matchesResistance(config, resistanceType)) {
    if (config.accountingKind === "external-per-implement-per-side"
        || config.accountingKind === "external-per-implement-pair-per-side"
        || config.accountingKind === "external-per-implement-per-movement") return "external-per-side";
    if (config.accountingKind === "external-complete-setup-per-movement") return "external-whole-setup";
    if (config.accountingKind === "band-nominal-per-logged-side") return "band-logged-side";
    if (config.accountingKind === "band-nominal-per-side") return "band-each-side";
    if (config.accountingKind === "bodyweight-reference-per-side") return "bodyweight-per-side";
    if (config.accountingKind === "bodyweight-reference-per-movement") return "bodyweight-per-movement";
  }
  if (resistanceType === RESISTANCE.RESISTANCE_BAND) return "band-logged-side";
  if (resistanceType === RESISTANCE.BODYWEIGHT || resistanceType === RESISTANCE.ASSISTANCE) return "bodyweight-per-movement";
  return "external-whole-setup";
}

function initialLoadedSides(config: LoadConfigV1 | null, resistanceType: ResistanceType): 1 | 2 {
  if (!config || !matchesResistance(config, resistanceType)) return 2;
  if (config.accountingKind === "external-per-implement-per-movement") return config.implementsPerMovement;
  return config.loadedSides;
}

function defaultEquipment(resistanceType: ResistanceType): string {
  if (resistanceType === RESISTANCE.RESISTANCE_BAND) return "resistance-band";
  if (resistanceType === RESISTANCE.BODYWEIGHT || resistanceType === RESISTANCE.ASSISTANCE) return "bodyweight";
  return "external-load";
}

function makeConfig(input: {
  mode: ConfigMode;
  configVersion: string;
  inventoryCount: 1 | 2;
  loadedSides: 1 | 2;
  execution: "simultaneous" | "alternating" | "unilateral";
  bodyweightFraction: number;
  equipmentId: string;
  setupId: string;
}): unknown {
  const common = {
    schemaVersion: 1 as const,
    configVersion: input.configVersion,
    inventoryCount: input.inventoryCount,
    loadedSides: input.loadedSides,
    execution: input.execution,
    equipment: { equipmentId: input.equipmentId, setupId: input.setupId },
  };
  if (input.mode === "external-per-side") {
    if (input.execution === "simultaneous") return {
      ...common,
      accountingKind: "external-per-implement-per-movement",
      resistanceType: "external",
      loadInput: "per-implement-kg",
      repsMeaning: "per-movement",
      implementsPerMovement: input.loadedSides,
    };
    return {
      ...common,
      accountingKind: "external-per-implement-per-side",
      resistanceType: "external",
      loadInput: "per-implement-kg",
      repsMeaning: "per-side",
    };
  }
  if (input.mode === "external-whole-setup") return {
    ...common,
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  };
  if (input.mode === "band-logged-side") return {
    ...common,
    accountingKind: "band-nominal-per-logged-side",
    resistanceType: "band-nominal",
    loadInput: "nominal-kg-per-logged-side",
    repsMeaning: "per-logged-side",
  };
  if (input.mode === "band-each-side") return {
    ...common,
    accountingKind: "band-nominal-per-side",
    resistanceType: "band-nominal",
    loadInput: "nominal-kg-per-logged-side",
    repsMeaning: "per-side",
  };
  if (input.mode === "bodyweight-per-side") return {
    ...common,
    accountingKind: "bodyweight-reference-per-side",
    resistanceType: "bodyweight",
    loadInput: "bodyweight-reference",
    repsMeaning: "per-side",
    bodyweightFraction: input.bodyweightFraction,
  };
  return {
    ...common,
    accountingKind: "bodyweight-reference-per-movement",
    resistanceType: "bodyweight",
    loadInput: "bodyweight-reference",
    repsMeaning: "per-movement",
    bodyweightFraction: input.bodyweightFraction,
  };
}

function formatNumber(value: number, uk: boolean): string {
  return new Intl.NumberFormat(uk ? "uk-UA" : "en-GB", { maximumFractionDigits: 2 }).format(value);
}

function exampleResult(config: LoadConfigV1) {
  const bandPerSide = config.accountingKind === "band-nominal-per-side";
  const result = calculateLoadAccountingV1({
    localDate: EXAMPLE_LOCAL_DATE,
    exercises: [{
      identity: { status: "unverified", stableKey: null },
      resistanceHint: config.resistanceType,
      configSnapshot: config,
      sets: [{
        reps: EXAMPLE_REPS,
        weightKg: EXAMPLE_LOAD_KG,
        bandNominalResistanceKg: EXAMPLE_LOAD_KG,
        override: null,
      }],
    }],
    bodyweightReference: config.resistanceType === "bodyweight" ? {
      status: "observed",
      valueKg: EXAMPLE_BODYWEIGHT_KG,
      localDate: EXAMPLE_LOCAL_DATE,
      source: "apple-health-shortcut",
      sourceId: "ui-example",
    } : undefined,
  });

  if (config.resistanceType === "external") {
    return { kind: "external" as const, value: result.externalLoadVolume.value };
  }
  if (config.resistanceType === "band-nominal") {
    return bandPerSide
      ? { kind: "band-sides" as const, left: result.bandNominalIndex.leftSide.value, right: result.bandNominalIndex.rightSide.value }
      : { kind: "band" as const, value: result.bandNominalIndex.perLoggedSide.value };
  }
  return { kind: "bodyweight" as const, value: result.bodyweight.referenceVolume.value };
}

export function ExerciseLoadConfigEditor({
  catalogId,
  configuration,
  resistanceType,
  stableKey,
  exerciseName,
  uk,
  onSaved,
}: {
  catalogId: number;
  configuration: unknown | null | undefined;
  resistanceType: ResistanceType;
  stableKey?: string | null;
  exerciseName?: string | null;
  uk: boolean;
  onSaved: (configuration: LoadConfigV1 | null) => void;
}) {
  const parsedCurrent = loadConfigV1Schema.safeParse(configuration);
  const current = parsedCurrent.success ? parsedCurrent.data : null;
  const legacyDefault = legacyDefaultFor(stableKey);
  const displayedConfig = current ?? legacyDefault;
  const displayedBodyweightFraction = displayedConfig?.resistanceType === "bodyweight"
    ? displayedConfig.bodyweightFraction
    : undefined;
  const requiresExplicitBodyweightShare = resistanceType === RESISTANCE.BODYWEIGHT
    && typeof displayedBodyweightFraction !== "number";
  const [mode, setMode] = useState<ConfigMode>(() => modeFor(displayedConfig, resistanceType));
  const inventoryCount = displayedConfig?.inventoryCount ?? 1;
  const [loadedSides, setLoadedSides] = useState<1 | 2>(initialLoadedSides(displayedConfig, resistanceType));
  const execution = displayedConfig?.execution ?? "simultaneous";
  const [bodyweightFractionPercent, setBodyweightFractionPercent] = useState(() => requiresExplicitBodyweightShare
    ? ""
    : String(100 * (typeof displayedBodyweightFraction === "number"
      ? displayedBodyweightFraction
      : 1)));
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const modeLabels: Record<ConfigMode, [string, string]> = {
    "external-per-side": ["Вага одного снаряда", "Weight of one implement"],
    "external-whole-setup": ["Сумарна вага за рух", "Combined load for the movement"],
    "band-logged-side": ["Опір на сторону підходу", "Resistance for the logged side"],
    "band-each-side": ["Опір кожної сторони", "Resistance on each side"],
    "bodyweight-per-movement": ["Маса на один рух", "Body mass per movement"],
    "bodyweight-per-side": ["Маса на кожну сторону", "Body mass per side"],
  };

  function selectedConfig(configVersion: string): LoadConfigV1 | null {
    const parsedPercent = parseTrainingDecimal(bodyweightFractionPercent);
    const effectiveExecution = execution;
    const requiredInventory = mode === "external-per-side" && effectiveExecution === "simultaneous"
      ? loadedSides
      : 1;
    const derivedInventory = Math.max(inventoryCount, requiredInventory) as 1 | 2;
    const equipmentSetup = matchesResistance(displayedConfig, resistanceType)
      ? displayedConfig!.equipment
      : { equipmentId: defaultEquipment(resistanceType), setupId: mode };
    const preserveMovementConfig = mode === "external-per-side"
      && displayedConfig?.accountingKind === "external-per-implement-per-movement"
      && loadedSides === initialLoadedSides(displayedConfig, resistanceType);
    const preserveLegacySideConfig = mode === "external-per-side"
      && (displayedConfig?.accountingKind === "external-per-implement-per-side"
        || displayedConfig?.accountingKind === "external-per-implement-pair-per-side")
      && loadedSides === displayedConfig.loadedSides;
    const candidate = preserveMovementConfig || preserveLegacySideConfig
      ? { ...displayedConfig, configVersion }
      : makeConfig({
        mode,
        configVersion,
        inventoryCount: derivedInventory,
        loadedSides,
        execution: effectiveExecution,
        bodyweightFraction: parsedPercent / 100,
        equipmentId: equipmentSetup.equipmentId,
        setupId: equipmentSetup.setupId,
      });
    const parsed = loadConfigV1Schema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  }

  const previewConfig = selectedConfig("training-ui-example");
  const preview = previewConfig ? exampleResult(previewConfig) : null;
  const resistanceEquipment = resistanceEquipmentLabel(uk, stableKey, exerciseName);
  const previewBodyweightFraction = previewConfig?.resistanceType === "bodyweight" && typeof previewConfig.bodyweightFraction === "number"
    ? previewConfig.bodyweightFraction : 1;
  const number = (value: number | null) => value === null ? null : formatNumber(value, uk);
  const pairLabel = previewConfig?.equipment.equipmentId === "dumbbell"
    ? uk ? "2 гантелі по 20 кг" : "2 dumbbells at 20 kg"
    : uk ? "Пара снарядів по 20 кг" : "Pair of implements at 20 kg";
  const unilateralPair = previewConfig?.accountingKind === "external-per-implement-pair-per-side";
  const previewLine = preview && previewConfig
    ? preview.kind === "external"
      ? uk
        ? mode === "external-per-side"
          ? unilateralPair
            ? pairLabel + " × 12 повторів на кожну сторону (2 сторони) → " + number(preview.value) + " кг·повторів"
            : loadedSides === 2 && execution === "simultaneous"
            ? pairLabel + " × 12 повторів → " + number(preview.value) + " кг·повторів"
            : "20 кг за снаряд × 12 повторів → " + number(preview.value) + " кг·повторів"
          : `20 кг сумарної ваги × 12 повторів → ${number(preview.value)} кг·повторів`
        : mode === "external-per-side"
          ? unilateralPair
            ? pairLabel + " × 12 reps per side (both sides) → " + number(preview.value) + " kg·reps"
            : loadedSides === 2 && execution === "simultaneous"
            ? pairLabel + " × 12 reps → " + number(preview.value) + " kg·reps"
            : "20 kg per implement × 12 reps → " + number(preview.value) + " kg·reps"
          : `20 kg combined load × 12 reps → ${number(preview.value)} kg·reps`
      : preview.kind === "band"
        ? uk ? `${resistanceEquipment}: 20 кг × 12 повторів → ${number(preview.value)} кг·повторів` : `${resistanceEquipment}: 20 kg × 12 reps → ${number(preview.value)} kg·reps`
        : preview.kind === "band-sides"
          ? uk ? `${resistanceEquipment}: 20 кг на кожну сторону × 12 повторів → ${number((preview.left ?? 0) + (preview.right ?? 0))} кг·повторів сумарно (по ${number(preview.left)} на сторону)` : `${resistanceEquipment}: 20 kg per side × 12 reps → ${number((preview.left ?? 0) + (preview.right ?? 0))} kg·reps total (${number(preview.left)} per side)`
          : uk
            ? `Умовний приклад: 80 кг × ${formatNumber(previewBodyweightFraction * 100, true)}% маси × 12${mode === "bodyweight-per-side" ? ` однакових повторів × ${loadedSides} стор.` : " рухів"} → ${number(preview.value)} референсних кг·повторів`
            : `Example: 80 kg × ${formatNumber(previewBodyweightFraction * 100, false)}% body mass × 12${mode === "bodyweight-per-side" ? ` equal reps × ${loadedSides} sides` : " movements"} → ${number(preview.value)} reference kg·reps`
    : null;

  const explanation = mode === "external-whole-setup"
    ? uk
      ? "Введіть сумарну вагу снарядів за один повтор. Наприклад, пара гантелей по 20 кг = 40 кг. Повтори вводяться один раз за весь підхід."
      : "Enter the combined implement weight for one rep. For example, two 20 kg dumbbells = 40 kg. Enter reps once for the whole set."
    : mode === "external-per-side"
      ? uk
        ? unilateralPair
          ? "Введіть вагу однієї гантелі та повтори на кожну сторону. Приклад враховує обидві гантелі й обидві сторони."
          : loadedSides === 2 && execution === "simultaneous"
          ? "Введіть вагу одного снаряда з пари. Облік автоматично врахує обидва снаряди; повтори вводяться один раз за весь підхід."
          : "Введіть вагу одного снаряда. Повтори вводяться один раз за весь підхід; правило вправи врахує її налаштування."
        : unilateralPair
          ? "Enter the weight of one dumbbell and reps per side. The example counts both dumbbells and both sides."
          : loadedSides === 2 && execution === "simultaneous"
          ? "Enter the weight of one implement from a pair. Both implements are counted automatically; enter reps once for the whole set."
          : "Enter the weight of one implement. Enter reps once for the whole set; the exercise rule accounts for its setup."
      : mode === "band-logged-side"
        ? uk ? "Значення для блока або резинок обліковується окремо від зовнішньої ваги: введене значення × записані повтори." : "Cable and resistance-band values are accounted separately from external load: the entered value × logged reps."
        : mode === "band-each-side"
          ? uk ? "Одне введене число повторів застосовується однаково ліворуч і праворуч; приклад показує сумарний внесок обох сторін." : "The entered rep count applies equally to the left and right; the example shows their combined contribution."
          : mode === "bodyweight-per-side"
            ? uk ? "Одне число повторів застосовується однаково до кожної навантаженої сторони. Еквівалент маси рахується лише з явно налаштованою часткою." : "The same entered rep count applies to each loaded side. A body-mass equivalent is calculated only when an explicit share is configured."
            : uk ? "Еквівалент референсної маси застосовується до руху лише за явно налаштованою часткою; без неї рахуються тільки підходи й повторення." : "A reference body-mass equivalent is applied to a movement only when an explicit share is configured; otherwise only sets and reps are counted.";

  async function save(next: unknown | null) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/v1/training/exercises/${catalogId}/load-accounting`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ loadAccountingConfig: next }),
      });
      if (!response.ok) {
        setError(await readApiError(response, uk));
        return;
      }
      const parsed = next === null ? null : loadConfigV1Schema.parse(next);
      onSaved(parsed);
      setExpanded(false);
    } catch {
      setError(uk ? "Не вдалося зберегти налаштування навантаження." : "Could not save load settings.");
    } finally {
      setBusy(false);
    }
  }

  function saveSelected() {
    const config = selectedConfig(`training-ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    if (!config) {
      setError(uk
        ? "Введіть частку маси від 1% до 100%, щоб зберегти правило обліку ваги тіла."
        : "Enter a body mass share from 1% to 100% to save the bodyweight accounting rule.");
      return;
    }
    void save(config);
  }

  return (
    <section className={styles.loadConfigEditor}>
      <button type="button" className={styles.loadConfigToggle} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
        {expanded ? (uk ? "Згорнути налаштування навантаження" : "Hide load settings") : (uk ? "Як враховувати навантаження" : "How load is accounted")}
      </button>
      {expanded && (
        <div className={styles.loadConfigBody}>
          <label className={styles.field}>
            <span>{uk ? "Що означає введена вага?" : "What does the entered load mean?"}</span>
            <select value={mode} onChange={(event) => setMode(event.target.value as ConfigMode)}>
              {(resistanceType === RESISTANCE.EXTERNAL_WEIGHT
                ? ["external-whole-setup", "external-per-side"] as const
                : resistanceType === RESISTANCE.RESISTANCE_BAND
                  ? ["band-logged-side", "band-each-side"] as const
                  : ["bodyweight-per-movement", "bodyweight-per-side"] as const
              ).map((value) => <option key={value} value={value}>{modeLabels[value][uk ? 0 : 1]}</option>)}
            </select>
          </label>

          {mode === "external-per-side" && execution === "simultaneous" && (
            <label className={styles.field}>
              <span>{uk ? "Скільки снарядів у русі?" : "How many implements are used?"}</span>
              <select value={loadedSides} onChange={(event) => setLoadedSides(Number(event.target.value) as 1 | 2)}>
                <option value={1}>{uk ? "1 снаряд" : "1 implement"}</option>
                <option value={2}>{uk ? "Пара — 2 снаряди" : "Pair — 2 implements"}</option>
              </select>
            </label>
          )}
          {mode === "bodyweight-per-side" && (
            <label className={styles.field}>
              <span>{uk ? "Скільки боків враховувати однаково?" : "How many sides count equally?"}</span>
              <select value={loadedSides} onChange={(event) => setLoadedSides(Number(event.target.value) as 1 | 2)}>
                <option value={1}>{uk ? "1 сторона" : "1 side"}</option>
                <option value={2}>{uk ? "2 сторони" : "2 sides"}</option>
              </select>
            </label>
          )}

          {mode.startsWith("bodyweight-") && (
            <label className={styles.field}>
              <span>{uk ? "Яку частку маси враховувати?" : "What share of body mass should count?"}</span>
              <div className={styles.loadConfigPercentField}>
                <input
                  type="text"
                  inputMode="decimal"
                  value={bodyweightFractionPercent}
                  onChange={(event) => setBodyweightFractionPercent(event.target.value)}
                  aria-label={uk ? "Частка маси у відсотках" : "Body mass share percent"}
                  aria-describedby="load-config-bodyweight-help"
                />
                <span aria-hidden="true">%</span>
              </div>
              <span id="load-config-bodyweight-help" className={styles.loadConfigNote}>
                {requiresExplicitBodyweightShare
                  ? uk
                    ? "Частка не підставляється автоматично. Задайте її лише за власним обґрунтованим правилом; інакше рахуються тільки підходи й повторення."
                    : "No share is assumed automatically. Enter one only if you use an explicit, justified rule; otherwise only sets and reps are counted."
                  : uk
                    ? "Це явно налаштована оцінка, а не виміряний опір руху."
                    : "This is an explicitly configured estimate, not measured movement resistance."}
              </span>
            </label>
          )}

          <p className={styles.loadConfigExplanation}>{explanation}</p>
          {previewLine
            ? <p className={styles.loadConfigPreview} aria-live="polite" aria-atomic="true">{previewLine}</p>
            : <p className={styles.loadConfigPreview} role="status">{requiresExplicitBodyweightShare
              ? (uk ? "Без явно налаштованої частки враховуються лише підходи й повторення." : "Without an explicit body-mass share, only sets and reps are counted.")
              : (uk ? "Приклад недоступний. Перевірте вибране правило." : "Example unavailable. Check the selected rule.")}</p>}

          <p className={styles.loadConfigNote}>
            {uk
              ? "Зміна правила стосується майбутніх програмних знімків. Завершені тренування зберігають правило, з яким їх було записано."
              : "This rule applies to future program snapshots. Completed workouts keep the rule captured when they were recorded."}
          </p>
          {current
            ? <p className={styles.loadConfigCurrent}>{uk ? "Для каталогу вже є збережене власне правило." : "A custom rule is saved for this catalog exercise."}</p>
            : legacyDefault && <p className={styles.loadConfigNote}>{uk ? "Зараз діє базове правило цієї вправи." : "The exercise's built-in rule is currently in use."}</p>}
          {error && <p className={styles.accountingError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            {current && <button type="button" className={styles.textButton} disabled={busy} onClick={() => { if (window.confirm(uk ? "Очистити власне правило для цієї вправи?" : "Clear the custom rule for this exercise?")) void save(null); }}>{uk ? "Очистити власне правило" : "Clear custom rule"}</button>}
            <button type="button" className={styles.primaryButton} disabled={busy} onClick={saveSelected}>
              {busy ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти правило" : "Save load rule")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
