export const ALL_PREFERENCES_ON = {
  watchForStrengthTraining: true,
  stepperSync: true,
  heartRate: true,
  restingHeartRate: true,
  sleepDuration: true,
  sleepPhases: true,
  walkingDistance: true,
  walkingSpeedSync: true,
} as const;

/** Module double for `@/modules/profile/profile.repository` in route tests that only need the switches. */
export const mockProfileRepositoryModule = {
  profileRepository: {
    getHealthSyncPreferences: async () => ({ ...ALL_PREFERENCES_ON }),
    getWalkingDistanceSettings: async () => ({ preferences: { ...ALL_PREFERENCES_ON }, stepLengthCm: null }),
  },
};

/** Pass-through double for the nutrition-source presentation step (route tests that do not exercise it). */
export const mockNutritionSourceModule = {
  applyNutritionSourceToDays: async <T,>(_profileId: number, days: readonly T[]) => [...days],
};
