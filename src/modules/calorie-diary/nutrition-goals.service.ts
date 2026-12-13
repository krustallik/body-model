import { nutritionGoalsRepository } from "./nutrition-goals.repository";
import type { NutritionGoalsInput } from "./nutrition-goals";

// Routes reach nutrition goals through this service, not the repository directly.
export const nutritionGoalsService = {
  get: (profileId: number) => nutritionGoalsRepository.get(profileId),
  update: (profileId: number, input: NutritionGoalsInput) => nutritionGoalsRepository.update(profileId, input),
};
