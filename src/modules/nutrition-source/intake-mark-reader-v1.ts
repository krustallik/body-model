import { isIntakeMarkLevel, type IntakeMark } from "./intake-mark";

type IntakeMarkReaderClient = {
  intakeMark?: { findMany?: (args: unknown) => Promise<Array<{ date: string; level: string }>> };
};

/** The person's intake notes of a period, for the model. A level this version does not know is left out. */
export async function readIntakeMarksV1(
  client: unknown, profileId: number, fromDate: string, toDate: string,
): Promise<IntakeMark[]> {
  const rows = await (client as IntakeMarkReaderClient).intakeMark?.findMany?.({
    where: { profileId, date: { gte: fromDate, lte: toDate } },
    orderBy: { date: "asc" },
    select: { date: true, level: true },
  }) ?? [];
  return rows.flatMap(({ date, level }) => (isIntakeMarkLevel(level) ? [{ date, level }] : []));
}
