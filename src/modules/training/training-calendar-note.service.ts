import { trainingCalendarNoteRepository, type TrainingCalendarNoteRepository } from "./training-calendar-note.repository";
import type {
  CalendarNoteListQuery,
  TrainingCalendarNoteDto,
  UpsertCalendarNoteInput,
} from "./training-calendar-note.schema";

export class TrainingCalendarNoteService {
  constructor(private readonly repository: TrainingCalendarNoteRepository = trainingCalendarNoteRepository) {}

  async listNotes(profileId: number, query: CalendarNoteListQuery = {}): Promise<TrainingCalendarNoteDto[]> {
    return this.repository.list(profileId, query);
  }

  async saveNote(profileId: number, input: UpsertCalendarNoteInput): Promise<TrainingCalendarNoteDto | null> {
    if (input.note.length === 0) {
      await this.repository.deleteByDate(profileId, input.date);
      return null;
    }
    return this.repository.upsert(profileId, input.date, input.note);
  }

  async deleteNote(profileId: number, date: string): Promise<boolean> {
    return this.repository.deleteByDate(profileId, date);
  }
}

export const trainingCalendarNoteService = new TrainingCalendarNoteService();
