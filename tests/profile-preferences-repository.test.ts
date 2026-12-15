import { describe, expect, it, vi } from "vitest";
import { ProfileRepository } from "@/modules/profile/profile.repository";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS } from "@/modules/profile/profile.preferences";

describe("ProfileRepository HealthSync preference patch", () => {
  it("atomically merges supplied keys and preserves the rest", async () => {
    const updatedAt = new Date("2026-12-02T10:00:00.000Z");
    const profileFindUnique = vi.fn().mockResolvedValue({
      id: 42,
      locale: "uk",
      sex: "male",
      dateOfBirth: null,
      heightCm: null,
      targetWeightKg: null,
      targetDate: null,
      autoAdvanceExercises: false,
      healthSyncPreferences: { ...HEALTH_SYNC_PREFERENCE_DEFAULTS, restingHeartRate: false },
      createdAt: updatedAt,
      updatedAt,
    });
    const executeRaw = vi.fn().mockResolvedValue(1);
    const repository = new ProfileRepository({
      $executeRaw: executeRaw,
      profile: { findUnique: profileFindUnique },
    } as never);

    const result = await repository.patchHealthSyncPreferences(42, { restingHeartRate: false });

    expect(executeRaw).toHaveBeenCalledOnce();
    const statement = executeRaw.mock.calls[0]?.[0] as { sql: string; values: unknown[] };
    expect(statement.sql).toContain('"healthSyncPreferences" = "healthSyncPreferences" ||');
    expect(statement.values).toEqual([JSON.stringify({ restingHeartRate: false }), false, 42]);
    expect(profileFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 42 } }));
    expect(result?.healthSyncPreferences).toEqual({ ...HEALTH_SYNC_PREFERENCE_DEFAULTS, restingHeartRate: false });
  });

  it("does not return another profile when the authenticated profile id is absent", async () => {
    const executeRaw = vi.fn().mockResolvedValue(0);
    const profileFindUnique = vi.fn();
    const repository = new ProfileRepository({
      $executeRaw: executeRaw,
      profile: { findUnique: profileFindUnique },
    } as never);

    await expect(repository.patchHealthSyncPreferences(99, { restingHeartRate: false })).resolves.toBeNull();
    expect(profileFindUnique).not.toHaveBeenCalled();
  });
});
