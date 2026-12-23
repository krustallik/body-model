import { z } from "zod";
import { CalendarDateSchema } from "@/modules/days/day.schema";

export const TRAINING_CALENDAR_NOTE_MAX_LENGTH = 500;

export const CalendarNoteListQuerySchema = z.object({
  from: CalendarDateSchema.optional(),
  to: CalendarDateSchema.optional(),
}).strict().refine(
  (query) => !query.from || !query.to || query.from <= query.to,
  { message: "from must be on or before to" },
);

export const UpsertCalendarNoteSchema = z.object({
  date: CalendarDateSchema,
  note: z.string().max(TRAINING_CALENDAR_NOTE_MAX_LENGTH * 2).transform((value) => value.trim()).refine(
    (value) => value.length <= TRAINING_CALENDAR_NOTE_MAX_LENGTH,
    `Note must be ${TRAINING_CALENDAR_NOTE_MAX_LENGTH} characters or fewer`,
  ),
}).strict();

export const DeleteCalendarNoteQuerySchema = z.object({
  date: CalendarDateSchema,
}).strict();

export type TrainingCalendarNoteDto = {
  id: number;
  date: string;
  note: string;
  createdAt: string;
  updatedAt: string;
};

export type CalendarNoteListQuery = z.infer<typeof CalendarNoteListQuerySchema>;
export type UpsertCalendarNoteInput = z.infer<typeof UpsertCalendarNoteSchema>;
