/**
 * Three-way merge of things that cover blocks of cells: validations, links, conditional formats. The
 * versions rarely cut the same area into the same blocks, so what counts is what each cell receives.
 */
import type { Range } from "./refs.ts";

export interface Cover<T> {
  /** Equal for two things that say the same. */
  key: string;
  ranges: Range[];
  item: T;
}
export interface Clash<T> {
  range: Range;
  a: Cover<T> | undefined;
  b: Cover<T> | undefined;
  o: Cover<T> | undefined;
}

/** A text that is equal for two lists that give the same things to the same cells. */
export const signature = <T>(list: Cover<T>[]) =>
  list.map((c) => `${c.key}@${tidy(c.ranges).map((r) => `${r.r1},${r.c1},${r.r2},${r.c2}`).join(" ")}`).sort().join("\n");
/** The same cells, always cut in the same rectangles. */
function tidy(ranges: Range[]): Range[] {
  if (ranges.length < 2) return ranges;
  const cover: Cover<undefined> = { key: "", ranges, item: undefined };
  const rows = cuts([[cover]], "r1", "r2"), columns = cuts([[cover]], "c1", "c2");
  return gather(paint([cover], rows, columns, () => 1), rows, columns, [undefined, cover])[0].ranges;
}

/** Rows and columns where something begins or ends. */
function cuts(covers: Cover<unknown>[][], low: "r1" | "c1", high: "r2" | "c2"): number[] {
  const set = new Set<number>();
  for (const list of covers) for (const c of list) for (const r of c.ranges) set.add(r[low]).add(r[high] + 1);
  return [...set].sort((x, y) => x - y);
}

/**
 * Merges what the cells receive when each receives one thing at most. `choose` settles a cell that both
 * sides changed differently; it is asked once per block. Returns undefined when B changed nothing.
 */
export function mergeCovers<T>(o: Cover<T>[], a: Cover<T>[], b: Cover<T>[], choose: (clash: Clash<T>) => Cover<T> | undefined): Cover<T>[] | undefined {
  const before = signature(o), mine = signature(a), theirs = signature(b);
  if (theirs === before || theirs === mine) return undefined;
  if (mine === before) return b;
  const rows = cuts([o, a, b], "r1", "r2"), columns = cuts([o, a, b], "c1", "c2"), width = columns.length;
  const covers: (Cover<T> | undefined)[] = [undefined], numbers = new Map<string, number>();
  const colour = (cover: Cover<T>) => {
    let n = numbers.get(cover.key);
    if (n === undefined) numbers.set(cover.key, (n = covers.push(cover) - 1));
    return n;
  };
  const [first, out, other] = [o, a, b].map((list) => paint(list, rows, columns, colour));
  const answers = new Map<string, number>();
  for (let i = 0; i < out.length; i++) {
    const [x, y, z] = [first[i], out[i], other[i]];
    if (y === z || z === x) continue;
    if (y === x) out[i] = z;
    else {
      const question = `${x},${y},${z}`;
      let answer = answers.get(question);
      if (answer === undefined) {
        const r = Math.floor(i / width), c = i % width;
        const range = { r1: rows[r], r2: rows[r + 1] - 1, c1: columns[c], c2: columns[c + 1] - 1 };
        const chosen = choose({ range, o: covers[x], a: covers[y], b: covers[z] });
        answers.set(question, (answer = chosen ? numbers.get(chosen.key)! : 0));
      }
      out[i] = answer;
    }
  }
  return gather(out, rows, columns, covers);
}

/** One number per block between two cuts. */
function paint<T>(list: Cover<T>[], rows: number[], columns: number[], colour: (cover: Cover<T>) => number): Int32Array {
  const width = columns.length, grid = new Int32Array(rows.length * width);
  const row = new Map(rows.map((r, i) => [r, i])), column = new Map(columns.map((c, i) => [c, i]));
  for (const cover of list) {
    const n = colour(cover);
    for (const r of cover.ranges)
      for (let y = row.get(r.r1)!; y < row.get(r.r2 + 1)!; y++) grid.fill(n, y * width + column.get(r.c1)!, y * width + column.get(r.c2 + 1)!);
  }
  return grid;
}
/** Cuts a painted grid into rectangles, one list per colour. */
function gather<T>(grid: Int32Array, rows: number[], columns: number[], covers: (Cover<T> | undefined)[]): Cover<T>[] {
  const width = columns.length, ranges = new Map<number, Range[]>();
  let open = new Map<string, Range>();
  for (let y = 0; y + 1 < rows.length; y++) {
    const next = new Map<string, Range>();
    for (let x = 0; x + 1 < width; ) {
      const n = grid[y * width + x], from = x;
      while (x + 1 < width && grid[y * width + x] === n) x++;
      if (!n) continue;
      const key = `${n},${from},${x}`, above = open.get(key);
      if (above) {
        above.r2 = rows[y + 1] - 1;
        next.set(key, above);
      } else {
        const range = { r1: rows[y], r2: rows[y + 1] - 1, c1: columns[from], c2: columns[x] - 1 };
        next.set(key, range);
        const list = ranges.get(n);
        if (list) list.push(range);
        else ranges.set(n, [range]);
      }
    }
    open = next;
  }
  return [...ranges].map(([n, list]) => ({ ...covers[n]!, ranges: list }));
}

/** The same when a cell can receive several things: each one is merged on its own, and never clashes. */
export function mergeLayers<T>(o: Cover<T>[], a: Cover<T>[], b: Cover<T>[]): Cover<T>[] | undefined {
  if (signature(b) === signature(o) || signature(b) === signature(a)) return undefined;
  if (signature(a) === signature(o)) return b;
  const pick = (list: Cover<T>[], key: string) => list.filter((c) => c.key === key);
  const out: Cover<T>[] = [];
  for (const key of new Set([...a, ...b].map((c) => c.key))) {
    const [before, mine, theirs] = [pick(o, key), pick(a, key), pick(b, key)];
    // With one thing at stake, two sides that both differ from the base agree.
    const merged = mergeCovers(before, mine, theirs, () => undefined);
    out.push(...(merged ?? mine));
  }
  return out;
}
