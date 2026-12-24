import { requireProfileId } from "@/modules/profile/profile-scope";
import { sharedSessionDate, toSharedSession, toSharedStepper, type SharedTraining } from "./training-share";
import { trainingShareRepository, type TrainingShareRepository } from "./training-share.repository";

/** Read side for a trainer. The caller has already checked that the owner shares their training. */
export class TrainingShareService {
  constructor(private readonly repository: TrainingShareRepository = trainingShareRepository) {}

  /** Workouts of an inclusive range of calendar days, newest first. */
  async training(profileId: number, range: { from: string; to: string }): Promise<SharedTraining> {
    requireProfileId(profileId);
    const [sessions, steppers] = await Promise.all([this.repository.sessions(profileId, range), this.repository.steppers(profileId, range)]);
    const newestFirst = (a: { date: string; startAt: string | null; id: number }, b: { date: string; startAt: string | null; id: number }) =>
      b.date.localeCompare(a.date) || (b.startAt ?? "").localeCompare(a.startAt ?? "") || b.id - a.id;
    return {
      sessions: sessions.flatMap((row) => toSharedSession(row) ?? []).sort(newestFirst),
      steppers: steppers.map(toSharedStepper).sort(newestFirst),
    };
  }

  /** The calendar day of every workout in the range, one item per workout, oldest first. */
  async workoutDates(profileId: number, range: { from: string; to: string }): Promise<string[]> {
    requireProfileId(profileId);
    const { sessions, steppers } = await this.repository.moments(profileId, range);
    return [
      ...sessions.flatMap((row) => sharedSessionDate(row) ?? []),
      ...steppers.map((row) => toSharedStepper({ id: 0, startAt: row.startAt, durationMinutes: null, manualStepCount: null }).date),
    ].sort();
  }
}

export const trainingShareService = new TrainingShareService();
