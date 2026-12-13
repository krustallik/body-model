/**
 * Answer options are written from lightest to heaviest. Showing them in that order
 * tells the user which button means "light" or "heavy" and invites picking by
 * outcome instead of describing the shift. This returns an index order for the
 * scored options that is random but never monotone (neither ascending nor
 * descending), and keeps a trailing neutral option ("not sure") last.
 */
export function randomAnswerOrder(optionCount: number, random: () => number = Math.random): number[] {
  const scored = Math.max(0, optionCount - 1);
  const tail = optionCount > 0 ? [optionCount - 1] : [];
  if (scored < 3) return [...Array.from({ length: scored }, (_, index) => index), ...tail];

  const isMonotone = (order: number[]) =>
    order.every((value, index) => index === 0 || value > order[index - 1]!)
    || order.every((value, index) => index === 0 || value < order[index - 1]!);

  for (let attempt = 0; attempt < 32; attempt += 1) {
    const order = Array.from({ length: scored }, (_, index) => index);
    for (let index = order.length - 1; index > 0; index -= 1) {
      const swap = Math.min(index, Math.floor(random() * (index + 1)));
      [order[index], order[swap]] = [order[swap]!, order[index]!];
    }
    if (!isMonotone(order)) return [...order, ...tail];
  }
  // Deterministic non-monotone fallback if the random source is degenerate.
  const fallback = Array.from({ length: scored }, (_, index) => index);
  [fallback[0], fallback[1]] = [fallback[1]!, fallback[0]!];
  return [...fallback, ...tail];
}
