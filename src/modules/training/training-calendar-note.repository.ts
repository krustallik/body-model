import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import type { CalendarNoteListQuery, TrainingCalendarNoteDto } from "./training-calendar-note.schema";

type CalendarNoteRow = {
  id: number;
  date: string;
  note: string;
  createdAt: Date;
  updatedAt: Date;
};

function toDto(row: CalendarNoteRow): TrainingCalendarNoteDto {
  return {
    id: row.id,
    date: row.date,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class TrainingCalendarNoteRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async list(profileId: number, query: CalendarNoteListQuery = {}): Promise<TrainingCalendarNoteDto[]> {
    const dateFilter: { gte?: string; lte?: string } = {};
    if (query.from) dateFilter.gte = query.from;
    if (query.to) dateFilter.lte = query.to;
    const rows = await this.client.trainingCalendarNote.findMany({
      where: {
        profileId,
        ...(Object.keys(dateFilter).length > 0 ? { date: dateFilter } : {}),
      },
      orderBy: [{ date: "asc" }],
      select: {
        id: true,
        date: true,
        note: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return rows.map(toDto);
  }

  async upsert(profileId: number, date: string, note: string): Promise<TrainingCalendarNoteDto> {
    const row = await this.client.trainingCalendarNote.upsert({
      where: {
        profileId_date: { profileId, date },
      },
      create: {
        profileId,
        date,
        note,
      },
      update: {
        note,
      },
      select: {
        id: true,
        date: true,
        note: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return toDto(row);
  }

  async deleteByDate(profileId: number, date: string): Promise<boolean> {
    const result = await this.client.trainingCalendarNote.deleteMany({
      where: { profileId, date },
    });
    return result.count > 0;
  }
}

export const trainingCalendarNoteRepository = new TrainingCalendarNoteRepository();
