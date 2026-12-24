import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { nutritionGoalsService } from "@/modules/calorie-diary/nutrition-goals.service";
import { resolveNutritionTargets, type StoredNutritionGoals } from "@/modules/calorie-diary/nutrition-goals";
import { loadNutritionForPeriod } from "@/modules/nutrition-source/nutrition-source.service";
import { trainingShareService } from "@/modules/training/training-share.service";
import type { SharedTraining } from "@/modules/training/training-share";
import { TRAINER_SUMMARY_DAYS, type SharedNutrients, type TraineeDto, type TraineeNutritionDto, type TraineeSummaryDto, type TrainerRange } from "./trainer.contract";
import { trainerService, type AccessibleTrainee, type TrainerService } from "./trainer.service";
import { averageDailyKcal, buildNutritionDays } from "./trainer-nutrition";

/** How far back the list looks for the last workout. */
const LAST_WORKOUT_DAYS = 60;

type Sources = {
  training: Pick<typeof trainingShareService, "training" | "workoutDates">;
  diary: Pick<typeof calorieDiaryService, "range">;
  goals: Pick<typeof nutritionGoalsService, "get">;
  nutrition: typeof loadNutritionForPeriod;
};

const defaultSources: Sources = {
  training: trainingShareService, diary: calorieDiaryService, goals: nutritionGoalsService, nutrition: loadNutritionForPeriod,
};

function targetsOf(goals: StoredNutritionGoals | null): SharedNutrients {
  if (!goals) return { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null };
  const { calorieKcal, proteinG, fatG, carbsG } = resolveNutritionTargets(goals);
  return { caloriesKcal: calorieKcal, proteinG, fatG, carbsG };
}

const toDto = (trainee: AccessibleTrainee): TraineeDto => ({
  linkId: trainee.linkId, name: trainee.name, connectedAt: trainee.connectedAt,
  trainingEnabled: trainee.trainingEnabled, nutritionEnabled: trainee.nutritionEnabled,
});

/**
 * What a trainer reads about a trainee. Every method resolves the active connection first and reads nothing without it;
 * null means "no such trainee for this trainer". A module the trainee switched off answers "module_off".
 */
export class TrainerViewService {
  constructor(
    private readonly access: Pick<TrainerService, "trainee" | "trainees"> = trainerService,
    private readonly sources: Sources = defaultSources,
    private readonly today: () => string = () => todayInCalendarTimeZone(),
  ) {}

  async list(trainerProfileId: number): Promise<TraineeSummaryDto[]> {
    const trainees = await this.access.trainees(trainerProfileId);
    return Promise.all(trainees.map((trainee) => this.summary(trainee)));
  }

  async trainee(trainerProfileId: number, linkId: string): Promise<TraineeDto | null> {
    const trainee = await this.access.trainee(trainerProfileId, linkId);
    return trainee ? toDto(trainee) : null;
  }

  async training(trainerProfileId: number, linkId: string, range: TrainerRange): Promise<SharedTraining | "module_off" | null> {
    const trainee = await this.access.trainee(trainerProfileId, linkId);
    if (!trainee) return null;
    return trainee.trainingEnabled ? this.sources.training.training(trainee.profileId, range) : "module_off";
  }

  async nutrition(trainerProfileId: number, linkId: string, range: TrainerRange): Promise<TraineeNutritionDto | "module_off" | null> {
    const trainee = await this.access.trainee(trainerProfileId, linkId);
    if (!trainee) return null;
    if (!trainee.nutritionEnabled) return "module_off";
    const [totals, diary, goals] = await Promise.all([
      this.sources.nutrition(trainee.profileId, range),
      this.sources.diary.range(trainee.profileId, range),
      this.sources.goals.get(trainee.profileId),
    ]);
    return { from: range.from, to: range.to, targets: targetsOf(goals), days: buildNutritionDays(diary.days, totals) };
  }

  private async summary(trainee: AccessibleTrainee): Promise<TraineeSummaryDto> {
    const today = this.today();
    // Food is averaged over finished days: today's entries are still incomplete and would pull the average down.
    const foodRange = { from: addCalendarDays(today, -TRAINER_SUMMARY_DAYS), to: addCalendarDays(today, -1) };
    const [dates, totals, goals] = await Promise.all([
      trainee.trainingEnabled ? this.sources.training.workoutDates(trainee.profileId, { from: addCalendarDays(today, 1 - LAST_WORKOUT_DAYS), to: today }) : [],
      trainee.nutritionEnabled ? this.sources.nutrition(trainee.profileId, foodRange) : [],
      trainee.nutritionEnabled ? this.sources.goals.get(trainee.profileId) : null,
    ]);
    const weekStart = addCalendarDays(today, 1 - TRAINER_SUMMARY_DAYS);
    return {
      linkId: trainee.linkId,
      name: trainee.name,
      connectedAt: trainee.connectedAt,
      training: {
        enabled: trainee.trainingEnabled,
        lastDate: dates.at(-1) ?? null,
        workoutsLastDays: dates.filter((date) => date >= weekStart).length,
      },
      nutrition: { enabled: trainee.nutritionEnabled, targetKcal: targetsOf(goals).caloriesKcal, ...averageDailyKcal(totals) },
    };
  }
}

export const trainerViewService = new TrainerViewService();
