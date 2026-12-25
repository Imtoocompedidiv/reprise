/**
 * Values of the formulas of the result. A file keeps, next to each formula, its last computed value, and
 * a reader that does not calculate shows it. After a merge many are out of date.
 *
 * A value kept by A is still right when nothing the formula reads differs from what A had. The cells that
 * do differ are propagated through the formulas, once against A and once against B. What neither file
 * can answer for is computed here when every function involved is known, and otherwise left without a value:
 * the spreadsheet then computes it when the file is opened.
 */
import { AREA, CELL, COLUMNS, DEAD, type Formulas, NAMED, ROWS, STRIDE, TABLE, type Tree } from "./formula.ts";
import { type Block, CellError, compare, errors, FUNCTIONS, power, Raised, type Scalar, scalar, toBoolean, toNumber, toText, Unsupported, type Value } from "./functions.ts";
import { isBlock as isArrayKind } from "./grid.ts";
import { A, B, NOBODY, O, BY_BOTH } from "./merge.ts";
import { MAX_COLUMN, MAX_ROW, type Range } from "./refs.ts";
import type { Result, ResultFormula, ResultSheet } from "./result.ts";
import { BOOLEAN, EMPTY, ERROR, NUMBER, TEXT } from "./values.ts";

export interface NamedText {
  name: string;
  sheet: ResultSheet | undefined;
  text: string;
}
export interface TableShape {
  name: string;
  sheet: ResultSheet;
  range: Range;
  columns: string[];
  header: boolean;
  totals: boolean;
}

interface Region extends Range {
  sheet: ResultSheet;
}
/** Ranges with the same columns, in a tree over their rows. A visited range leaves the tree. */
class Stabbing {
  readonly c1: number;
  readonly c2: number;
  readonly #lists = new Map<number, [number, number, number][]>();
  constructor(c1: number, c2: number) {
    this.c1 = c1;
    this.c2 = c2;
  }
  add(r1: number, r2: number, owner: number, node = 1, low = 1, high = MAX_ROW) {
    const middle = (low + high) >> 1;
    if (r2 < middle && low < high) this.add(r1, r2, owner, node * 2, low, middle);
    else if (r1 > middle + 1 && low < high) this.add(r1, r2, owner, node * 2 + 1, middle + 1, high);
    else {
      const list = this.#lists.get(node);
      if (list) list.push([r1, r2, owner]);
      else this.#lists.set(node, [[r1, r2, owner]]);
    }
  }
  /** Takes out the owners of the ranges that contain a row. */
  hit(row: number, out: number[]) {
    for (let node = 1, low = 1, high = MAX_ROW; ; ) {
      const list = this.#lists.get(node);
      if (list?.length) {
        const rest = list.filter(([r1, r2, owner]) => {
          if (row < r1 || row > r2) return true;
          out.push(owner);
          return false;
        });
        if (rest.length !== list.length) this.#lists.set(node, rest);
      }
      if (low === high) return;
      const middle = (low + high) >> 1;
      if (row <= middle) [node, high] = [node * 2, middle];
      else [node, low] = [node * 2 + 1, middle + 1];
    }
  }
}

const VOLATILE = new Set(["INDIRECT", "OFFSET", "CELL", "INFO"]);
/** Cells read before the calculation gives up on the formulas that are left. */
const PATIENCE = 40_000_000;
const DEPTH = 150;

class Postponed extends Error {
  readonly formula: ResultFormula;
  constructor(formula: ResultFormula) {
    super();
    this.formula = formula;
  }
}

export class Calculation {
  readonly #result: Result;
  readonly #formulas: Formulas;
  readonly #names: NamedText[];
  readonly #tables: TableShape[];
  /** Value of each formula, a number of Values. -1 when unknown, -2 when not computed yet. */
  readonly #values = new Map<ResultFormula, number>();
  /** Formulas whose value was not in any of the files. */
  computed = 0;
  /** Formulas left without a value. */
  unknown = 0;
  #read = 0;
  #depth = 0;

  constructor(result: Result, names: NamedText[], tables: TableShape[]) {
    this.#result = result;
    this.#formulas = result.merge.context.formulas;
    this.#names = names;
    this.#tables = tables;
    const all = result.sheets.flatMap((s) => s.formulas);
    const inA = this.#trusted(all, A), inB = this.#trusted(all, B);
    const pending: ResultFormula[] = [];
    all.forEach((f, i) => {
      const kept = (inA && inA[i]) || (inB && inB[i]) || 0;
      if (kept) this.#values.set(f, kept);
      else pending.push(f);
    });
    for (const f of pending) this.#settle(f);
    for (const f of pending) {
      if (this.#values.get(f) === -1) this.unknown++;
      else this.computed++;
    }
  }
  /** Value of a formula, as a number of Values, or undefined when it is for the spreadsheet to say. */
  value(f: ResultFormula): number | undefined {
    const v = this.#values.get(f);
    return v === undefined || v < 0 ? undefined : v;
  }

  // Which values are still right ---------------------------------------------------------------------

  /** For each formula, the value that a version kept, or 0 when it is not to be trusted. */
  #trusted(all: ResultFormula[], v: 1 | 2): Int32Array {
    const kept = new Int32Array(all.length);
    const { merge } = this.#result, { values } = merge.context;
    const single = new Map<number, number[]>(), groups = new Map<number, Stabbing[]>();
    const always: number[] = [];
    const key = (sheet: number, row: number, column: number) => (sheet * MAX_ROW + row) * MAX_COLUMN + column;
    const doubtful = new Uint8Array(all.length);
    const queue: [number, number, number][] = [];
    const doubt = (i: number) => {
      if (doubtful[i]) return;
      doubtful[i] = 1;
      queue.push([all[i].sheet.index, all[i].row, all[i].column]);
    };
    const suspects: number[] = [];
    all.forEach((f, i) => {
      const regions = this.#reads(f);
      if (!regions) always.push(i);
      for (const r of regions ?? []) {
        if (r.r1 === r.r2 && r.c1 === r.c2) {
          const at = key(r.sheet.index, r.r1, r.c1), list = single.get(at);
          if (list) list.push(i);
          else single.set(at, [i]);
        } else {
          let list = groups.get(r.sheet.index);
          if (!list) groups.set(r.sheet.index, (list = []));
          let group = list.find((g) => g.c1 === r.c1 && g.c2 === r.c2);
          if (!group) list.push((group = new Stabbing(r.c1, r.c2)));
          group.add(r.r1, r.r2, i);
        }
      }
      const s = f.sheet.merge, own = s.sheets[v], k = f.at[v];
      const theirs = own && k >= 0 && merge.homeOf(s, v) === v ? own.grid.content[k] : 0;
      const who = f.sheet.who[f.k];
      const same = theirs < 0 && (f.version === v || who === NOBODY || who === BY_BOTH) && !merge.choiceFor(s, s.rows.order[f.row - 1], s.columns.order[f.column - 1]);
      if (!same) return doubt(i);
      const formula = own!.grid.formulas[-theirs - 1];
      kept[i] = formula.cached;
      if (!formula.cached || !this.#arrives(formula.id, s.sheets[v]!.name, v)) suspects.push(i);
    });
    for (const i of suspects) doubt(i);
    for (const sheet of this.#result.sheets) {
      const own = sheet.merge.sheets[v], at = v === A ? sheet.inA : sheet.inB;
      const known = own && merge.homeOf(sheet.merge, v) === v ? own.grid : undefined;
      for (let row = 1; row <= sheet.rows; row++)
        for (let k = sheet.start[row]; k < sheet.start[row + 1]; k++) {
          const c = sheet.content[k];
          if (c < 0) continue;
          const theirs = known && at[k] >= 0 ? known.content[at[k]] : 0;
          if (theirs !== c && !(theirs > 0 && c > 0 && values.data[theirs] === values.data[c] && values.kinds[theirs] === values.kinds[c])) queue.push([sheet.index, row, sheet.column[k]]);
        }
    }
    if (queue.length) always.forEach(doubt);
    const out: number[] = [];
    while (queue.length) {
      const [sheet, row, column] = queue.pop()!;
      const at = key(sheet, row, column), direct = single.get(at);
      if (direct) {
        single.delete(at);
        direct.forEach(doubt);
      }
      out.length = 0;
      for (const g of groups.get(sheet) ?? []) if (column >= g.c1 && column <= g.c2) g.hit(row, out);
      out.forEach(doubt);
    }
    for (let i = 0; i < all.length; i++) if (doubtful[i]) kept[i] = 0;
    return kept;
  }
  /** Whether the ranges that a formula of a version reads arrive whole in the result. */
  #arrives(id: number, sheet: string, v: 1 | 2): boolean {
    const { merge } = this.#result, transport = merge.transports[v], slots = this.#formulas.slots(id);
    for (let at = 0; at < slots.length; at += STRIDE) {
      const kind = slots[at];
      if (kind === DEAD || kind === TABLE || kind === NAMED) continue;
      const route = transport.route(slots[at + 2] ? this.#formulas.words[slots[at + 2]] : sheet);
      if (!route) continue;
      if (route.to === undefined) return false;
      if (kind === CELL) {
        if (!route.rows.at(slots[at + 4]) || !route.columns.at(slots[at + 5])) return false;
      } else if (!route.rows.solid(slots[at + 4] || 1, slots[at + 6] || MAX_ROW) || !route.columns.solid(slots[at + 5] || 1, slots[at + 7] || MAX_COLUMN)) return false;
    }
    return true;
  }
  /** Every region that a formula reads, or undefined when only a calculation can tell. */
  #reads(f: ResultFormula, id = f.id, slots = f.slots, seen = 0): Region[] | undefined {
    const tree = this.#formulas.tree(id), out: Region[] = [];
    const visit = (t: Tree): boolean => {
      switch (t.is) {
        case "reference": {
          const region = this.#region(f, slots, t.slot * STRIDE);
          if (region === undefined) return false;
          if (region) out.push(region);
          return true;
        }
        case "name": {
          const name = this.#name(t.value, f.sheet);
          if (name === undefined || seen > 5) return false;
          const inner = this.#reads(f, name, this.#formulas.slots(name), seen + 1);
          if (!inner) return false;
          out.push(...inner);
          return true;
        }
        case "call": return !VOLATILE.has(t.name) && t.args.every(visit);
        // A range between two computed ends: A1:INDEX(...).
        case "binary": return t.operator !== ":" && visit(t.left) && visit(t.right);
        case "prefix": case "postfix": return t.operator !== "#" && visit(t.of);
        case "array": case "number": case "text": case "boolean": case "error": case "missing": return true;
        case "unknown": return false;
      }
    };
    return visit(tree) ? out : undefined;
  }
  /** Cells designated by a reference. null for a dead one, undefined when it is not one block. */
  #region(f: ResultFormula, slots: Int32Array, at: number): Region | null | undefined {
    const { words } = this.#formulas, kind = slots[at];
    if (kind === DEAD) return null;
    if (kind === TABLE) return this.#tableRegion(f, words[slots[at + 2]], words[slots[at + 3]]);
    if (kind === NAMED || slots[at + 3]) return undefined;
    const sheet = slots[at + 2] ? this.#result.sheet(words[slots[at + 2]]) : f.sheet;
    if (!sheet) return undefined;
    switch (kind) {
      case CELL: case AREA: {
        const [r1, c1, r2, c2] = [slots[at + 4], slots[at + 5], slots[at + 6], slots[at + 7]];
        return { sheet, r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
      }
      case COLUMNS: return { sheet, r1: 1, c1: slots[at + 5], r2: MAX_ROW, c2: slots[at + 7] };
      case ROWS: return { sheet, r1: slots[at + 4], c1: 1, r2: slots[at + 6], c2: MAX_COLUMN };
    }
    return undefined;
  }
  #name(name: string, sheet: ResultSheet): number | undefined {
    const same = this.#names.filter((n) => n.name.toLowerCase() === name.toLowerCase());
    const found = same.find((n) => n.sheet === sheet) ?? same.find((n) => !n.sheet);
    return found && this.#formulas.add(found.text);
  }
  /** Reads "[Price]", "[@Price]", "[[#This Row],[Price]]" or "[[A]:[B]]". */
  #tableRegion(f: ResultFormula, name: string, spec: string): Region | undefined {
    const table = this.#tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (!table) return undefined;
    const { range, sheet } = table;
    const parts = spec.startsWith("[[") || spec.startsWith("[@[") ? [...spec.slice(1, -1).matchAll(/\[((?:[^[\]']|'.)*)\]/g)].map((m) => m[1]) : [spec.slice(1, -1)];
    let part = spec.startsWith("[@") ? "#this row" : "#data";
    const columns: number[] = [];
    for (const text of parts) {
      if (text.startsWith("#")) part = text.toLowerCase();
      else if (text && text !== "@") {
        const wanted = text.replace(/^@/, "").replace(/'(.)/g, "$1").toLowerCase();
        const at = table.columns.findIndex((c) => c.toLowerCase() === wanted);
        if (at < 0) return undefined;
        columns.push(at);
      }
    }
    const first = range.r1 + (table.header ? 1 : 0), last = range.r2 - (table.totals ? 1 : 0);
    const rows = { "#data": [first, last], "#all": [range.r1, range.r2], "#headers": [range.r1, range.r1], "#totals": [range.r2, range.r2], "#this row": [f.row, f.row] }[part];
    if (!rows || (part === "#this row" && (f.sheet !== sheet || f.row < first || f.row > last))) return undefined;
    return { sheet, r1: rows[0], r2: rows[1], c1: range.c1 + (columns[0] ?? 0), c2: columns.length ? range.c1 + columns[columns.length - 1] : range.c2 };
  }

  // Calculation --------------------------------------------------------------------------------------

  /** Computes a formula and those it needs. Long chains are unrolled, so that they do not fill the stack. */
  #settle(f: ResultFormula) {
    const stack = [f], waiting = new Set<ResultFormula>([f]);
    while (stack.length) {
      const top = stack[stack.length - 1];
      try {
        this.#depth = 0;
        this.#compute(top);
      } catch (problem) {
        if (!(problem instanceof Postponed)) throw problem;
        if (!waiting.has(problem.formula)) {
          waiting.add(problem.formula);
          stack.push(problem.formula);
          continue;
        }
        // The formula needs itself.
        this.#values.set(top, -1);
      }
      stack.pop();
    }
  }
  #compute(f: ResultFormula): number {
    const known = this.#values.get(f);
    if (known !== undefined) {
      if (known === -2) throw new Unsupported();
      return known;
    }
    if (this.#depth >= DEPTH) throw new Postponed(f);
    this.#values.set(f, -2);
    this.#depth++;
    let value = -1;
    try {
      if (isArrayKind(f.kind) || this.#read > PATIENCE) throw new Unsupported();
      const x = scalar(this.#evaluate(f, this.#formulas.tree(f.id), f.slots, 0));
      const { values } = this.#result.merge.context;
      if (typeof x === "number" && !Number.isFinite(x)) value = values.error("#NUM!");
      else value = typeof x === "number" ? values.number(x || 0) : typeof x === "string" ? values.text(x) : typeof x === "boolean" ? values.boolean(x) : x === undefined ? values.number(0) : values.error(x.code);
    } catch (problem) {
      if (problem instanceof Raised) value = this.#result.merge.context.values.error(problem.error.code);
      else if (!(problem instanceof Unsupported)) {
        this.#values.delete(f);
        throw problem;
      }
    } finally {
      this.#depth--;
    }
    this.#values.set(f, value);
    return value;
  }
  #cell(sheet: ResultSheet, row: number, column: number): Scalar {
    if (++this.#read > PATIENCE) throw new Unsupported();
    const k = this.#result.find(sheet, row, column);
    if (k < 0) return undefined;
    let id = sheet.content[k];
    if (id < 0) {
      id = this.#compute(sheet.formulas[-id - 1]);
      if (id < 0) throw new Unsupported();
    }
    return this.#scalar(id);
  }
  #scalar(id: number): Scalar {
    const { values } = this.#result.merge.context;
    switch (values.kinds[id]) {
      case EMPTY: return undefined;
      case ERROR: return new CellError(values.data[id] as string);
      case NUMBER: case TEXT: case BOOLEAN: return values.data[id] as Scalar;
    }
    throw new Unsupported();
  }
  #block(region: Region): Block {
    const { sheet, r1, c1 } = region;
    // Whole columns stop where the sheet does.
    const r2 = region.r2 === MAX_ROW ? Math.max(r1, sheet.rows) : region.r2, c2 = region.c2 === MAX_COLUMN ? Math.max(c1, sheet.width) : region.c2;
    return { rows: r2 - r1 + 1, columns: c2 - c1 + 1, row: r1, column: c1, at: (r, c) => this.#cell(sheet, r1 + r, c1 + c) };
  }

  #evaluate(f: ResultFormula, t: Tree, slots: Int32Array, seen: number): Value {
    const go = (x: Tree) => this.#evaluate(f, x, slots, seen);
    switch (t.is) {
      case "number": case "text": case "boolean": return t.value;
      case "error": throw new Raised(new CellError(t.value));
      case "missing": return undefined;
      case "reference": {
        const region = this.#region(f, slots, t.slot * STRIDE);
        if (region === null) throw new Raised(errors.REF);
        if (!region) throw new Unsupported();
        return this.#block(region);
      }
      case "name": {
        const name = this.#name(t.value, f.sheet);
        if (name === undefined || seen > 5) throw new Unsupported();
        return this.#evaluate(f, this.#formulas.tree(name), this.#formulas.slots(name), seen + 1);
      }
      case "prefix": {
        if (t.operator === "+") return go(t.of);
        if (t.operator === "-") return -toNumber(go(t.of));
        throw new Unsupported();
      }
      case "postfix":
        if (t.operator === "%") return toNumber(go(t.of)) / 100;
        throw new Unsupported();
      case "binary": {
        const x = go(t.left), y = go(t.right);
        switch (t.operator) {
          case "+": return near(toNumber(x), toNumber(y));
          case "-": return near(toNumber(x), -toNumber(y));
          case "*": return toNumber(x) * toNumber(y);
          case "/": {
            const [n, d] = [toNumber(x), toNumber(y)];
            if (d === 0) throw new Raised(errors.DIV0);
            return n / d;
          }
          case "^": return power(toNumber(x), toNumber(y));
          case "&": return toText(x) + toText(y);
          case "=": return compare(scalar(x), scalar(y)) === 0;
          case "<>": return compare(scalar(x), scalar(y)) !== 0;
          case "<": return compare(scalar(x), scalar(y)) < 0;
          case ">": return compare(scalar(x), scalar(y)) > 0;
          case "<=": return compare(scalar(x), scalar(y)) <= 0;
          case ">=": return compare(scalar(x), scalar(y)) >= 0;
        }
        throw new Unsupported();
      }
      case "call": return this.#call(f, t, go);
      default: throw new Unsupported();
    }
  }
  #call(f: ResultFormula, t: Tree & { is: "call" }, go: (t: Tree) => Value): Value {
    const { name, args } = t;
    const attempt = (x: Tree): Scalar => {
      try {
        return scalar(go(x));
      } catch (problem) {
        if (problem instanceof Raised) return problem.error;
        throw problem;
      }
    };
    switch (name) {
      case "IF": {
        const branch = toBoolean(go(args[0])) ? args[1] : args[2];
        return branch === undefined ? false : branch.is === "missing" ? 0 : go(branch);
      }
      case "IFERROR": case "IFNA": {
        const x = attempt(args[0]);
        return x instanceof CellError && (name === "IFERROR" || x.code === "#N/A") ? go(args[1]) : x instanceof CellError ? x : (x ?? 0);
      }
      case "ISERROR": return attempt(args[0]) instanceof CellError;
      case "ISNA": {
        const x = attempt(args[0]);
        return x instanceof CellError && x.code === "#N/A";
      }
      case "CHOOSE": {
        const chosen = args[Math.trunc(toNumber(go(args[0])))];
        if (!chosen || chosen === args[0]) throw new Raised(errors.VALUE);
        return go(chosen);
      }
      case "ROW": if (!args.length) return f.row; break;
      case "COLUMN": if (!args.length) return f.column; break;
      case "SUBTOTAL": this.#plainRows(f, args); break;
    }
    const compute = FUNCTIONS[name];
    if (!compute) throw new Unsupported();
    return compute(args.map((x) => (x.is === "missing" ? 0 : go(x))));
  }
  /** SUBTOTAL skips other subtotals and the rows that a filter hides. Without either it is a plain total. */
  #plainRows(f: ResultFormula, args: Tree[]) {
    for (const x of args.slice(1)) {
      const region = x.is === "reference" ? this.#region(f, f.slots, x.slot * STRIDE) : undefined;
      if (!region) throw new Unsupported();
      const { sheet } = region;
      for (let row = region.r1; row <= Math.min(region.r2, sheet.rows); row++) {
        const s = sheet.merge, item = s.rows.order[row - 1], { o, a, b } = s.rows.items;
        for (const v of [O, A, B]) {
          const element = s.sheets[v]?.grid.rowElements.get([o, a, b][v][item]);
          if (element?.attributes.some((x) => x.name === "hidden" && x.value !== "0" && x.value !== "false")) throw new Unsupported();
        }
        for (let k = sheet.start[row]; k < sheet.start[row + 1]; k++) {
          const inner = this.#result.formulaAt(sheet, k);
          if (inner && sheet.column[k] >= region.c1 && sheet.column[k] <= region.c2 && /\bSUBTOTAL\(/i.test(this.#formulas.texts[inner.id])) throw new Unsupported();
        }
      }
    }
  }
}
/** A sum that should be zero and misses it by the last bits is zero, as in every spreadsheet. */
function near(x: number, y: number): number {
  const z = x + y;
  return z !== 0 && Math.abs(z) < Math.abs(x) * 1e-15 ? 0 : z;
}
