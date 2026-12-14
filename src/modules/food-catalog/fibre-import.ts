export type FibreImportRow = { id: string; fibreG: number };

/**
 * One normalized catalog line to its fibre, or null when the record states none. A stated 0 is a value (0 g of fibre);
 * a missing field is unknown and is never written, so the backfill cannot turn "no data" into zero.
 */
export function fibreImportRowOf(line: string, lineNumber: number): FibreImportRow | null {
  const record = JSON.parse(line) as { id?: unknown; fibreG?: unknown };
  if (typeof record.id !== "string" || record.id === "") throw new Error(`Line ${lineNumber}: missing id`);
  const value = record.fibreG;
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`Line ${lineNumber}: invalid fibreG`);
  return { id: record.id, fibreG: value };
}
