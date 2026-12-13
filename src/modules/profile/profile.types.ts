import type { HealthSyncPreferences } from "./profile.schema";

export type ProfileDto = {
  id: number;
  locale: "uk" | "en";
  sex: "male" | "female" | null;
  dateOfBirth: string | null;
  heightCm: number | null;
  stepLengthCm: number | null;
  targetWeightKg: number | null;
  targetDate: string | null;
  autoAdvanceExercises: boolean;
  healthSyncPreferences: HealthSyncPreferences;
  createdAt: string;
  updatedAt: string;
};
