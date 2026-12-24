import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAccountingInputFingerprintV1, buildAccountingSnapshotPayloadV2, buildSessionLoadAccountingCalculationV1 } from "@/modules/training/training-accounting-candidate";
import { BODYWEIGHT_RESOLUTION_METHOD_V2 } from "@/modules/training/bodyweight-reference-v2";
import { historicalExerciseStableKey } from "@/modules/training/exercise-mapping-snapshot";
import { LOAD_ACCOUNTING_METHOD_V1, type BodyweightReferenceV1 } from "@/modules/training/load-accounting-v1";
import { buildMassResolutionIdentity, PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2 } from "@/modules/training/persisted-load-accounting-v1";
import type { SessionDetailRecord } from "@/modules/training/session-records";
import { at, exerciseRow, fakeDatabase, sessionRow, setRow, workoutRow } from "./helpers/training-records";

const { mass, energyMass } = vi.hoisted(() => ({ mass: vi.fn(), energyMass: vi.fn() }));
vi.mock("@/modules/training/session-mass-reference", () => ({ resolveSessionHistoricalMassReferenceV1: mass, resolveStrengthEnergyMassReferenceV1: energyMass }));

import { currentSnapshotForRecord, toCatalogDto, toSessionDto, toSessionSummaryDto } from "@/modules/training/session-records";
import { readActiveEnergyMassReferencesV1, resolveSessionBodyweightReference, toSessionDtoWithHistoricalMass } from "@/modules/training/session-energy-reader";

const weight: BodyweightReferenceV1 = { status: "observed", valueKg: 70, localDate: "2026-10-12", source: "apple-health-shortcut", sourceId: "day:1" };

/** The session as it is stored right after its load was published. */
function published(row = sessionRow()): SessionDetailRecord {
  const common = { localDate: "2026-10-12", timeZone: "UTC", timeZoneProvenance: "client-session" };
  const massResolutionIdentity = buildMassResolutionIdentity({ localDate: common.localDate, timeZone: "UTC", methodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2, reference: weight });
  const exercises = { exercises: row.exercises, historicalStableKey: historicalExerciseStableKey };
  const inputFingerprint = buildAccountingInputFingerprintV1({ ...common, ...exercises, massResolutionIdentity });
  const { result, breakdown } = buildSessionLoadAccountingCalculationV1({ sessionId: row.id, localDate: common.localDate, bodyweightReference: weight, ...exercises });
  const payload = buildAccountingSnapshotPayloadV2({ ...common, sessionId: row.id, snapshotRevision: 1, accountingInputRevision: row.accountingInputRevision, effectiveAt: at("08:00"), inputFingerprint, massResolutionIdentity, massReference: weight, result, breakdown });
  return { ...row, currentSnapshotRevision: 1, currentAccountingSnapshot: {
    snapshotRevision: 1, accountingInputRevision: row.accountingInputRevision, inputFingerprint, effectiveLocalDate: common.localDate, timeZone: "UTC", timeZoneProvenance: "client-session",
    accountingMethodVersion: LOAD_ACCOUNTING_METHOD_V1, massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2, massResolutionIdentity, payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2, payload: JSON.parse(JSON.stringify(payload)),
  } };
}
const pullUps = (sets = [setRow({ weightKg: null })]) => exerciseRow({ resistanceType: "BODYWEIGHT", sourceExerciseCatalog: { stableKey: "pull_up" }, sets });
beforeEach(() => vi.clearAllMocks());

describe("whether the published load still belongs to the session", () => {
  it("is current right after publication", () => {
    expect(currentSnapshotForRecord(published())).toMatchObject({ state: "current", payload: { snapshotRevision: 1, massReference: weight } });
  });

  it("is missing before the first publication and pending while one runs", () => {
    expect(currentSnapshotForRecord(sessionRow()).state).toBe("missing");
    expect(currentSnapshotForRecord(sessionRow({ accountingOperations: [{ id: 1 }] })).state).toBe("pending");
  });

  it.each<[string, (row: SessionDetailRecord) => Partial<SessionDetailRecord>]>([
    ["the sets changed", () => ({ accountingInputRevision: 3 })],
    ["the session moved to another hour", () => ({ effectiveAccountingAt: at("09:30") })],
    ["the time zone changed", () => ({ accountingTimeZone: "Europe/Kyiv" })],
    ["the source of the time zone changed", () => ({ accountingTimeZoneProvenance: null })],
    ["the time zone is not a real one", () => ({ accountingTimeZone: "Nowhere/City" })],
    ["the snapshot row is gone", () => ({ currentAccountingSnapshot: null })],
    ["it points to another snapshot", () => ({ currentSnapshotRevision: 2 })],
    ["its format is unknown", (row) => ({ currentAccountingSnapshot: { ...row.currentAccountingSnapshot!, payloadVersion: "v0" } })],
    ["its contents are damaged", (row) => ({ currentAccountingSnapshot: { ...row.currentAccountingSnapshot!, payload: {} } })],
    ["the method of the row differs", (row) => ({ currentAccountingSnapshot: { ...row.currentAccountingSnapshot!, accountingMethodVersion: "older" } })],
  ])("is stale when %s", (_, change) => {
    const row = published();
    expect(currentSnapshotForRecord({ ...row, ...change(row) })).toEqual({ state: "stale", payload: null });
  });
});

describe("a session as the pages read it", () => {
  it("carries the plan, the linked workout and the program", () => {
    const dto = toSessionDto(sessionRow({ matchedWorkoutId: 45, matchedWorkout: workoutRow(), matchStatus: "MATCHED", matchMethod: "AUTO", matchedAt: at("10:00"), exercises: [exerciseRow({ origin: "EXTRA" })] }));
    expect(dto).toMatchObject({ programName: "Верх", programVersionNumber: 2, matchedAt: at("10:00").toISOString(), matchedWorkout: { id: 45, durationMinutes: 60 }, loggedSets: 1, plannedSets: 3, exercises: [{ origin: "EXTRA", stableKey: "seated_dumbbell_press" }] });
  });

  it("reads an old or bare row with safe defaults and shows no invented hour", () => {
    const bare = { program: null, programVersion: null, profile: null, accountingTimeZone: null, accountingTimeZoneProvenance: null, webStartedAt: null, webEndedAt: null, effectiveAccountingAt: null } as unknown as Partial<SessionDetailRecord>;
    expect(toSessionDto(sessionRow({ ...bare, entryMode: "older" }))).toMatchObject({ entryMode: "LIVE", programName: null, programVersionNumber: null, autoAdvanceExercises: false, accountingTimeZoneProvenance: "legacy-default", webStartedAt: null, effectiveAccountingAt: at("08:00").toISOString() });
    expect(toSessionDto(sessionRow({ ...bare, entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: "2026-10-12", exercises: [exerciseRow({ sets: [setRow({ completedAt: null, comment: "легко" })] })] })))
      .toMatchObject({ entryMode: "MANUAL_RETROSPECTIVE", effectiveAccountingAt: null, exercises: [{ sets: [{ completedAt: null, comment: "легко" }] }] });
  });

  it("has a short form for lists and a form for the catalog", () => {
    const { exercises: _exercises, ...row } = sessionRow({ entryMode: "RETROSPECTIVE", webStartedAt: null, program: null, matchedWorkout: workoutRow() });
    expect(toSessionSummaryDto({ ...row, exercises: [{ snapshotExerciseName: "Жим", plannedSets: 2, _count: { sets: 1 } }] } as never)).toMatchObject({ entryMode: "RETROSPECTIVE", programName: null, occurrenceAt: at("08:05").toISOString(), loggedSets: 1, planCompletionPercent: 50 });
    expect(toSessionSummaryDto({ ...row, matchedWorkout: null, exercises: [] } as never).occurrenceAt).toBeNull();
    expect(toCatalogDto({ id: 1, name: "Жим", stableKey: null, isActive: false, archivedAt: at("08:00"), muscleMapping: null, currentLoadAccountingConfig: { configVersion: "v", configuration: { sides: 2 } } })).toMatchObject({ archivedAt: at("08:00").toISOString(), loadAccountingConfig: { sides: 2 } });
  });
});

describe("what a session takes from other sources", () => {
  it("asks for a body weight only when an exercise with sets moves the body", async () => {
    mass.mockResolvedValue(weight);
    const read = (exercises: SessionDetailRecord["exercises"]) => resolveSessionBodyweightReference(7, fakeDatabase() as never, sessionRow({ exercises }), "2026-10-12", "UTC");
    expect(await read([exerciseRow()])).toMatchObject({ status: "unavailable", valueKg: null });
    expect(await read([pullUps([])])).toMatchObject({ status: "unavailable" });
    expect(mass).not.toHaveBeenCalled();
    expect(await read([pullUps()])).toBe(weight);
    expect(await read([exerciseRow({ resistanceType: "ASSISTANCE", sourceExerciseCatalog: null })])).toBe(weight);
  });

  it("shows the chosen energy of the session itself before that of the linked workout", async () => {
    const event = (currentKcal: number) => ({ currentKcal, currentSource: "garmin", resolutionRevision: 2, isStale: false });
    const db = fakeDatabase({ activeEnergyEventAlias: { findMany: [{ sourceType: "workout", event: event(300) }, { sourceType: "strength-session", event: event(180) }] } });
    const dto = await toSessionDtoWithHistoricalMass(db as never, { ...published(), matchedWorkoutId: 45, matchedWorkout: null });
    expect(dto).toMatchObject({ materializationState: "current", loadAccountingBreakdown: { status: "available" }, activeEnergyMassReference: { snapshotRevision: 1, reference: weight }, selectedActiveEnergy: { resolutionRevision: 2 } });
    expect(db.activeEnergyEventAlias!.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { profileId: 7, OR: [{ sourceType: "strength-session", sourceId: "12" }, { sourceType: "workout", sourceId: "45" }] } }));
    expect(await toSessionDtoWithHistoricalMass(fakeDatabase() as never, sessionRow())).toMatchObject({ materializationState: "missing", activeEnergyMassReference: null, selectedActiveEnergy: { status: "unavailable" } });
  });

  it("gives the weight behind the energy only for sessions with a current load", async () => {
    energyMass.mockImplementation(async (_db, input) => input.stage02Mass);
    const db = fakeDatabase({ strengthDiarySession: { findMany: [published(), sessionRow({ id: 13 })] } });
    expect([...(await readActiveEnergyMassReferencesV1(db as never, { profileId: 7, sessionIds: [12, 13, 12] })).keys()]).toEqual([12]);
    expect(await readActiveEnergyMassReferencesV1(db as never, { profileId: 7, sessionIds: [] })).toEqual(new Map());
    expect(db.strengthDiarySession!.findMany).toHaveBeenCalledTimes(1);
  });
});
