import { z } from "zod";
import { CalendarDateSchema } from "@/modules/days/day.schema";

// Client-safe contract of the trainer area: what a trainee agrees to, what a trainer reads, and the request shapes.

/**
 * What the trainee agrees to. Version 1 is frozen: a changed text is a new version, and the accepted version is stored
 * on the connection. The list must match what `trainer-view.service.ts` returns.
 */
export const TRAINER_CONSENT_VERSION = "trainer-consent-v1" as const;

export const TRAINER_CONSENT_TEXT = {
  uk: {
    shares: [
      "ваше ім’я",
      "завершені тренування: вправи, підходи, вага на снаряді, повторення, RIR і коментарі до підходів",
      "тренування на степері: час, тривалість і кроки",
      "харчування: страви, калорії, білки, жири, вуглеводи та вашу ціль",
    ],
    hidden: "Тренер не бачить вагу тіла, сон, пульс, прогноз, стан моделі й нотатки в календарі. Змінити ваші записи він не може.",
    checkbox: "Я погоджуюся, щоб цей тренер бачив ці дані. Відключити його можна будь-коли.",
  },
  en: {
    shares: [
      "your name",
      "finished workouts: exercises, sets, weight lifted, repetitions, RIR and set comments",
      "stepper workouts: time, duration and steps",
      "nutrition: foods, calories, protein, fat, carbs and your goal",
    ],
    hidden: "The trainer does not see your body weight, sleep, heart rate, forecast, model status or calendar notes, and cannot change your entries.",
    checkbox: "I agree that this trainer sees this data. I can disconnect the trainer at any time.",
  },
} as const;

export const TRAINER_INVITE_DAYS = 7;
export const TRAINER_MAX_OPEN_INVITES = 20;
/** The longest range one trainer read may cover: a calendar month with room for its edge weeks. */
export const TRAINER_MAX_RANGE_DAYS = 42;
/** The list of trainees summarises this many days. */
export const TRAINER_SUMMARY_DAYS = 7;

const codeField = z.string().min(1).max(64);

export const TrainerModeSchema = z.object({ trainerMode: z.boolean() }).strict();
export const TrainerCodeSchema = z.object({ code: codeField }).strict();
export const TrainerConnectSchema = z.object({
  code: codeField,
  consentAccepted: z.literal(true),
  consentVersion: z.literal(TRAINER_CONSENT_VERSION),
}).strict();
export const TrainerRecordIdSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,36}$/) });
export const TrainerLinkIdSchema = z.object({ linkId: z.string().regex(/^[A-Za-z0-9_-]{1,36}$/) });

export const TrainerRangeSchema = z.object({ from: CalendarDateSchema, to: CalendarDateSchema }).strict().refine(
  ({ from, to }) => {
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
    return days >= 1 && days <= TRAINER_MAX_RANGE_DAYS;
  },
  { message: `from must be on or before to, at most ${TRAINER_MAX_RANGE_DAYS} days` },
);
export type TrainerRange = z.infer<typeof TrainerRangeSchema>;

export type TrainerInviteDto = { id: string; createdAt: string; expiresAt: string };
/** The code is present only in the answer that created the invitation. */
export type CreatedTrainerInviteDto = TrainerInviteDto & { code: string };

/** The trainee's side of a connection. */
export type MyTrainerDto = { trainerName: string; connectedAt: string };

export type TraineeSummaryDto = {
  linkId: string;
  name: string;
  connectedAt: string;
  /** `enabled` is false when the trainee switched the module off; nothing of it is read then. */
  training: { enabled: boolean; lastDate: string | null; workoutsLastDays: number };
  nutrition: { enabled: boolean; averageKcal: number | null; targetKcal: number | null; daysWithData: number };
};

export type TraineeDto = { linkId: string; name: string; connectedAt: string; trainingEnabled: boolean; nutritionEnabled: boolean };

export type SharedNutrients = { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };

export type TraineeFoodEntryDto = SharedNutrients & {
  id: number;
  name: string;
  brand: string | null;
  mealSlot: string;
  amount: number;
  unit: string;
  quick: boolean;
  portionLabel: string | null;
  portionCount: number | null;
};

export type TraineeNutritionDayDto = {
  date: string;
  /** A day without food data has no totals. It is never a zero. */
  totals: SharedNutrients | null;
  /** Where the totals come from; null on a day without data. */
  source: "phone" | "diary" | null;
  entries: TraineeFoodEntryDto[];
};

export type TraineeNutritionDto = { from: string; to: string; targets: SharedNutrients; days: TraineeNutritionDayDto[] };
