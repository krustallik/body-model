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
  /** The person follows trainees, so the navigation shows the trainer area. */
  trainerMode: boolean;
  createdAt: string;
  updatedAt: string;
};
