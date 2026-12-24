import {
  setExecutionOverrideReadSchema,
  setExecutionOverrideV2Schema,
  signedAssistanceForUi,
} from "@/modules/training/load-accounting-v1";
import { parseTrainingDecimal } from "@/modules/training/parse-training-decimal";
import { bandResistanceMayBeUnspecified, RESISTANCE, TRAINING_LIMITS } from "@/modules/training/training.constants";
import { setExecutionOverrideWriteSchema } from "@/modules/training/training.schema";
import type { StrengthSessionExerciseDto, StrengthSetDto } from "@/modules/training/training.types";
import type { SetDraft } from "./training-exercise-workspace";
import { resistanceRequiredMessage } from "./training-labels";

export type SetDraftPayload =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; message: string };

type Override = Record<string, unknown>;

const typed = (value: number | null | undefined): string => value == null ? "" : String(value);

/** The set form filled with a stored set, to edit it. */
export function draftOfStoredSet(set: StrengthSetDto): SetDraft {
  const parsed = setExecutionOverrideReadSchema.safeParse(set.loadAccountingOverride);
  const override = parsed.success ? parsed.data : null;
  return {
    reps: String(set.reps),
    asymmetricRepsEnabled: override?.reps !== undefined,
    leftReps: typed(override?.reps?.left),
    rightReps: typed(override?.reps?.right),
    weightKg: typed(set.weightKg),
    additionalLoadKg: typed(override?.additionalLoadKg),
    assistanceLoadKgSigned: typed(signedAssistanceForUi(set.loadAccountingOverride)),
    bandNominalResistanceKg: typed(set.bandNominalResistanceKg),
    rir: typed(set.rir),
    comment: set.comment ?? "",
  };
}

const present = (value: Override | null): Override | null => value && Object.keys(value).length > 0 ? value : null;

/** What the person typed in the set form, checked and turned into the body of a set request. */
export function buildSetDraftPayload(input: {
  exercise: Pick<StrengthSessionExerciseDto, "resistanceType" | "stableKey" | "snapshotExerciseName">;
  /** The stored set being edited; null for a new one. */
  editingSet: StrengthSetDto | null;
  draft: SetDraft;
  /** The additional load of an edited set was changed by hand, not only shown rounded. */
  additionalLoadTouched: boolean;
  /** Send null for the load kinds the exercise does not use. */
  clearOtherLoads: boolean;
  uk: boolean;
}): SetDraftPayload {
  const { exercise, editingSet, draft, uk } = input;
  const refuse = (ukText: string, enText: string): SetDraftPayload => ({ ok: false, message: uk ? ukText : enText });
  const maxLoad = TRAINING_LIMITS.maxLoadKg;

  const reps = Number(draft.reps);
  if (!Number.isFinite(reps) || reps < 1) return refuse("Вкажіть кількість повторень.", "Enter reps.");
  const left = Number(draft.leftReps);
  const right = Number(draft.rightReps);
  if (draft.asymmetricRepsEnabled
      && (!Number.isInteger(left) || left < 0 || !Number.isInteger(right) || right < 0 || left + right === 0)) {
    return refuse("Вкажіть цілі повтори для обох сторін.", "Enter whole-number reps for each side.");
  }
  const rir = draft.rir.trim() === "" ? null : Number(draft.rir);
  const payload: Record<string, unknown> = { reps, comment: draft.comment.trim() || null, rir };

  const storedOverride = editingSet?.loadAccountingOverride ?? null;
  const parsedOverride = setExecutionOverrideReadSchema.safeParse(storedOverride);
  const original: Override | null = parsedOverride.success ? parsedOverride.data : null;
  const originalReps = parsedOverride.success ? parsedOverride.data.reps : undefined;
  const repsChanged = draft.asymmetricRepsEnabled
    ? originalReps?.left !== left || originalReps.right !== right
    : originalReps !== undefined;
  const next: Override = { ...original };
  if (draft.asymmetricRepsEnabled) next.reps = { kind: "asymmetric-per-side", left, right };
  else delete next.reps;
  let loadChanged = false;

  if (exercise.resistanceType === RESISTANCE.BODYWEIGHT) {
    const load = draft.additionalLoadKg.trim() === "" ? undefined : parseTrainingDecimal(draft.additionalLoadKg);
    if (load !== undefined && (!Number.isFinite(load) || load < 0)) {
      return refuse("Додаткове обтяження має бути скінченним невід’ємним числом.", "Additional load must be a finite non-negative number.");
    }
    loadChanged = (editingSet === null || input.additionalLoadTouched) && load !== original?.additionalLoadKg;
    if (loadChanged && load !== undefined && load > maxLoad) {
      return refuse(`Максимальне додаткове обтяження — ${maxLoad} кг.`, `Maximum additional load is ${maxLoad} kg.`);
    }
    if (loadChanged) {
      if (load === undefined) delete next.additionalLoadKg;
      else next.additionalLoadKg = load;
    }
  }
  if (exercise.resistanceType === RESISTANCE.ASSISTANCE) {
    const load = draft.assistanceLoadKgSigned.trim() === "" ? undefined : parseTrainingDecimal(draft.assistanceLoadKgSigned);
    if (load !== undefined && (!Number.isFinite(load) || load > 0 || Math.abs(load) > maxLoad)) {
      return refuse(`Допомога має бути числом від −${maxLoad} до 0 кг.`, `Assistance must be a value from −${maxLoad} to 0 kg.`);
    }
    loadChanged = load !== signedAssistanceForUi(storedOverride);
    // The old format keeps assistance as a positive number; rewriting it would change what the past set means.
    if ((loadChanged || repsChanged) && storedOverride !== null && !setExecutionOverrideV2Schema.safeParse(storedOverride).success) {
      return refuse(
        "Неможливо безпечно змінити старий запис допомоги. Збережені значення залишено без змін.",
        "This legacy assistance entry cannot be safely changed. Its saved value was left unchanged.",
      );
    }
    if (load === undefined) delete next.assistanceLoadKgSigned;
    else next.assistanceLoadKgSigned = load;
    delete next.schemaVersion;
    if (Object.keys(next).length > 0) next.schemaVersion = 2;
  }

  if (repsChanged || loadChanged) {
    if (storedOverride !== null && !parsedOverride.success) {
      return refuse(
        "Не вдалося безпечно зберегти попередні налаштування цього підходу.",
        "Could not safely preserve this set's existing accounting settings.",
      );
    }
    const validated = setExecutionOverrideWriteSchema.safeParse(next);
    if (!validated.success) {
      return validated.error.issues.some((issue) => issue.path.includes("assistanceLoadKg") || issue.path.includes("assistanceLoadKgSigned"))
        ? refuse("Підхід не може одночасно мати додаткове обтяження та допомогу.", "A set cannot have both additional load and assistance.")
        : refuse("Не вдалося перевірити налаштування обліку цього підходу.", "Could not validate this set's accounting settings.");
    }
    const value = present(validated.data);
    if (JSON.stringify(value) !== JSON.stringify(present(original))) payload.loadAccountingOverride = value;
  }

  if (rir !== null && (!Number.isInteger(rir) || rir < 0 || rir > 10)) {
    return refuse("RIR має бути цілим числом від 0 до 10.", "RIR must be an integer from 0 to 10.");
  }
  if (input.clearOtherLoads) Object.assign(payload, { weightKg: null, bandNominalResistanceKg: null });
  if (exercise.resistanceType === RESISTANCE.EXTERNAL_WEIGHT) {
    const weightKg = parseTrainingDecimal(draft.weightKg);
    if (!Number.isFinite(weightKg) || weightKg < 0) return refuse("Вкажіть вагу (кг).", "Enter weight (kg).");
    payload.weightKg = weightKg;
  }
  if (exercise.resistanceType === RESISTANCE.RESISTANCE_BAND) {
    const unspecified = draft.bandNominalResistanceKg.trim() === "" && bandResistanceMayBeUnspecified(exercise.stableKey);
    const band = unspecified ? null : parseTrainingDecimal(draft.bandNominalResistanceKg);
    if (band !== null && (!Number.isFinite(band) || band < 0)) {
      return { ok: false, message: resistanceRequiredMessage(uk, exercise.stableKey, exercise.snapshotExerciseName) };
    }
    payload.bandNominalResistanceKg = band;
  }
  return { ok: true, payload };
}
