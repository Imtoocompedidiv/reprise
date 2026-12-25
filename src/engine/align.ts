/**
 * Finds which row and which column of one sheet became which row and which column of another.
 *
 * Columns first: a column is recognised by its title and by the set of values it holds, whatever the
 * order of the rows. Then rows, read through the columns found, in four stages that each work on what
 * the previous one left:
 *   1. rows whose content is unique on both sides are anchors, first on all columns, then on the columns
 *      that changed little, then on single columns that act as identifiers;
 *   2. anchors extend to their neighbours while the content is the same, which settles repeated rows;
 *   3. between two anchors, dynamic programming on the similarity of rows finds the edited ones;
 *   4. rows still alone are looked up by their rarest values, wherever they are: moved and edited.
 *
 * With n rows and c columns, stage 1 and 2 cost O(n c + n log n). Stage 3 costs the product of the two
 * sides of each gap, bounded by BUDGET for the sheet: beyond, only a band around the diagonal is tried.
 */
import type { Formulas } from "./formula.ts";
import type { Grid } from "./grid.ts";
import { longestIncreasing } from "./sequence.ts";
import { NUMBER, TEXT, type Values } from "./values.ts";

const BUDGET = 6_000_000;
/** Two rows in the same place are one edited row above this similarity, two distant rows above the second. */
const SAME_PLACE = 0.4, ELSEWHERE = 0.55;

export interface Alignment {
  /** Place in the other sheet of each row and column of the base, 0 when it is gone. */
  rows: Int32Array;
  columns: Int32Array;
}

/** What a cell says, for the purpose of recognising it: a constant, or the shape of a formula. */
export function tokensOf(grid: Grid, formulas: Formulas): Int32Array {
  return grid.content.map((c) => (c >= 0 ? c : -formulas.template(grid.formulas[-c - 1].id) - 1));
}
const mix = (h: number, v: number) => {
  h = Math.imul(h ^ v, 0x9e3779b1);
  return h ^ (h >>> 15);
};

interface ColumnProfile {
  title: number;
  /** Smallest distinct hashes of the values, sorted. Complete when there are fewer than SKETCH of them. */
  sketch: Int32Array;
  distinct: number;
  filled: number;
}
const SKETCH = 512;

function profileColumns(grid: Grid, tokens: Int32Array, values: Values): ColumnProfile[] {
  const counts = new Int32Array(grid.width + 2);
  for (let k = 0; k < tokens.length; k++) if (tokens[k]) counts[grid.column[k] + 1]++;
  for (let c = 1; c < counts.length; c++) counts[c] += counts[c - 1];
  const at = counts.slice();
  const hashes = new Int32Array(at[at.length - 1]);
  const titles = new Int32Array(grid.width + 1);
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k], c = grid.column[k];
    if (!token) continue;
    hashes[at[c]++] = mix(0x1234567, token);
    if (!titles[c] && token > 0 && values.kinds[token] === TEXT) titles[c] = token;
  }
  return Array.from({ length: grid.width + 1 }, (_, c) => {
    const own = hashes.subarray(counts[c], counts[c + 1] ?? counts[c]).slice().sort();
    let distinct = 0;
    for (let i = 0; i < own.length; i++) if (!i || own[i] !== own[i - 1]) own[distinct++] = own[i];
    return { title: titles[c], sketch: own.slice(0, SKETCH), distinct, filled: (counts[c + 1] ?? counts[c]) - counts[c] };
  });
}
/** Share of the values of the smaller column found in the other one, and share of all values in common. */
function shareOf(a: ColumnProfile, b: ColumnProfile): { contained: number; common: number } {
  const whole = a.distinct <= SKETCH && b.distinct <= SKETCH;
  let i = 0, j = 0, both = 0, seen = 0;
  while (i < a.sketch.length && j < b.sketch.length && (whole || seen < SKETCH)) {
    seen++;
    if (a.sketch[i] === b.sketch[j]) {
      both++;
      i++;
      j++;
    } else if (a.sketch[i] < b.sketch[j]) i++;
    else j++;
  }
  if (whole) return { contained: both / Math.max(1, Math.min(a.distinct, b.distinct)), common: both / Math.max(1, a.distinct + b.distinct - both) };
  // A bottom-k sketch estimates the share in common; the inclusion follows from the sizes.
  const common = both / Math.max(1, seen);
  const shared = (common * (a.distinct + b.distinct)) / (1 + common);
  return { contained: Math.min(1, shared / Math.max(1, Math.min(a.distinct, b.distinct))), common };
}

function alignColumns(a: ColumnProfile[], b: ColumnProfile[]): Int32Array {
  const n = a.length - 1, m = b.length - 1;
  const to = new Int32Array(n + 1), taken = new Uint8Array(m + 1);
  const score = (i: number, j: number) => {
    const p = a[i], q = b[j];
    if (!p.filled || !q.filled) return p.filled === q.filled ? 0.25 : 0.02;
    const { contained } = shareOf(p, q);
    return p.title && q.title ? (p.title === q.title ? 0.5 : 0) + 0.5 * contained : contained;
  };
  const match = (i: number, j: number) => {
    to[i] = j;
    taken[j] = 1;
  };
  let first = 1, lastA = n, lastB = m;
  while (first <= n && first <= m && score(first, first) > 0.9) match(first, first++);
  while (lastA >= first && lastB >= first && score(lastA, lastB) > 0.9) match(lastA--, lastB--);
  const u = lastA - first + 1, v = lastB - first + 1;
  if (u > 0 && v > 0) {
    if (u * v <= 2_000_000) {
      const pairs = weightedDiff(u, v, (i, j) => {
        const s = score(first + i, first + j);
        return s >= 0.2 ? s : 0;
      });
      for (const [i, j] of pairs) match(first + i, first + j);
    } else for (let i = 0; i < Math.min(u, v); i++) match(first + i, first + i);
    // Columns taken elsewhere.
    const pairs: [number, number, number][] = [];
    for (let i = first; i <= lastA; i++)
      if (!to[i] && a[i].filled) for (let j = first; j <= lastB; j++) if (!taken[j] && b[j].filled && u * v <= 2_000_000) pairs.push([score(i, j), i, j]);
    pairs.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
    for (const [s, i, j] of pairs) if (s >= 0.6 && !to[i] && !taken[j]) match(i, j);
    // As many strangers on both sides between the same neighbours: the columns were rewritten in place.
    for (let i = first; i <= lastA; i++) {
      if (to[i]) continue;
      let end = i;
      while (end <= lastA && !to[end]) end++;
      const before = to[i - 1] ?? 0, after = end <= n ? to[end] : m + 1;
      if (after - before === end - i + 1) for (let k = i; k < end; k++) if (!taken[before + 1 + k - i]) match(k, before + 1 + k - i);
      i = end;
    }
  }
  return to;
}

/** Best increasing set of pairs for a score where 0 forbids the pair. Classic quadratic alignment, within a band. */
function weightedDiff(u: number, v: number, score: (i: number, j: number) => number, band = Infinity): [number, number][] {
  const width = v + 1;
  const total = new Float64Array(width), above = new Float64Array(width);
  const step = new Uint8Array((u + 1) * width);
  for (let i = 1; i <= u; i++) {
    above.set(total);
    const middle = (i * v) / u;
    for (let j = 1; j <= v; j++) {
      let best = above[j], way = 1;
      if (total[j - 1] > best) {
        best = total[j - 1];
        way = 2;
      }
      if (Math.abs(j - middle) <= band) {
        const s = score(i - 1, j - 1);
        // ">=" gives the diagonal the preference: among equal rows, the nearest are paired.
        if (s > 0 && above[j - 1] + s >= best) {
          best = above[j - 1] + s;
          way = 3;
        }
      }
      total[j] = best;
      step[i * width + j] = way;
    }
  }
  const pairs: [number, number][] = [];
  for (let i = u, j = v; i > 0 && j > 0; ) {
    const way = step[i * width + j];
    if (way === 3) pairs.push([--i, --j]);
    else if (way === 2) j--;
    else i--;
  }
  return pairs.reverse();
}

/** Counts pairs of integers. A Map does the same with ten times the memory on large sheets. */
class Tally {
  #first = new Int32Array(0);
  #second = new Int32Array(0);
  #count = new Int32Array(0);

  reserve(most: number) {
    const size = 2 << Math.ceil(Math.log2(Math.max(8, most)));
    [this.#first, this.#second, this.#count] = [new Int32Array(size), new Int32Array(size), new Int32Array(size)];
  }
  #find(first: number, second: number): number {
    const last = this.#count.length - 1;
    let at = mix(mix(first, 0x2545f491), second) & last;
    while (this.#count[at] && (this.#first[at] !== first || this.#second[at] !== second)) at = (at + 1) & last;
    return at;
  }
  add(first: number, second: number) {
    const at = this.#find(first, second);
    this.#first[at] = first;
    this.#second[at] = second;
    this.#count[at]++;
  }
  get(first: number, second: number): number {
    return this.#count.length ? this.#count[this.#find(first, second)] : 0;
  }
}

/** Compares rows of two grids, seen through a correspondence of their columns. */
class RowReader {
  readonly a: Grid;
  readonly b: Grid;
  readonly ta: Int32Array;
  readonly tb: Int32Array;
  /** Column of the base for each column of b, 0 for a new one. */
  readonly back: Int32Array;
  readonly gone: Uint8Array;
  readonly values: Values;
  readonly #frequency = new Tally();
  #rows = 0;
  readonly #words = new Map<number, Set<string>>();

  constructor(a: Grid, b: Grid, ta: Int32Array, tb: Int32Array, columns: Int32Array, values: Values) {
    this.a = a;
    this.b = b;
    this.ta = ta;
    this.tb = tb;
    this.values = values;
    this.back = new Int32Array(b.width + 1);
    this.gone = new Uint8Array(a.width + 1);
    for (let c = 1; c <= a.width; c++) {
      if (columns[c]) this.back[columns[c]] = c;
      else this.gone[c] = 1;
    }
  }
  /** Fingerprint of a row on the columns of `view`, 0 for a row that has nothing there. */
  keyA(r: number, view: Uint8Array) {
    let h1 = 17, h2 = 0, any = false;
    for (let k = this.a.start[r]; k < this.a.start[r + 1]; k++) {
      const c = this.a.column[k];
      if (!this.ta[k] || this.gone[c] || !view[c]) continue;
      h1 = mix(h1 + c, this.ta[k]);
      h2 = mix(h2 ^ this.ta[k], c * 0x5bd1);
      any = true;
    }
    return any ? (h1 >>> 0) * 2097152 + (h2 >>> 11) + 1 : 0;
  }
  keyB(r: number, view: Uint8Array) {
    // Columns may have been reordered: read them in the order of the base.
    const cells: [number, number][] = [];
    let sorted = true;
    for (let k = this.b.start[r]; k < this.b.start[r + 1]; k++) {
      const c = this.back[this.b.column[k]];
      if (!this.tb[k] || !c || !view[c]) continue;
      if (cells.length && cells[cells.length - 1][0] > c) sorted = false;
      cells.push([c, this.tb[k]]);
    }
    if (!sorted) cells.sort((p, q) => p[0] - q[0]);
    let h1 = 17, h2 = 0;
    for (const [c, token] of cells) {
      h1 = mix(h1 + c, token);
      h2 = mix(h2 ^ token, c * 0x5bd1);
    }
    return cells.length ? (h1 >>> 0) * 2097152 + (h2 >>> 11) + 1 : 0;
  }
  blankA(r: number) {
    for (let k = this.a.start[r]; k < this.a.start[r + 1]; k++) if (this.ta[k]) return false;
    return true;
  }
  blankB(r: number) {
    for (let k = this.b.start[r]; k < this.b.start[r + 1]; k++) if (this.tb[k]) return false;
    return true;
  }
  /** Whether some text of the first row became a text without a word in common. */
  saysOtherwise(i: number, j: number): boolean {
    const { a, b, ta, tb } = this, isText = (token: number) => token > 0 && this.values.kinds[token] === TEXT;
    for (let k = a.start[i]; k < a.start[i + 1]; k++)
      for (let q = b.start[j]; isText(ta[k]) && q < b.start[j + 1]; q++)
        if (this.back[b.column[q]] === a.column[k] && isText(tb[q]) && ta[k] !== tb[q] && this.#nearness(ta[k], tb[q]) <= 0.3) return true;
    return false;
  }
  /** Whether two rows hold one cell each, in the same column. */
  isLoneCell(i: number, j: number): boolean {
    const only = (grid: Grid, tokens: Int32Array, r: number) => {
      let found = 0;
      for (let k = grid.start[r]; k < grid.start[r + 1]; k++) if (tokens[k]) found = found ? -1 : grid.column[k];
      return found;
    };
    const x = only(this.a, this.ta, i), y = only(this.b, this.tb, j);
    return x > 0 && y > 0 && this.back[y] === x;
  }
  /** Counts how often each value appears in its column, to weigh rare values more. */
  weigh() {
    if (this.#rows) return;
    this.#rows = this.a.used + this.b.used;
    this.#frequency.reserve(this.ta.length + this.tb.length);
    for (let k = 0; k < this.ta.length; k++) if (this.ta[k]) this.#frequency.add(this.a.column[k], this.ta[k]);
    for (let k = 0; k < this.tb.length; k++) if (this.tb[k]) this.#frequency.add(this.back[this.b.column[k]], this.tb[k]);
  }
  /** Rare values identify a row better than common ones, and a sentence better than a word or a number. */
  #weight(column: number, token: number) {
    // Half, because a value that did not change was counted in both sheets.
    const rarity = 1 + Math.log2((this.#rows + 1) / Math.max(1, Math.ceil(this.#frequency.get(column, token) / 2)));
    if (token < 0 || this.values.kinds[token] !== TEXT) return rarity / 2;
    const words = this.#split(token, this.values.data[token] as string).size;
    return rarity * Math.min(2, (1 + words) / 2);
  }
  frequency(column: number, token: number) {
    return this.#frequency.get(column, token);
  }
  /** From 0 to 1: weight of what two rows have in common over the weight of all they say. */
  similarity(i: number, j: number): number {
    const { a, b, ta, tb, back, gone } = this;
    let common = 0, all = 0, likeWords = 0, otherWords = 0;
    // Few cells per row: a nested search is cheaper than sorting the columns of b.
    let seen = 0;
    for (let k = a.start[i]; k < a.start[i + 1]; k++) {
      const token = ta[k], c = a.column[k];
      if (!token || gone[c]) continue;
      let other = 0;
      for (let q = b.start[j]; q < b.start[j + 1]; q++)
        if (back[b.column[q]] === c) {
          other = tb[q];
          break;
        }
      const w = this.#weight(c, token);
      if (other) seen++;
      if (other === token) {
        common += w;
        all += w;
        if (token > 0 && this.values.kinds[token] === TEXT) likeWords++;
      } else {
        const most = other ? Math.max(w, this.#weight(c, other)) : w;
        const near = other ? this.#nearness(token, other) : 0;
        if (near > 0.3) likeWords++;
        else if (token > 0 && other > 0 && this.values.kinds[token] === TEXT && this.values.kinds[other] === TEXT) otherWords++;
        all += most;
        common += near * most;
      }
    }
    let size = 0;
    for (let q = b.start[j]; q < b.start[j + 1]; q++) {
      const c = back[b.column[q]];
      if (!tb[q] || !c) continue;
      size++;
      // Values that only the second row has weigh half: filling an empty cell is the most common edit.
      if (size > seen && !this.#has(i, c)) all += 0.5 * this.#weight(c, tb[q]);
    }
    if (!all) return 0;
    // Rows whose words differ are about something else, whatever numbers they share.
    return otherWords && !likeWords ? Math.min(0.3, common / all) : common / all;
  }
  #has(i: number, column: number) {
    for (let k = this.a.start[i]; k < this.a.start[i + 1]; k++) if (this.a.column[k] === column) return this.ta[k] !== 0;
    return false;
  }
  #nearness(x: number, y: number): number {
    if (x < 0 || y < 0) return 0;
    const { kinds, data } = this.values;
    if (kinds[x] === NUMBER && kinds[y] === NUMBER) return 0.2;
    if (kinds[x] !== TEXT || kinds[y] !== TEXT) return 0;
    const p = this.#split(x, data[x] as string), q = this.#split(y, data[y] as string);
    if (p.size + q.size === 0) return 0;
    let both = 0;
    for (const w of p) if (q.has(w)) both++;
    return (1.8 * both) / (p.size + q.size);
  }
  #split(id: number, text: string): Set<string> {
    let set = this.#words.get(id);
    if (!set) this.#words.set(id, (set = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])));
    return set;
  }
}

export function alignGrids(a: Grid, b: Grid, values: Values, formulas: Formulas): Alignment {
  const ta = tokensOf(a, formulas), tb = tokensOf(b, formulas);
  // A sheet that was emptied lost its rows. Its columns have nothing left to be recognised by, and are still there.
  if (!tb.some(Boolean)) return { columns: Int32Array.from({ length: a.width + 1 }, (_, c) => c), rows: new Int32Array(a.used + 1) };
  const pa = profileColumns(a, ta, values), pb = profileColumns(b, tb, values);
  const columns = alignColumns(pa, pb);
  return { columns, rows: alignRows(new RowReader(a, b, ta, tb, columns, values), views(pa, pb, columns, a.used)) };
}

/** Sets of columns through which rows are recognised, from the strictest to the loosest. */
function views(pa: ColumnProfile[], pb: ColumnProfile[], columns: Int32Array, rows: number): Uint8Array[] {
  const all = new Uint8Array(pa.length).fill(1);
  const stable = new Uint8Array(pa.length), identifiers: [number, number][] = [];
  let steady = 0, kept = 0;
  for (let c = 1; c < pa.length; c++) {
    if (!columns[c] || !pa[c].filled) continue;
    kept++;
    const { common } = shareOf(pa[c], pb[columns[c]]);
    if (common >= 0.6) {
      stable[c] = 1;
      steady++;
    }
    if (pa[c].distinct > rows / 2 && common > 0.3) identifiers.push([common, c]);
  }
  const result = [all];
  if (steady && steady < kept) result.push(stable);
  identifiers.sort((p, q) => q[0] - p[0] || p[1] - q[1]);
  for (const [, c] of identifiers.slice(0, 4)) {
    const one = new Uint8Array(pa.length);
    one[c] = 1;
    result.push(one);
  }
  return result;
}

function alignRows(reader: RowReader, views: Uint8Array[]): Int32Array {
  const n = reader.a.used, m = reader.b.used;
  const to = new Int32Array(n + 2), from = new Int32Array(m + 2);
  const match = (i: number, j: number) => {
    to[i] = j;
    from[j] = i;
  };
  const keysA = new Float64Array(n + 2), keysB = new Float64Array(m + 2);
  for (let r = 1; r <= n; r++) keysA[r] = reader.keyA(r, views[0]);
  for (let r = 1; r <= m; r++) keysB[r] = reader.keyB(r, views[0]);

  let top = 1;
  while (top <= n && top <= m && keysA[top] === keysB[top]) match(top, top++);
  let endA = n, endB = m;
  while (endA >= top && endB >= top && keysA[endA] === keysB[endB]) match(endA--, endB--);

  const open = (r: number, side: Int32Array) => side[r] === 0;
  const extend = () => {
    const order = longestIncreasing(to.subarray(0, n + 1));
    // Rows that kept their order speak first, so that a moved row does not take blanks from them.
    for (const still of [1, 0]) {
      for (let i = 1; i < n; i++)
        if (to[i] && order[i] === still)
          for (let p = i + 1, q = to[i] + 1; p <= n && q <= m && !to[p] && !from[q] && keysA[p] === keysB[q]; p++, q++) {
            match(p, q);
            order[p] = still;
          }
      for (let i = n; i > 1; i--)
        if (to[i] && order[i] === still)
          for (let p = i - 1, q = to[i] - 1; p > 0 && q > 0 && !to[p] && !from[q] && keysA[p] === keysB[q]; p--, q--) {
            match(p, q);
            order[p] = still;
          }
    }
  };
  const remaining = () => {
    const left: number[] = [], right: number[] = [];
    for (let r = top; r <= endA; r++) if (open(r, to)) left.push(r);
    for (let r = top; r <= endB; r++) if (open(r, from)) right.push(r);
    return { left, right };
  };

  let rest = remaining();
  for (let v = 0; v < views.length && rest.left.length && rest.right.length; v++) {
    if (v) reader.weigh();
    const ofA = new Map<number, number>(), ofB = new Map<number, number>();
    const index = (rows: number[], map: Map<number, number>, key: (r: number) => number) => {
      for (const r of rows) {
        const k = key(r);
        if (k) map.set(k, map.has(k) ? -1 : r);
      }
    };
    index(rest.left, ofA, (r) => (v ? reader.keyA(r, views[v]) : keysA[r]));
    index(rest.right, ofB, (r) => (v ? reader.keyB(r, views[v]) : keysB[r]));
    for (const [key, i] of ofA) {
      const j = ofB.get(key);
      if (i > 0 && j !== undefined && j > 0 && (!v || reader.similarity(i, j) >= SAME_PLACE)) match(i, j);
    }
    extend();
    rest = remaining();
  }
  if (rest.left.length && rest.right.length) {
    reader.weigh();
    fillGaps(reader, to, from, n, m, match);
    rest = remaining();
  }
  if (rest.left.length && rest.right.length) findElsewhere(reader, rest.left, rest.right, match);
  return to.slice(0, n + 1);
}

/** Pairs the edited rows between two rows already recognised. */
function fillGaps(reader: RowReader, to: Int32Array, from: Int32Array, n: number, m: number, match: (i: number, j: number) => void) {
  const order = longestIncreasing(to.subarray(0, n + 1));
  const gaps: { left: number[]; right: number[] }[] = [];
  let left: number[] = [], last = 0, size = 0;
  for (let i = 1; i <= n + 1; i++) {
    if (i <= n && !order[i]) {
      if (!to[i]) left.push(i);
      continue;
    }
    const end = i <= n ? to[i] : m + 1;
    if (left.length) {
      const right: number[] = [];
      for (let j = last + 1; j < end; j++) if (!from[j]) right.push(j);
      if (right.length) {
        gaps.push({ left, right });
        size += left.length * right.length;
      }
      left = [];
    }
    last = end;
  }
  const thrift = Math.min(1, BUDGET / size);
  for (const { left, right } of gaps) {
    const blankA = left.map((r) => reader.blankA(r)), blankB = right.map((r) => reader.blankB(r));
    const pairs = weightedDiff(left.length, right.length, (i, j) => {
      // A blank row that was filled, or a row that was cleared: only for want of anything better.
      if (blankA[i] || blankB[j]) return blankA[i] && blankB[j] ? 0.3 : 0.001;
      const s = reader.similarity(left[i], right[j]);
      if (s >= SAME_PLACE) return s;
      if (left.length !== right.length || i !== j) return 0;
      // As many rows on both sides: little in common is enough, and a lone cell has nothing else to be recognised by.
      // A row that got other words stays another row, or what one side says of the old one would go to the new one.
      return (s >= 0.15 && !reader.saysOtherwise(left[i], right[j])) || reader.isLoneCell(left[i], right[j]) ? Math.max(s, 0.1) : 0;
    }, thrift < 1 ? Math.max(8, (right.length * thrift) / 2) : Infinity);
    for (const [i, j] of pairs) match(left[i], right[j]);
  }
}

/** Pairs rows that were both moved and edited, through the values that few rows have. */
function findElsewhere(reader: RowReader, left: number[], right: number[], match: (i: number, j: number) => void) {
  const { a, b, ta, tb, back } = reader;
  const holders = new Map<number, number[]>();
  const key = (c: number, token: number) => (token + 1073741824) * 16385 + c;
  for (const i of left)
    for (let k = a.start[i]; k < a.start[i + 1]; k++) {
      const c = a.column[k];
      if (!ta[k] || reader.frequency(c, ta[k]) > 6) continue;
      const list = holders.get(key(c, ta[k]));
      if (list) list.push(i);
      else holders.set(key(c, ta[k]), [i]);
    }
  const pairs: [number, number, number][] = [];
  for (const j of right) {
    const candidates = new Set<number>();
    for (let k = b.start[j]; k < b.start[j + 1]; k++) for (const i of holders.get(key(back[b.column[k]], tb[k])) ?? []) candidates.add(i);
    for (const i of candidates) {
      const s = reader.similarity(i, j);
      if (s >= ELSEWHERE) pairs.push([s, i, j]);
    }
  }
  pairs.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
  const usedA = new Set<number>(), usedB = new Set<number>();
  for (const [, i, j] of pairs)
    if (!usedA.has(i) && !usedB.has(j)) {
      usedA.add(i);
      usedB.add(j);
      match(i, j);
    }
}
