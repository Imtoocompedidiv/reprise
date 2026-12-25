/** Carries formulas from the coordinates of one version of a workbook to those of another one. */
import type { AxisMap } from "./axis.ts";
import {
  AREA, CELL, COLUMNS, DEAD, type Formulas, lex, NAMED, quoteSheet, ROWS, STRIDE, TABLE, writeReference,
} from "./formula.ts";

export interface SheetRoute {
  from: string;
  /** Name on arrival, undefined when the sheet is gone. */
  to: string | undefined;
  rows: AxisMap;
  columns: AxisMap;
}
export interface TableRoute {
  from: string;
  to: string;
  /** New names of the columns that were renamed, by lower-case old name. */
  columns: Map<string, string>;
}

export class Transport {
  readonly #formulas: Formulas;
  readonly #routes = new Map<string, SheetRoute>();
  readonly #byWord = new Map<number, SheetRoute | undefined>();
  readonly #tables = new Map<string, TableRoute>();
  #room = new Int32Array(STRIDE * 8);

  constructor(formulas: Formulas, routes: SheetRoute[], tables: TableRoute[] = []) {
    this.#formulas = formulas;
    for (const route of routes) this.#routes.set(route.from.toLowerCase(), route);
    for (const table of tables) if (table.from !== table.to || table.columns.size) this.#tables.set(table.from.toLowerCase(), table);
  }
  route(name: string): SheetRoute | undefined {
    return this.#routes.get(name.toLowerCase());
  }
  #sheet(word: number): SheetRoute | undefined {
    if (!this.#byWord.has(word)) this.#byWord.set(word, this.route(this.#formulas.words[word]));
    return this.#byWord.get(word);
  }

  /** Moves one reference in place. Coordinates on sheets we do not know stay as they are. */
  #move(own: SheetRoute | undefined, s: Int32Array, at: number, ends = false) {
    const kind = s[at];
    if (kind === DEAD) return this.#kill(s, at);
    if (kind === TABLE) {
      const table = this.#tables.get(this.#formulas.words[s[at + 2]].toLowerCase());
      if (table) {
        s[at + 2] = this.#formulas.word(table.to);
        s[at + 3] = this.#formulas.word(renameColumns(this.#formulas.words[s[at + 3]], table.columns));
      }
      return;
    }
    const route = s[at + 2] ? this.#sheet(s[at + 2]) : own;
    if (!route) return;
    if (route.to === undefined) return this.#kill(s, at);
    if (s[at + 2]) s[at + 2] = this.#formulas.word(route.to);
    if (kind === NAMED) return;
    if (s[at + 3]) {
      // A 3-D reference designates the same cells of several sheets, which may have changed differently.
      const last = this.#sheet(s[at + 3]);
      if (last?.to !== undefined) s[at + 3] = this.#formulas.word(last.to);
      return;
    }
    if (kind === CELL) {
      s[at + 4] = s[at + 6] = route.rows.at(s[at + 4]);
      s[at + 5] = s[at + 7] = route.columns.at(s[at + 5]);
      if (!s[at + 4] || !s[at + 5]) this.#kill(s, at);
      return;
    }
    if (kind === AREA || kind === ROWS) {
      if (ends) {
        s[at + 4] = route.rows.at(s[at + 4]);
        s[at + 6] = route.rows.at(s[at + 6]);
      } else if (route.rows.span(s[at + 4], s[at + 6])) {
        s[at + 4] = route.rows.low;
        s[at + 6] = route.rows.high;
      } else return this.#kill(s, at);
    }
    if (kind === AREA || kind === COLUMNS) {
      if (ends) {
        s[at + 5] = route.columns.at(s[at + 5]);
        s[at + 7] = route.columns.at(s[at + 7]);
      } else if (route.columns.span(s[at + 5], s[at + 7])) {
        s[at + 5] = route.columns.low;
        s[at + 7] = route.columns.high;
      } else return this.#kill(s, at);
    }
  }
  #kill(s: Int32Array, at: number) {
    s.fill(0, at, at + STRIDE);
    s[at] = DEAD;
  }

  /** The references of a formula on arrival. The array is reused by the next call. */
  slots(own: SheetRoute | undefined, id: number): Int32Array {
    const slots = this.#formulas.slots(id);
    if (slots.length > this.#room.length) this.#room = new Int32Array(slots.length * 2);
    const room = this.#room.subarray(0, slots.length);
    room.set(slots);
    for (let at = 0; at < slots.length; at += STRIDE) this.#move(own, room, at);
    return room;
  }

  /**
   * Whether `there` is what `here` becomes by itself when rows, columns and sheets move. A range whose
   * ends were moved may have been adjusted in two ways, depending on the program: both are accepted,
   * unless only the usual one will do.
   */
  explains(own: SheetRoute | undefined, here: number, there: number, strictly = false): boolean {
    const f = this.#formulas;
    if (f.template(here) !== f.template(there)) return false;
    const target = f.slots(there), moved = this.slots(own, here);
    const one = new Int32Array(STRIDE);
    for (let at = 0; at < target.length; at += STRIDE) {
      if (this.#equal(moved, at, target, at)) continue;
      if (strictly) return false;
      if (target[at] !== AREA && target[at] !== ROWS && target[at] !== COLUMNS) return false;
      one.set(f.slots(here).subarray(at, at + STRIDE));
      this.#move(own, one, 0, true);
      if (!this.#equal(one, 0, target, at)) return false;
    }
    return true;
  }
  #equal(x: Int32Array, i: number, y: Int32Array, j: number): boolean {
    if (x[i] !== y[j]) return false;
    if (x[i] === DEAD) return true;
    for (let k = 1; k < STRIDE; k++) {
      if (x[i + k] === y[j + k]) continue;
      const { words } = this.#formulas;
      if ((k !== 2 && k !== 3) || words[x[i + k]].toLowerCase() !== words[y[j + k]].toLowerCase()) return false;
    }
    return true;
  }
  /** Whether two formulas, carried by this transport and by another one, arrive the same. */
  meets(own: SheetRoute | undefined, id: number, other: Transport, otherOwn: SheetRoute | undefined, otherId: number): boolean {
    const f = this.#formulas;
    if (f.template(id) !== f.template(otherId)) return false;
    const x = this.slots(own, id), y = other.slots(otherOwn, otherId);
    for (let at = 0; at < x.length; at += STRIDE) if (!this.#equal(x, at, y, at)) return false;
    return true;
  }

  /** Text of a formula on arrival. What is not a reference keeps its spaces and its spelling. */
  text(own: SheetRoute | undefined, id: number): string {
    return writeSlots(this.#formulas, id, this.slots(own, id));
  }
}

/** Writes a formula with other references in place of its own. */
export function writeSlots(formulas: Formulas, id: number, slots: Int32Array): string {
  const text = formulas.texts[id];
  const before = formulas.slots(id);
  const isSame = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (slots[k] !== before[k]) return false;
    return true;
  };
  if (isSame(0, slots.length)) return text;
  let out = "", from = 0;
  lex(text).references.forEach((r, n) => {
    const at = n * STRIDE;
    if (isSame(at, at + STRIDE)) return;
    out += text.slice(from, r.from) + writeSlot(formulas, slots, at, text.slice(r.from, r.body), before);
    from = r.to;
  });
  return out + text.slice(from);
}
function writeSlot({ words }: Formulas, s: Int32Array, at: number, prefix: string, before: Int32Array): string {
  if (s[at] === DEAD) return "#REF!";
  if (s[at] === TABLE) return words[s[at + 2]] + words[s[at + 3]];
  if (s[at + 2] !== before[at + 2] || (s[at] !== NAMED && s[at + 3] !== before[at + 3])) {
    const first = words[s[at + 2]], last = s[at] !== NAMED && s[at + 3] ? words[s[at + 3]] : undefined;
    prefix = last === undefined ? `${quoteSheet(first)}!` : quoteSheet(first) === first && quoteSheet(last) === last ? `${first}:${last}!` : `'${`${first}:${last}`.replaceAll("'", "''")}'!`;
  }
  if (s[at] === NAMED) return prefix + words[s[at + 3]];
  return prefix + writeReference(s[at], s[at + 1], s[at + 4], s[at + 5], s[at + 6], s[at + 7]);
}

/** Follows renamed columns inside the brackets of a structured reference. */
function renameColumns(spec: string, columns: Map<string, string>): string {
  if (!columns.size) return spec;
  return spec.replace(/\[((?:[^[\]'#@]|'.)+)\]/g, (whole, name: string) => {
    const renamed = columns.get(name.replace(/'(.)/g, "$1").toLowerCase());
    return renamed === undefined ? whole : `[${renamed.replace(/[[\]#'@]/g, "'$&")}]`;
  });
}

/**
 * When both sides stretched the same range of the same formula, each over the rows it added, the
 * answer is the range that covers both. Returns the merged references, or undefined if the formulas
 * differ in any other way. All three lists are in the coordinates of the result.
 */
export function stretchTogether(base: Int32Array, a: Int32Array, b: Int32Array): Int32Array | undefined {
  if (base.length !== a.length || a.length !== b.length) return undefined;
  const out = a.slice();
  let stretched = false;
  for (let at = 0; at < a.length; at += STRIDE) {
    let same = true;
    for (let k = 0; k < STRIDE; k++) if (a[at + k] !== b[at + k]) same = false;
    if (same) continue;
    for (const s of [a, b]) {
      if (s[at] !== AREA && s[at] !== ROWS && s[at] !== COLUMNS) return undefined;
      for (let k = 0; k < 4; k++) if (s[at + k] !== base[at + k]) return undefined;
      if (s[at + 4] > base[at + 4] || s[at + 5] > base[at + 5] || s[at + 6] < base[at + 6] || s[at + 7] < base[at + 7]) return undefined;
    }
    for (const k of [4, 5]) out[at + k] = Math.min(a[at + k], b[at + k]);
    for (const k of [6, 7]) out[at + k] = Math.max(a[at + k], b[at + k]);
    stretched = true;
  }
  return stretched ? out : undefined;
}

