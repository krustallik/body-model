import { describe, expect, it } from "vitest";
import { readHeartRateEnabled } from "@/modules/profile/heart-rate-enabled";

type Reader = Parameters<typeof readHeartRateEnabled>[0];

const readerWith = (healthSyncPreferences: unknown | undefined): Reader => ({
  profile: { findUnique: (async () => healthSyncPreferences === undefined ? null : { healthSyncPreferences }) as unknown as Reader["profile"]["findUnique"] },
});

describe("readHeartRateEnabled", () => {
  it("is on by default, for a missing profile and for stored values that are not booleans", async () => {
    expect(await readHeartRateEnabled(readerWith(undefined), 1)).toBe(true);
    expect(await readHeartRateEnabled(readerWith({}), 1)).toBe(true);
    expect(await readHeartRateEnabled(readerWith({ heartRate: "no" }), 1)).toBe(true);
  });

  it("is off only when the switch is stored as false", async () => {
    expect(await readHeartRateEnabled(readerWith({ heartRate: false }), 1)).toBe(false);
    expect(await readHeartRateEnabled(readerWith({ heartRate: true, restingHeartRate: false }), 1)).toBe(true);
  });
});
