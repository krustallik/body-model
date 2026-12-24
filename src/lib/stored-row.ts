type DecimalLike = { toNumber(): number };

const isDecimal = (value: unknown): value is DecimalLike => typeof value === "object" && value !== null
  && typeof (value as Partial<DecimalLike>).toNumber === "function";

/**
 * Prisma reads a float, also one inside JSON, with its last digit sometimes off by one,
 * so two readings of the same stored number can differ there.
 */
function sameNumber(left: number, right: number): boolean {
  return left === right || Math.abs(left - right) <= 1e-14 * Math.max(Math.abs(left), Math.abs(right));
}

/** Equality of two values as the database would hold them: key order and the last float digit do not matter. */
export function sameStoredContent(left: unknown, right: unknown): boolean {
  if (typeof left === "number" && typeof right === "number") return sameNumber(left, right);
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
  }
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return left === right;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  const rightValues = right as Record<string, unknown>;
  return leftKeys.length === Object.keys(right).length
    && leftKeys.every((key) => Object.hasOwn(rightValues, key)
      && sameStoredContent((left as Record<string, unknown>)[key], rightValues[key]));
}

function sameValue(stored: unknown, next: unknown, decimalScale: number): boolean {
  if (stored !== null && next !== null && isDecimal(stored)) {
    return Number(stored.toNumber().toFixed(decimalScale)) === Number(Number(next).toFixed(decimalScale));
  }
  return sameStoredContent(stored, next);
}

/**
 * True when writing `next` over the stored row would change nothing, so the write
 * can be skipped. A repeated sync or recalculation then leaves the row, its
 * `updatedAt` and everything fingerprinted from it alone. A field that is
 * `undefined` is not written, so it is not compared. A field missing from the
 * stored selection counts as different.
 */
export function storedRowMatches(
  stored: object | null | undefined,
  next: Readonly<Record<string, unknown>>,
  /** Scale of the decimal columns involved: a value is rounded to it when stored. */
  decimalScale = 4,
): boolean {
  if (stored === null || stored === undefined) return false;
  const row = stored as Record<string, unknown>;
  return Object.entries(next).every(([field, value]) => value === undefined
    || (row[field] !== undefined && sameValue(row[field], value, decimalScale)));
}
