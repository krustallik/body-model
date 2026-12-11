import { calorieDiaryRepository } from "./calorie-diary.repository";
import type { DiaryCreateInput, DiaryPatchInput, DiaryQuickCreateInput } from "./calorie-diary.schema";

export class CalorieDiaryService {
  constructor(private readonly repository = calorieDiaryRepository) {}
  list(profileId: number, date: string) { return this.repository.list(profileId, date); }
  create(profileId: number, input: DiaryCreateInput, idempotencyKey: string) {
    return this.repository.create(profileId, input, idempotencyKey);
  }
  createQuick(profileId: number, input: DiaryQuickCreateInput, idempotencyKey: string) {
    return this.repository.createQuick(profileId, input, idempotencyKey);
  }
  update(profileId: number, id: number, patch: DiaryPatchInput) {
    return this.repository.update(profileId, id, patch);
  }
  delete(profileId: number, id: number) { return this.repository.delete(profileId, id); }
}

export const calorieDiaryService = new CalorieDiaryService();
