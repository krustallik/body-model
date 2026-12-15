/**
 * Typing distance for Ukrainian words on the standard Ukrainian PC keyboard (JCUKEN). A typo is most often a neighbouring
 * key pressed by mistake, so replacing a letter with one next to it costs less than replacing it with a distant one.
 * Pure: no I/O, no clock.
 */

// Letter rows as they sit on the keyboard, with the horizontal offset of each row (the home row sits a quarter key
// right, the bottom row three quarters right). `ґ` is left out: its key differs between the Windows and Mac layouts.
const ROWS: ReadonlyArray<{ letters: string; offset: number }> = [
  { letters: 'йцукенгшщзхї', offset: 0 },
  { letters: 'фівапролджє', offset: 0.25 },
  { letters: 'ячсмитьбю', offset: 0.75 },
];

type KeyPosition = { row: number; x: number };
const POSITIONS = new Map<string, KeyPosition>();
ROWS.forEach(({ letters, offset }, row) => {
  [...letters].forEach((letter, column) => POSITIONS.set(letter, { row, x: column + offset }));
});

/** The cost of replacing one letter with another that is next to it on the keyboard. */
export const NEIGHBOUR_SUBSTITUTION_COST = 0.5;

/** True when two letters are neighbours on the keyboard: next to each other in a row, or touching in a row above/below. */
export function areKeyNeighbours(a: string, b: string): boolean {
  const pa = POSITIONS.get(a);
  const pb = POSITIONS.get(b);
  if (!pa || !pb || a === b) return false;
  const dx = Math.abs(pa.x - pb.x);
  if (pa.row === pb.row) return dx <= 1.0 + 1e-9;
  if (Math.abs(pa.row - pb.row) === 1) return dx <= 0.75 + 1e-9;
  return false;
}

/** Cost of replacing `from` by `to`: 0 for the same letter, 0.5 for a neighbouring key, 1 for any other letter. */
export function substitutionCost(from: string, to: string): number {
  if (from === to) return 0;
  return areKeyNeighbours(from, to) ? NEIGHBOUR_SUBSTITUTION_COST : 1;
}

/**
 * Optimal string alignment distance where a replacement next to a key costs NEIGHBOUR_SUBSTITUTION_COST. Insertion,
 * deletion and swapping two neighbouring letters cost 1.
 */
export function typingDistance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) rows.push(Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      let value = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + substitutionCost(a[i - 1], b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2][j - 2] + 1);
      rows[i][j] = value;
    }
  }
  return rows[a.length][b.length];
}
