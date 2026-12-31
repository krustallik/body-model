import type { IntakeMarkLevel } from "@/modules/nutrition-source/intake-mark";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { DIARY_TIMEZONE } from "./calorie-diary.range";
import { intakeMarkRepository } from "./intake-mark.repository";

/** How far back days without food are offered for a note. */
export const INTAKE_MARK_WINDOW_DAYS = 28;

export type DayWithoutFood = {
  date: string;
  /** Null means no note: the model then assumes the usual amount. */
  level: IntakeMarkLevel | null;
};

export class IntakeMarkDateError extends Error {
  override readonly name = "IntakeMarkDateError";
}

export class IntakeMarkService {
  constructor(
    private readonly repository: Pick<typeof intakeMarkRepository, "level" | "marks" | "foodDates" | "firstFoodDate" | "save"> = intakeMarkRepository,
    private readonly today: () => string = () => todayInCalendarTimeZone(new Date(), DIARY_TIMEZONE),
  ) {}

  /** Finished days without any food record, newest first. Today is still being recorded. */
  async daysWithoutFood(profileId: number): Promise<DayWithoutFood[]> {
    const today = this.today();
    const from = addCalendarDays(today, -INTAKE_MARK_WINDOW_DAYS);
    const to = addCalendarDays(today, -1);
    const [first, food, marks] = await Promise.all([
      this.repository.firstFoodDate(profileId),
      this.repository.foodDates(profileId, from, to),
      this.repository.marks(profileId, from, to),
    ]);
    if (first === null) return [];
    const levels = new Map(marks.map((mark) => [mark.date, mark.level]));
    const days: DayWithoutFood[] = [];
    for (let date = to; date >= from && date > first; date = addCalendarDays(date, -1)) {
      if (!food.has(date)) days.push({ date, level: levels.get(date) ?? null });
    }
    return days;
  }

  /** Saving "usual" without a note changes nothing, so it writes nothing. Notes are never deleted. */
  async set(profileId: number, input: { date: string; level: IntakeMarkLevel }): Promise<{ level: IntakeMarkLevel }> {
    if (input.date > this.today()) throw new IntakeMarkDateError("A future day cannot have a note.");
    const current = await this.repository.level(profileId, input.date);
    if (current !== input.level && !(current === null && input.level === "usual")) {
      await this.repository.save(profileId, input.date, input.level);
    }
    return { level: input.level };
  }
}

export const intakeMarkService = new IntakeMarkService();
