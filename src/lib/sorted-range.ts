/** The items of a list sorted by time that fall between two moments, both included. */
export function itemsBetween<T>(
  sorted: readonly T[],
  timeOf: (item: T) => Date,
  from: Date,
  to: Date,
): T[] {
  const firstWhere = (matches: (time: Date) => boolean) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (matches(timeOf(sorted[middle]!))) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  return sorted.slice(firstWhere((time) => time >= from), firstWhere((time) => time > to));
}
