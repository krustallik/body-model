import { beforeEach, describe, expect, it, vi } from "vitest";
import { at, fakeDatabase, sessionRow, workoutRow } from "./helpers/training-records";

const { block, invalidateEnergy, enqueue } = vi.hoisted(() => ({ block: vi.fn(), invalidateEnergy: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/modules/model-episodes/profile-lifecycle", () => ({ lockProfileLifecycle: vi.fn(), blockUnifiedPublication: block }));
vi.mock("@/modules/activity/active-energy-invalidation", () => ({ invalidateActiveEnergySourcesInTransactionV1: invalidateEnergy }));
vi.mock("@/modules/training/training-refresh-queue", () => ({ enqueueTrainingSourceChangeInTransaction: enqueue }));

import { blockCompletedStrengthUnifiedInTransaction, bumpAccountingInputRevision, invalidateCompletedStrengthUnifiedInTransaction, invalidateStrengthSessionActiveEnergyInTransaction } from "@/modules/training/session-source-change";

const linked = sessionRow({ matchedWorkoutId: 45, matchedWorkout: workoutRow(), matchStatus: "MATCHED", matchMethod: "AUTO", matchedAt: at("10:00") });
const over = (session: unknown) => fakeDatabase({ strengthDiarySession: { findUnique: session }, strengthSessionExercise: { findMany: [{ id: 31, sets: [{ id: 501 }] }] } });
beforeEach(() => vi.clearAllMocks());

describe("a change of a finished session", () => {
  it("closes the days from its event and leaves one record for the recalculation", async () => {
    await invalidateStrengthSessionActiveEnergyInTransaction(over(linked) as never, 12);
    expect(block).toHaveBeenCalledWith(expect.anything(), { profileId: 7, fromDate: "2026-10-12", source: "training", sourceKey: "12" });
    expect(invalidateEnergy).toHaveBeenCalledWith(expect.objectContaining({ aliases: [{ sourceType: "strength-session", sourceId: "12" }, { sourceType: "workout", sourceId: "45" }] }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      operationKind: "training_source_change", affectedWorkoutIds: [45], affectedExerciseIds: [31], affectedSetIds: [501],
      oldEventInstants: [], newEventInstants: [at("08:05").toISOString()], newModelDates: ["2026-10-12"], newSourceIdentity: expect.objectContaining({ workoutSourceIdentity: "garmin:45", matchedAt: at("10:00").toISOString() }),
    }));
  });

  it("names a removed child even though its row is already gone", async () => {
    await bumpAccountingInputRevision(over(sessionRow()) as never, 12, "training-delete-set:12:777");
    expect(enqueue).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ operationKind: "training_child_delete", affectedSetIds: [501, 777], publicationBlockSourceKeys: ["training-delete-set:12:777"] }));
    await bumpAccountingInputRevision(over(sessionRow()) as never, 12, "training-delete-exercise:12:88");
    expect(enqueue).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ affectedExerciseIds: [31, 88] }));
  });

  it("describes a deleted session by what it was, without a new state", async () => {
    const change = await blockCompletedStrengthUnifiedInTransaction(over(linked) as never, 12, undefined, { operationKind: "training_session_deleted", recordSourceChange: false, affectedSetIds: [9], affectedExerciseIds: [8] });
    expect(change).toMatchObject({ oldSourceIdentity: { sessionId: 12 }, oldModelDates: ["2026-10-12"], newModelDates: [], newEventInstants: [], affectedSetIds: [501, 9], affectedExerciseIds: [31, 8] });
    expect(change).not.toHaveProperty("newSourceIdentity");
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("keeps the dates and identities that the caller knows better", async () => {
    const given = { operationKind: "training_match_relocated", oldSourceIdentity: { a: 1 }, newSourceIdentity: { a: 2 }, oldEventInstants: ["x"], newEventInstants: ["y"], oldModelDates: ["2026-10-10"], newModelDates: ["2026-10-12"], deadlineMode: "health-fast" as const };
    await blockCompletedStrengthUnifiedInTransaction(over(sessionRow({ effectiveAccountingAt: null })) as never, 12, undefined, given);
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(given));
  });
});

describe("a change that no published day depends on", () => {
  it.each([["an unfinished session", sessionRow({ status: "ACTIVE" })], ["a missing session", null]])("%s stays quiet", async (_, session) => {
    const db = over(session) as never;
    await invalidateStrengthSessionActiveEnergyInTransaction(db, 12);
    await invalidateCompletedStrengthUnifiedInTransaction(db, 12);
    expect(await blockCompletedStrengthUnifiedInTransaction(db, 12)).toBeNull();
    expect(block).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("a manual entry of a past day has no hour, so only the explicit call closes days", async () => {
    const db = over(sessionRow({ entryMode: "MANUAL_RETROSPECTIVE" })) as never;
    await invalidateStrengthSessionActiveEnergyInTransaction(db, 12);
    expect(enqueue).not.toHaveBeenCalled();
    await invalidateCompletedStrengthUnifiedInTransaction(db, 12);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
