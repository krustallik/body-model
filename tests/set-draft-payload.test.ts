import { describe, expect, it } from "vitest";
import { buildSetDraftPayload, draftOfStoredSet } from "@/app/training/set-draft-payload";
import { setMatchesPayload } from "@/app/training/set-create-request";
import { emptySetDraft, type SetDraft } from "@/app/training/training-exercise-workspace";
import { RESISTANCE, type ResistanceType } from "@/modules/training/training.constants";
import type { StrengthSetDto } from "@/modules/training/training.types";

const storedSet = (over: Partial<StrengthSetDto> = {}): StrengthSetDto => ({
  id: 1, sessionExerciseId: 2, setNumber: 1, reps: 10, weightKg: null, bandNominalResistanceKg: null, rir: null,
  restBeforeSeconds: null, comment: null, completedAt: null, createdAt: "2026-01-01T10:00:00.000Z",
  updatedAt: "2026-01-01T10:00:00.000Z", loadAccountingOverride: null, ...over,
});

function build(resistanceType: ResistanceType, draft: Partial<SetDraft>, over: {
  editingSet?: StrengthSetDto; additionalLoadTouched?: boolean; clearOtherLoads?: boolean; uk?: boolean;
} = {}) {
  return buildSetDraftPayload({
    exercise: { resistanceType, stableKey: null, snapshotExerciseName: "Exercise" },
    editingSet: over.editingSet ?? null,
    draft: { ...emptySetDraft(), reps: "10", ...draft },
    additionalLoadTouched: over.additionalLoadTouched ?? true,
    clearOtherLoads: over.clearOtherLoads ?? false,
    uk: over.uk ?? false,
  });
}
const payloadOf = (result: ReturnType<typeof build>) => {
  if (!result.ok) throw new Error(result.message);
  return result.payload;
};
const refusal = (result: ReturnType<typeof build>) => result.ok ? null : result.message;

describe("set form to request", () => {
  it("sends the weight with a comma and leaves the other loads out unless asked to clear them", () => {
    const draft = { weightKg: "42,5", rir: "2", comment: "  easy " };
    expect(payloadOf(build(RESISTANCE.EXTERNAL_WEIGHT, draft))).toEqual({ reps: 10, rir: 2, comment: "easy", weightKg: 42.5 });
    expect(payloadOf(build(RESISTANCE.EXTERNAL_WEIGHT, draft, { clearOtherLoads: true })))
      .toEqual({ reps: 10, rir: 2, comment: "easy", weightKg: 42.5, bandNominalResistanceKg: null });
    expect(payloadOf(build(RESISTANCE.RESISTANCE_BAND, { bandNominalResistanceKg: "15" }))).toMatchObject({ bandNominalResistanceKg: 15 });
  });

  it("says what is wrong with the typed values", () => {
    expect(refusal(build(RESISTANCE.EXTERNAL_WEIGHT, { reps: "" }))).toBe("Enter reps.");
    expect(refusal(build(RESISTANCE.EXTERNAL_WEIGHT, { reps: "" }, { uk: true }))).toBe("Вкажіть кількість повторень.");
    expect(refusal(build(RESISTANCE.EXTERNAL_WEIGHT, { weightKg: "" }))).toBe("Enter weight (kg).");
    expect(refusal(build(RESISTANCE.EXTERNAL_WEIGHT, { weightKg: "20", rir: "11" }))).toBe("RIR must be an integer from 0 to 10.");
    expect(refusal(build(RESISTANCE.EXTERNAL_WEIGHT, { weightKg: "20", asymmetricRepsEnabled: true, leftReps: "0", rightReps: "0" })))
      .toBe("Enter whole-number reps for each side.");
    expect(refusal(build(RESISTANCE.RESISTANCE_BAND, { bandNominalResistanceKg: "-1" }))).not.toBeNull();
    expect(refusal(build(RESISTANCE.BODYWEIGHT, { additionalLoadKg: "-1" }))).toBe("Additional load must be a finite non-negative number.");
    expect(refusal(build(RESISTANCE.BODYWEIGHT, { additionalLoadKg: "100000" }))).toMatch(/^Maximum additional load/);
    expect(refusal(build(RESISTANCE.ASSISTANCE, { assistanceLoadKgSigned: "20" }))).toMatch(/^Assistance must be/);
  });

  it("changes the additional load of a stored set only when the person touched it", () => {
    const editingSet = storedSet({ loadAccountingOverride: { additionalLoadKg: 12.34, equipmentSetupId: "belt" } });
    expect(payloadOf(build(RESISTANCE.BODYWEIGHT, { additionalLoadKg: "12.3" }, { editingSet, additionalLoadTouched: false })))
      .not.toHaveProperty("loadAccountingOverride");
    expect(payloadOf(build(RESISTANCE.BODYWEIGHT, { additionalLoadKg: "15" }, { editingSet })).loadAccountingOverride)
      .toEqual({ additionalLoadKg: 15, equipmentSetupId: "belt" });
    expect(payloadOf(build(RESISTANCE.BODYWEIGHT, {}, { editingSet: storedSet({ loadAccountingOverride: { additionalLoadKg: 5 } }) })).loadAccountingOverride)
      .toBeNull();
  });

  it("writes assistance as a signed number and clears it to nothing", () => {
    expect(payloadOf(build(RESISTANCE.ASSISTANCE, { assistanceLoadKgSigned: "-20" })).loadAccountingOverride)
      .toEqual({ schemaVersion: 2, assistanceLoadKgSigned: -20 });
    const editingSet = storedSet({ loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -20 } });
    expect(payloadOf(build(RESISTANCE.ASSISTANCE, {}, { editingSet })).loadAccountingOverride).toBeNull();
    expect(payloadOf(build(RESISTANCE.ASSISTANCE, { assistanceLoadKgSigned: "-20" }, { editingSet }))).not.toHaveProperty("loadAccountingOverride");
  });

  it("keeps an old assistance record as it is: other fields can change, the assistance cannot", () => {
    const editingSet = storedSet({ loadAccountingOverride: { assistanceLoadKg: 20 } });
    expect(payloadOf(build(RESISTANCE.ASSISTANCE, { assistanceLoadKgSigned: "-20", comment: "note" }, { editingSet })))
      .toEqual({ reps: 10, rir: null, comment: "note" });
    expect(refusal(build(RESISTANCE.ASSISTANCE, { assistanceLoadKgSigned: "-15" }, { editingSet }))).toMatch(/^This legacy assistance entry/);
  });

  it("does not overwrite accounting settings it cannot read", () => {
    const editingSet = storedSet({ loadAccountingOverride: { unknownField: 1 } });
    expect(refusal(build(RESISTANCE.BODYWEIGHT, { additionalLoadKg: "5" }, { editingSet }))).toMatch(/^Could not safely preserve/);
    expect(payloadOf(build(RESISTANCE.BODYWEIGHT, {}, { editingSet }))).not.toHaveProperty("loadAccountingOverride");
  });

  it("fills the form from a stored set so that saving it unchanged changes nothing", () => {
    const editingSet = storedSet({
      weightKg: 42.5, rir: 1, comment: "slow",
      loadAccountingOverride: { reps: { kind: "asymmetric-per-side", left: 8, right: 7 } },
    });
    const draft = draftOfStoredSet(editingSet);
    expect(draft).toMatchObject({ reps: "10", weightKg: "42.5", rir: "1", comment: "slow", asymmetricRepsEnabled: true, leftReps: "8", rightReps: "7" });
    const payload = payloadOf(build(RESISTANCE.EXTERNAL_WEIGHT, draft, { editingSet }));
    expect(payload).toEqual({ reps: 10, rir: 1, comment: "slow", weightKg: 42.5 });
    expect(setMatchesPayload(editingSet, payload)).toBe(true);
  });
});

describe("stored set against a request", () => {
  it("rounds loads as the server does and compares only what was sent", () => {
    const set = storedSet({ weightKg: 12.35, comment: "a" });
    expect(setMatchesPayload(set, { reps: 10, weightKg: 12.345000001 })).toBe(true);
    expect(setMatchesPayload(set, { reps: 9 })).toBe(false);
    expect(setMatchesPayload(set, { comment: "b" })).toBe(false);
    expect(setMatchesPayload(set, { bandNominalResistanceKg: 5 })).toBe(false);
    expect(setMatchesPayload(set, { loadAccountingOverride: { additionalLoadKg: 5 } })).toBe(false);
    expect(setMatchesPayload(storedSet({ loadAccountingOverride: { additionalLoadKg: 5 } }), { reps: 10 }, true)).toBe(false);
  });
});
