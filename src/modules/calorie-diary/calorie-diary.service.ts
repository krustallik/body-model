import { calorieDiaryRepository } from "./calorie-diary.repository";
import type { AgentDiaryRangeQuery, AgentEntryPatchInput } from "./calorie-diary.schema";
import type { DiaryActivityQuery, DiaryCreateInput, DiaryPatchInput, DiaryQuickCreateInput } from "./calorie-diary.schema";
import { agentEntry, buildDiaryRange } from "./calorie-diary.range";
import { streakStatus } from "./calorie-diary.streak";
import type { Prisma } from "@prisma/client";

export class CalorieDiaryService {
  constructor(private readonly repository = calorieDiaryRepository) {}
  list(profileId: number, date: string) { return this.repository.list(profileId, date); }
  recent(profileId: number, limit = 30) { return this.repository.recent(profileId, limit); }
  // The read side of the agent endpoint: the same entries and totals as the diary, grouped by day.
  async range(profileId: number, query: AgentDiaryRangeQuery) {
    const entries = await this.repository.entriesBetween(profileId, query.from, query.to);
    return buildDiaryRange({ from: query.from, to: query.to, entries });
  }
  // One entry as an agent reads it, with its day.
  async agentEntry(profileId: number, id: number) {
    const entry = await this.repository.entryById(profileId, id);
    return entry ? { date: entry.date, entry: agentEntry(entry) } : null;
  }
  async agentUpdate(profileId: number, id: number, patch: AgentEntryPatchInput) {
    const entry = await this.repository.agentUpdate(profileId, id, patch);
    return entry ? { date: entry.date, entry: agentEntry(entry) } : null;
  }
  async activity(profileId: number, query: DiaryActivityQuery) {
    const [recentDates, days] = await Promise.all([
      this.repository.recentLoggedDates(profileId),
      this.repository.loggedDatesBetween(profileId, query.from, query.to),
    ]);
    const { streak, state, daysSinceLastEntry } = streakStatus(recentDates, query.today);
    return { streak, streakState: state, daysSinceLastEntry, days };
  }
  create(profileId: number, input: DiaryCreateInput, idempotencyKey: string, options: { aiAssisted?: boolean } = {}) {
    return this.repository.create(profileId, input, idempotencyKey, options);
  }
  createQuick(profileId: number, input: DiaryQuickCreateInput, idempotencyKey: string, options: { aiAssisted?: boolean } = {}) {
    return this.repository.createQuick(profileId, input, idempotencyKey, options);
  }
  update(profileId: number, id: number, patch: DiaryPatchInput) {
    return this.repository.update(profileId, id, patch);
  }
  // The catalog portions this entry can switch to (empty for a quick entry or a food without portions); null when it does not exist.
  portionsForEntry(profileId: number, id: number) {
    return this.repository.portionsForEntry(profileId, id);
  }
  delete(profileId: number, id: number) { return this.repository.delete(profileId, id); }
  recentAgentEntries(profileId: number, date: string, since: Date) { return this.repository.recentAgentEntries(profileId, date, since); }
  hasOperation(profileId: number, idempotencyKey: string) { return this.repository.hasOperation(profileId, idempotencyKey); }
  getBatchOperation(profileId: number, batchKey: string) { return this.repository.getBatchOperation(profileId, batchKey); }
  claimBatchOperation(profileId: number, batchKey: string, requestDigest: string) { return this.repository.claimBatchOperation(profileId, batchKey, requestDigest); }
  recordBatchOperation(profileId: number, batchKey: string, results: Prisma.InputJsonValue) {
    return this.repository.recordBatchOperation(profileId, batchKey, results);
  }
}

export const calorieDiaryService = new CalorieDiaryService();
