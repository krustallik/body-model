import { z } from "zod";
import { CalendarDateSchema } from "./day.schema";
import { HISTORY_MAX_PAGE } from "./history-pagination";

const queryPage = z.preprocess(
  (value) => (typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value),
  z.number().int().min(1).max(HISTORY_MAX_PAGE).default(1),
);

export const HistoryPageQuerySchema = z.object({
  from: CalendarDateSchema.optional(),
  to: CalendarDateSchema,
  page: queryPage,
}).strict().refine(({ from, to }) => !from || from <= to, {
  path: ["to"],
  message: "to must not be earlier than from",
});

export type HistoryPageQuery = z.infer<typeof HistoryPageQuerySchema>;
