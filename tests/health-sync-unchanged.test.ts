import { describe, expect, it } from "vitest";
import { selectedHealthSyncStepSnapshotBracketV7, type HealthSyncStepSnapshotV7 } from "@/model/activity/workout-stepper-v7";
import {
  repeatedSnapshotId, repeatedSnapshotPayload, rowsNotStored, workoutsWithNewStepBracket,
} from "@/modules/health/health-sync-unchanged";

const at = (minute: number) => new Date(Date.UTC(2026, 7, 21, 0, minute));
const reading = (id: number, minute: number, synced = false): HealthSyncStepSnapshotV7 => ({
  id, steps: id * 10,
  receivedAt: at(synced ? minute + 7 : minute).toISOString(),
  syncedAt: synced ? at(minute).toISOString() : null,
});

describe("repeated health packet", () => {
  it("keeps only rows that are not stored and not repeated inside the packet", () => {
    expect(rowsNotStored([{ k: 1 }, { k: 2 }, { k: 2 }, { k: 3 }], [{ k: 1 }], ({ k }) => String(k))).toEqual([{ k: 2 }, { k: 3 }]);
  });

  it("recognizes only its own reference as a repeated payload", () => {
    expect(repeatedSnapshotId(repeatedSnapshotPayload(12))).toBe(12);
    for (const payload of [null, 5, [], {}, { sameAsSnapshotId: "12" }, { sameAsSnapshotId: 12, date: "2026-08-21" }, { date: "2026-08-21" }]) {
      expect(repeatedSnapshotId(payload)).toBeNull();
    }
  });

  it("finds the same workouts as the full selection over every stored reading", () => {
    // A small deterministic generator, so a failing case can be repeated.
    let seed = 7;
    const next = (limit: number) => { seed = (seed * 48271) % 2147483647; return seed % limit; };
    let changed = 0;
    for (let round = 0; round < 400; round += 1) {
      const stored = Array.from({ length: next(7) }, (_, index) => reading(index + 1, next(40), next(3) === 0));
      const added = reading(100, next(40), next(3) === 0);
      const position = next(stored.length + 1);
      const withAdded = [...stored.slice(0, position), added, ...stored.slice(position)];
      const workouts = Array.from({ length: 5 }, (_, id) => { const start = next(40); return { id, startAt: at(start), endAt: at(start + next(8)) }; });
      const expected = workouts.filter(({ startAt, endAt }) => {
        const range = { startAt: startAt.toISOString(), endAt: endAt.toISOString() };
        const before = selectedHealthSyncStepSnapshotBracketV7({ ...range, snapshots: stored });
        const after = selectedHealthSyncStepSnapshotBracketV7({ ...range, snapshots: withAdded });
        return before.before?.snapshotId !== after.before?.snapshotId || before.after?.snapshotId !== after.after?.snapshotId;
      });
      expect(workoutsWithNewStepBracket(workouts, stored, withAdded, added)).toEqual(expected);
      changed += expected.length;
    }
    expect(changed).toBeGreaterThan(100);
  });
});
