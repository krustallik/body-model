import { calorieDiaryRepository } from "./calorie-diary.repository";
import type { DiaryCreateInput } from "./calorie-diary.schema";

export class CalorieDiaryService {
  constructor(private readonly repository = calorieDiaryRepository) {}
  list(profileId: number, date: string) { return this.repository.list(profileId, date); }
  create(profileId: number, input: DiaryCreateInput, idempotencyKey: string) {
    return this.repository.create(profileId, input, idempotencyKey);
  }
  updateAmount(profileId: number, id: number, amount: number) {
    return this.repository.updateAmount(profileId, id, amount);
  }
  delete(profileId: number, id: number) { return this.repository.delete(profileId, id); }
}

export const calorieDiaryService = new CalorieDiaryService();
