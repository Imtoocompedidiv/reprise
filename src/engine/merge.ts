/**
 * The merge itself. Three versions of a workbook go in: the base (O) and the two that diverged from it
 * (A and B). A cell of the result belongs to a row and to a column that have an identity across the
 * versions, so the question asked of each cell is the one git asks of a line: who changed it?
 *
 * Nothing is written here. The result is a description that the page displays, that `write.ts` turns
 * into a file, and that choices refine: only the layout is computed again after a choice.
 */
import { type Alignment, alignGrids } from "./align.ts";
import { AxisMap } from "./axis.ts";
import { WorkbookError } from "./errors.ts";
import { DEAD, STRIDE } from "./formula.ts";
import { findCell, type Grid, isBlock } from "./grid.ts";
import { type Items, listItems, placeItems, type Side } from "./order.ts";
import { makePlan, type Plan } from "./plan.ts";
import { MAX_COLUMN, MAX_ROW, readRange, writeRange } from "./refs.ts";
import { moveRange } from "./rewrite.ts";
import { longestIncreasing } from "./sequence.ts";
import { FACETS } from "./styles.ts";
import { type SheetRoute, stretchTogether, type TableRoute, Transport, writeSlots } from "./transport.ts";
import { Context, type Sheet, type Workbook } from "./workbook.ts";
import { TEXT } from "./values.ts";
import { attribute, type Element, flag } from "./xml.ts";

export const O = 0, A = 1, B = 2;
/** Who decided of something in the result. */
export const NOBODY = 0, BY_A = 1, BY_B = 2, BY_BOTH = 3, CONFLICT = 4, STRETCHED = 5;

/** A choice made by a person: a side, the base, or a value typed in. */
export type Choice = Side | "o" | { text: string };

export type ConflictKind = "cell" | "format" | "rows" | "columns" | "order-rows" | "order-columns" | "sheet" | "name" | "feature";
export interface Conflict {
  id: string;
  kind: ConflictKind;
  /** Number of the sheet in `sheets`, from 0. */
  sheet: number;
  /** Items concerned: one row and one column for a cell, all the rows of a deleted block... */
  rows: number[];
  columns: number[];
  /** Side that removed the rows, columns or sheet that the other one edited. */
  removedBy?: Side;
  /** For a feature: what it is, and how each version words it. */
  label?: string;
  texts?: [string, string, string];
}

export interface Axis {
  items: Items;
  /** Item of each place of each version, including the blank ones after everything that holds something. */
  of: [Int32Array, Int32Array, Int32Array];
  /** Those blank items, which only have formats, with the place they have in the base or would have had. */
  tail: [item: number, place: number][];
  /** Items in the order of the result, and place of each item, from 1. 0 when it is not there. */
  order: Int32Array;
  place: Int32Array;
  /** From each version to the result. */
  maps: [AxisMap, AxisMap, AxisMap];
  /** From the base to A and to B. */
  toA: AxisMap;
  toB: AxisMap;
  /** Items removed by one side that the other side needs, with the id of their conflict. */
  contested: Map<number, string>;
}

/** What each side did to the cells of one sheet, before anything is decided. */
interface Changes {
  /** For each cell of A and of B: 1 if the content is not the one of the base. */
  cells: [Uint8Array, Uint8Array];
  /** For each cell of the base: 1 if A emptied it, 2 if B did. */
  emptied: Uint8Array;
}

export interface SheetMerge {
  number: number;
  /** The sheet in each version. A side that removed a sheet is given the one of the base. */
  sheets: [Sheet | undefined, Sheet | undefined, Sheet | undefined];
  removedBy: Side | undefined;
  present: boolean;
  /** Place among the sheets of the result, from 0. */
  place: number;
  name: string;
  rows: Axis;
  columns: Axis;
  changes: Changes;
  cellConflicts: Map<number, Conflict>;
  formatConflicts: Map<number, Conflict>;
  /** Merged references of the formulas that both sides stretched. */
  stretched: Set<number>;
  /** One mark per row item: see ROW_* below. */
  marks: Uint8Array;
}
export const ROW_A = 1, ROW_B = 2, ROW_CONFLICT = 4, ROW_CROSSED = 8, ROW_GAP = 16, ROW_FORMAT = 32;

/** One cell of the result, with its place in each version and who decided of it. */
export interface MergedCell {
  row: number;
  column: number;
  /** Index of the cell in the grid of each version, -1 when it has none there. */
  at: [number, number, number];
  content: number;
  format: number;
}

export interface Counts {
  cells: number;
  rowsAdded: number;
  rowsRemoved: number;
  rowsMoved: number;
  columnsAdded: number;
  columnsRemoved: number;
  columnsMoved: number;
  formats: number;
}

const COLUMNS_PER_KEY = MAX_COLUMN * 8;
export const cellKey = (row: number, column: number) => row * COLUMNS_PER_KEY + column;
export const keyRow = (key: number) => Math.floor(key / COLUMNS_PER_KEY);
export const keyColumn = (key: number) => key % COLUMNS_PER_KEY;

const identity = (n: number) => Int32Array.from({ length: n + 1 }, (_, i) => i);
/** Shift of what lies beyond the last item that kept its place. */
function shiftOf(to: Int32Array): number {
  const still = longestIncreasing(to);
  for (let i = to.length - 1; i > 0; i--) if (still[i]) return to[i] - i;
  return 0;
}

export class Merge {
  readonly context: Context;
  readonly books: [Workbook, Workbook, Workbook];
  readonly sheets: SheetMerge[] = [];
  readonly conflicts: Conflict[] = [];
  readonly counts: [Counts, Counts];
  readonly choices = new Map<string, Choice>();
  /** Names of the columns of each table, by number of the column. The key is the sheet and the name in lower case. */
  readonly columnNames = new Map<string, Map<number, string>>();
  /** What the columns that go by another name in the result are called there, for the tables of each version. */
  readonly #tables: [TableRoute[], TableRoute[], TableRoute[]];
  /** Titles that the result writes in another way than the cell says, by identifier of the cell. */
  #titles = new Map<string, number>();
  #renamed = "";
  /** Cells that name the columns of a table. */
  readonly #headers = new Set<string>();
  #sheetItems!: Items;
  /** From each version to the result. Rebuilt with the layout. */
  transports!: [Transport, Transport, Transport];
  /** From the base to A and to B. */
  across!: [Transport, Transport];

  constructor(context: Context, base: Workbook, a: Workbook, b: Workbook) {
    if (a.date1904 !== base.date1904 || b.date1904 !== base.date1904) throw new WorkbookError("dates");
    this.context = context;
    this.books = [base, a, b];
    const none = (): Counts => ({ cells: 0, rowsAdded: 0, rowsRemoved: 0, rowsMoved: 0, columnsAdded: 0, columnsRemoved: 0, columnsMoved: 0, formats: 0 });
    this.counts = [none(), none()];
    this.#tables = this.books.map((w) => w.sheets.flatMap((s) => s.tables.map((t): TableRoute => ({ name: t.name, columns: new Map() })))) as [TableRoute[], TableRoute[], TableRoute[]];
    this.#pairSheets();
    this.across = [this.#transport(A), this.#transport(B)];
    for (const s of this.sheets) this.#compare(s);
    this.#contest();
    this.#layout();
    for (const s of this.sheets) this.#confront(s);
    this.#nameColumns();
    // The plan adds its own conflicts to the list.
    void this.plan;
  }

  // Sheets, rows and columns -------------------------------------------------------------------------

  #pairSheets() {
    const [base, a, b] = this.books;
    const { values, formulas } = this.context;
    const pair = (other: Workbook): { to: Int32Array; found: Map<number, Alignment> } => {
      const to = new Int32Array(base.sheets.length + 1), taken = new Set<number>(), found = new Map<number, Alignment>();
      const align = (i: number, j: number) => alignGrids(base.sheets[i].grid, other.sheets[j].grid, values, formulas);
      const match = (i: number, j: number, alignment: Alignment) => {
        to[i + 1] = j + 1;
        taken.add(j);
        found.set(i, alignment);
      };
      base.sheets.forEach((s, i) => {
        const j = other.sheets.findIndex((t, k) => !taken.has(k) && t.name.toLowerCase() === s.name.toLowerCase() && t.hasCells === s.hasCells);
        if (j >= 0) match(i, j, align(i, j));
      });
      // A sheet that lost its name is recognised by its contents, more easily when its identifier agrees.
      const renamed: [number, number, number, Alignment][] = [];
      base.sheets.forEach((s, i) => {
        if (to[i + 1]) return;
        other.sheets.forEach((t, j) => {
          if (taken.has(j) || t.hasCells !== s.hasCells) return;
          const alignment = align(i, j);
          const kept = alignment.rows.reduce((n, r) => n + (r ? 1 : 0), 0) / Math.max(1, s.grid.used, t.grid.used);
          const score = (s.grid.used + t.grid.used === 0 ? 0.5 : kept) + (s.id === t.id ? 0.3 : 0);
          if (score >= 0.6) renamed.push([score, i, j, alignment]);
        });
      });
      renamed.sort((p, q) => q[0] - p[0]);
      for (const [, i, j, alignment] of renamed) if (!to[i + 1] && !taken.has(j)) match(i, j, alignment);
      return { to, found };
    };
    const toA = pair(a), toB = pair(b);
    const nameKey = (sheet: Sheet) => values.text(`sheet ${sheet.name.toLowerCase()}`);
    this.#sheetItems = listItems({
      toA: toA.to, toB: toB.to, sizeA: a.sheets.length, sizeB: b.sheets.length, keep: () => true,
      keyA: (p) => nameKey(a.sheets[p - 1]), keyB: (p) => nameKey(b.sheets[p - 1]),
    });
    // Two new sheets of the same name are one sheet, wherever each side put it.
    const items = this.#sheetItems;
    const twin = new Map<string, number>();
    for (let i = base.sheets.length + 1; i <= items.count; i++) if (items.a[i] && !items.b[i]) twin.set(a.sheets[items.a[i] - 1].name.toLowerCase(), i);
    const merged = new Set<number>();
    for (let i = 1; i <= items.count; i++) {
      if (items.o[i] || items.a[i] || !items.b[i]) continue;
      const other = twin.get(b.sheets[items.b[i] - 1].name.toLowerCase());
      if (other === undefined) continue;
      items.b[other] = items.b[i];
      items.ofB[items.b[i]] = other;
      items.b[i] = 0;
      merged.add(i);
    }

    for (let i = 1; i <= items.count; i++) {
      const o = items.o[i] ? base.sheets[items.o[i] - 1] : undefined;
      let sa = items.a[i] ? a.sheets[items.a[i] - 1] : undefined, sb = items.b[i] ? b.sheets[items.b[i] - 1] : undefined;
      const removedBy = o && !sa && !sb ? undefined : o && !sa ? "a" : o && !sb ? "b" : undefined;
      let rows: [Int32Array, Int32Array], columns: [Int32Array, Int32Array];
      if (o) {
        const same: Alignment = { rows: identity(o.grid.used), columns: identity(o.grid.width) };
        const x = toA.found.get(o.index) ?? same, y = toB.found.get(o.index) ?? same;
        rows = [x.rows, y.rows];
        columns = [x.columns, y.columns];
        if (sb) sa ??= o;
        if (sa) sb ??= o;
        // An empty sheet has its columns already, which two people fill, and no rows yet.
        if (!o.grid.used && sa && sb) columns = [identity(Math.max(sa.grid.width, sb.grid.width)), identity(Math.max(sa.grid.width, sb.grid.width))];
      } else if (sa && sb) {
        // The base is an empty sheet that has the rows the two sides share.
        const direct = alignGrids(sa.grid, sb.grid, values, formulas);
        const shared = (to: Int32Array): [Int32Array, Int32Array] => {
          const list = [...to.keys()].filter((k) => to[k]);
          return [Int32Array.from([0, ...list]), Int32Array.from([0, ...list.map((k) => to[k])])];
        };
        rows = shared(direct.rows);
        columns = shared(direct.columns);
      } else rows = columns = [new Int32Array(1), new Int32Array(1)];
      const s: SheetMerge = {
        number: i - 1, sheets: [o, sa, sb], removedBy, present: !merged.has(i) && !!(sa || sb), place: 0, name: (sa ?? sb ?? o)!.name,
        rows: undefined!, columns: undefined!, changes: undefined!, cellConflicts: new Map(), formatConflicts: new Map(), stretched: new Set(), marks: undefined!,
      };
      s.columns = this.#axis(s, columns, "columns", sa && sb && this.#sharedColumns(sa.grid, sb.grid, rows, columns));
      s.rows = this.#axis(s, rows, "rows");
      this.sheets.push(s);
    }
  }

  /**
   * Columns that both sides began to fill after the last one of the base, at the same distance from it.
   * They are one column, unless a row holds two different things: two people then added a column each.
   */
  #sharedColumns(a: Grid, b: Grid, rows: [Int32Array, Int32Array], [toA, toB]: [Int32Array, Int32Array]): Map<number, number> {
    const ends = [toA, toB].map((to) => to.reduce((n, p) => Math.max(n, p), 0)), shared = new Map<number, number>();
    const held = (grid: Grid, r: number, c: number) => {
      const k = r ? findCell(grid, r, c) : -1;
      return k < 0 ? 0 : grid.content[k];
    };
    // Formulas are numbered in their own sheet, and cannot be compared so simply.
    const differ = (p: number, q: number) => !!p && !!q && (p !== q || p < 0);
    for (let k = 1; ends[0] + k <= a.width && ends[1] + k <= b.width; k++) {
      const [x, y] = [ends[0] + k, ends[1] + k];
      if (!rows[0].some((r, i) => differ(held(a, r, x), held(b, rows[1][i], y)))) shared.set(x, y);
    }
    return shared;
  }

  #axis(s: SheetMerge, to: [Int32Array, Int32Array], kind: "rows" | "columns", shared = new Map<number, number>()): Axis {
    const limit = kind === "rows" ? MAX_ROW : MAX_COLUMN;
    const size = (sheet: Sheet | undefined, map: Int32Array) => map.reduce((n, p) => Math.max(n, p), !sheet ? 0 : kind === "rows" ? sheet.grid.used : sheet.grid.width);
    const [, a, b] = s.sheets;
    const key = (v: number) => (place: number) => (kind === "rows" ? this.#rowKey(s, v, place) : this.#columnKey(s, v, place));
    const known = new Map([...shared].map(([x, y]) => [y, x]));
    const base = s.sheets[O]?.grid;
    const items = listItems({
      toA: to[0], toB: to[1], sizeA: size(a, to[0]), sizeB: size(b, to[1]), keep: () => true,
      keyA: (p) => (shared.has(p) ? -p : key(A)(p)), keyB: (p) => (known.has(p) ? -known.get(p)! : key(B)(p)),
      weight: kind === "rows" && base ? (r) => (this.#isBlankRow(base, r) ? 0.001 : 1) : undefined,
    });
    const none = AxisMap.same(limit);
    const toA = new AxisMap(to[0], shiftOf(to[0]), limit), toB = new AxisMap(to[1], shiftOf(to[1]), limit);
    const { of, tail } = this.#addTail(s, items, [0, toA.shift, toB.shift], kind);
    return { items, of, tail, order: new Int32Array(0), place: new Int32Array(0), maps: [none, none, none], toA, toB, contested: new Map() };
  }
  /**
   * After the last row that holds something may come rows that only have a format. Nothing tells them
   * apart, so they are paired by their distance to what precedes them.
   */
  #addTail(s: SheetMerge, items: Items, shifts: number[], kind: "rows" | "columns") {
    const used = [items.ofO, items.ofA, items.ofB].map((of) => of.length - 1);
    const ends = s.sheets.map((sheet, v) => Math.max(used[v], !sheet ? 0 : kind === "rows" ? sheet.grid.rows : sheet.grid.extent));
    const of = [items.ofO, items.ofA, items.ofB].map((list, v) => {
      const all = new Int32Array(ends[v] + 1);
      all.set(list);
      return all;
    }) as Axis["of"];
    const tail: Axis["tail"] = [], places: number[][] = [];
    const first = Math.min(...used.map((n, v) => (ends[v] > n ? n + 1 - shifts[v] : Infinity))), last = Math.max(...ends.map((n, v) => n - shifts[v]));
    for (let r = first; r <= last; r++) {
      const own = used.map((n, v) => (r + shifts[v] > n && r + shifts[v] <= ends[v] ? r + shifts[v] : 0));
      if (!own.some(Boolean)) continue;
      const item = items.count + places.push(own);
      own.forEach((p, v) => p && (of[v][p] = item));
      tail.push([item, r]);
    }
    if (places.length)
      for (const [v, name] of (["o", "a", "b"] as const).entries()) {
        const all = new Int32Array(items.count + 1 + places.length);
        all.set(items[name]);
        places.forEach((own, i) => (all[items.count + 1 + i] = own[v]));
        items[name] = all;
      }
    return { of, tail };
  }
  #isBlankRow(grid: Grid, r: number) {
    for (let k = grid.start[r]; k < grid.start[r + 1]; k++) if (grid.content[k]) return false;
    return true;
  }
  /** What a cell says when position does not matter. */
  #token(grid: Grid, k: number) {
    const c = grid.content[k];
    return c >= 0 ? c : -this.context.formulas.template(grid.formulas[-c - 1].id) - 1;
  }
  #rowKey(s: SheetMerge, v: number, place: number): number {
    const grid = s.sheets[v]!.grid, { items } = s.columns, of = v === A ? items.ofA : items.ofB;
    if (place > grid.rows) return 0;
    let key = 0;
    for (let k = grid.start[place]; k < grid.start[place + 1]; k++) {
      const token = this.#token(grid, k);
      // A sum, because the two sides may have the columns in another order.
      if (token) key = (key + (of[grid.column[k]] ?? 0) * 7919 * (token + 1e6) + token * token) % 9007199254740881;
    }
    return key;
  }
  #columnKey(s: SheetMerge, v: number, place: number): number {
    const { grid } = s.sheets[v]!;
    let key = 0;
    for (let r = 1; r <= grid.used; r++) {
      const k = findCell(grid, r, place);
      if (k >= 0) key = (key + this.#token(grid, k) * 1000003) % 9007199254740881;
    }
    return key;
  }

  /** The way from the base to A or B. */
  #transport(v: 1 | 2): Transport {
    const routes = this.sheets.filter((s) => s.sheets[O]).map((s): SheetRoute => ({
      from: s.sheets[O]!.name, to: s.removedBy === (v === A ? "a" : "b") || !s.sheets[v] ? undefined : s.sheets[v]!.name,
      rows: v === A ? s.rows.toA : s.rows.toB, columns: v === A ? s.columns.toA : s.columns.toB,
    }));
    const tables = this.books[O].sheets.flatMap((sheet) => sheet.tables).flatMap((table): TableRoute[] => {
      const there = this.books[v].sheets.flatMap((sheet) => sheet.tables).find((t) => t.name.toLowerCase() === table.name.toLowerCase());
      if (!there) return [];
      const columns = new Map<string, string>();
      for (const column of table.columns) {
        const now = there.columns.find((c) => c.id === column.id);
        // Identifiers survive a renaming, unless another column took the old name.
        if (now && now.name !== column.name && !there.columns.some((c) => c.name === column.name)) columns.set(column.name.toLowerCase(), now.name);
      }
      return [{ name: table.name, columns }];
    });
    return new Transport(this.context.formulas, routes, tables);
  }

  // What each side changed ---------------------------------------------------------------------------

  /** Compares A and B with the base, cell by cell. */
  #compare(s: SheetMerge) {
    const [o, a, b] = s.sheets;
    const cells: [Uint8Array, Uint8Array] = [new Uint8Array(a?.grid.content.length ?? 0), new Uint8Array(b?.grid.content.length ?? 0)];
    const emptied = new Uint8Array(o?.grid.content.length ?? 0);
    s.changes = { cells, emptied };
    for (const v of [A, B] as const) {
      const sheet = s.sheets[v];
      if (!sheet) continue;
      const { grid } = sheet, mine = cells[v - 1];
      if (!o) {
        for (let k = 0; k < mine.length; k++) mine[k] = grid.content[k] ? 1 : 0;
        continue;
      }
      if (sheet === o) continue;
      const rows = v === A ? s.rows.items.ofA : s.rows.items.ofB, columns = v === A ? s.columns.items.ofA : s.columns.items.ofB;
      const { items: rowItems } = s.rows, { items: columnItems } = s.columns;
      const across = this.across[v - 1], route = across.route(o.name);
      for (let r = 1; r <= Math.min(grid.used, rows.length - 1); r++) {
        const row = rowItems.o[rows[r]];
        for (let k = grid.start[r]; k < grid.start[r + 1]; k++) {
          const column = columnItems.o[columns[grid.column[k]]] || 0;
          const before = row && column ? findCell(o.grid, row, column) : -1;
          mine[k] = this.#same(o.grid, before, grid, k, across, route) ? 0 : 1;
        }
      }
      const toRow = v === A ? s.rows.toA.to : s.rows.toB.to, toColumn = v === A ? s.columns.toA.to : s.columns.toB.to;
      for (let r = 1; r <= o.grid.used; r++) {
        if (!toRow[r]) continue;
        for (let k = o.grid.start[r]; k < o.grid.start[r + 1]; k++) {
          const column = toColumn[o.grid.column[k]];
          if (!o.grid.content[k] || !column) continue;
          const there = findCell(grid, toRow[r], column);
          if (there < 0) emptied[k] |= v;
        }
      }
    }
  }
  #same(o: Grid, i: number, x: Grid, k: number, across: Transport, route: SheetRoute | undefined): boolean {
    const before = i < 0 ? 0 : o.content[i], now = x.content[k];
    if (before >= 0 || now >= 0) return before === now;
    const f = o.formulas[-before - 1], g = x.formulas[-now - 1];
    if (isBlock(f.kind) || isBlock(g.kind)) {
      if (f.kind !== g.kind) return false;
      const area = readRange(f.range), moved = area && route && moveRange(route, area);
      if (moved && writeRange(moved) !== g.range.replaceAll("$", "")) return false;
    }
    return across.explains(route, f.id, g.id);
  }

  /** Finds the rows, columns and sheets that one side removed while the other side was using them. */
  #contest() {
    const usedRows = new Map<SheetMerge, [Set<number>, Set<number>]>(), usedColumns = new Map<SheetMerge, [Set<number>, Set<number>]>();
    const usedSheets = new Map<SheetMerge, Set<number>>();
    const note = (map: Map<SheetMerge, [Set<number>, Set<number>]>, s: SheetMerge, v: number, item: number) => {
      let sets = map.get(s);
      if (!sets) map.set(s, (sets = [new Set(), new Set()]));
      sets[v - 1].add(item);
    };
    const { formulas } = this.context;
    for (const s of this.sheets) {
      const [o] = s.sheets;
      for (const v of [A, B] as const) {
        const sheet = s.sheets[v];
        if (!sheet || sheet === o) continue;
        const { grid } = sheet, changed = s.changes.cells[v - 1];
        const rows = v === A ? s.rows.items.ofA : s.rows.items.ofB, columns = v === A ? s.columns.items.ofA : s.columns.items.ofB;
        let touched = v === A ? s.rows.toA.reordered : s.rows.toB.reordered;
        for (let r = 1; r <= grid.used; r++)
          for (let k = grid.start[r]; k < grid.start[r + 1]; k++) {
            if (!changed[k]) continue;
            touched = true;
            const row = rows[r], column = columns[grid.column[k]];
            if (s.rows.items.o[row] && s.columns.items.o[column]) {
              note(usedRows, s, v, row);
              note(usedColumns, s, v, column);
            }
            // A new formula needs the cells it points to.
            const c = grid.content[k];
            if (c >= 0) continue;
            const slots = formulas.slots(grid.formulas[-c - 1].id);
            for (let at = 0; at < slots.length; at += STRIDE) {
              if (slots[at] === DEAD || slots[at] > 4 || slots[at + 3]) continue;
              const name = slots[at + 2] ? formulas.words[slots[at + 2]].toLowerCase() : undefined;
              const target = name === undefined ? s : this.sheets.find((t) => t.sheets[v]?.name.toLowerCase() === name);
              if (!target) continue;
              if (target !== s) usedSheets.set(target, (usedSheets.get(target) ?? new Set()).add(v));
              if (slots[at] !== 1) continue;
              const inRows = v === A ? target.rows.items.ofA : target.rows.items.ofB, inColumns = v === A ? target.columns.items.ofA : target.columns.items.ofB;
              if (inRows[slots[at + 4]]) note(usedRows, target, v, inRows[slots[at + 4]]);
              if (inColumns[slots[at + 5]]) note(usedColumns, target, v, inColumns[slots[at + 5]]);
            }
          }
        if (o)
          for (let r = 1; r <= o.grid.used; r++)
            for (let k = o.grid.start[r]; k < o.grid.start[r + 1]; k++)
              if (s.changes.emptied[k] & v) {
                touched = true;
                note(usedRows, s, v, s.rows.items.ofO[r]);
                note(usedColumns, s, v, s.columns.items.ofO[o.grid.column[k]]);
              }
        if (touched) usedSheets.set(s, (usedSheets.get(s) ?? new Set()).add(v));
      }
    }
    for (const s of this.sheets) {
      const [o] = s.sheets;
      if (!o) continue;
      if (s.removedBy) {
        const other = s.removedBy === "a" ? B : A;
        if (usedSheets.get(s)?.has(other)) this.conflicts.push({ id: `sheet:${s.number}`, kind: "sheet", sheet: s.number, rows: [], columns: [], removedBy: s.removedBy });
        else s.present = false;
        continue;
      }
      for (const kind of ["columns", "rows"] as const) {
        const axis = s[kind], { items } = axis, used = (kind === "rows" ? usedRows : usedColumns).get(s);
        let block: Conflict | undefined, last = 0;
        for (let i = 1; i < items.ofO.length; i++) {
          const by: Side | undefined = !items.a[i] && items.b[i] ? "a" : items.a[i] && !items.b[i] ? "b" : undefined;
          if (!by || !used?.[by === "a" ? 1 : 0].has(i)) continue;
          // Neighbours removed together are one question.
          if (!block || last !== i - 1 || block.removedBy !== by) {
            block = { id: `${kind}:${s.number}:${i}`, kind, sheet: s.number, rows: [], columns: [], removedBy: by };
            this.conflicts.push(block);
          }
          block[kind].push(i);
          axis.contested.set(i, block.id);
          last = i;
        }
      }
    }
  }

  // Layout -------------------------------------------------------------------------------------------

  /** Whether a contested item stays: yes until the side that removed it is chosen. */
  #stays(id: string, removedBy: Side) {
    const choice = this.choices.get(id);
    return choice !== removedBy;
  }

  #plan?: Plan;
  /** What the result holds outside its cells, for the choices made so far. */
  get plan(): Plan {
    return (this.#plan ??= makePlan(this, new Map(this.conflicts.map((c) => [c.id, c]))));
  }

  /** Places sheets, rows and columns according to the choices made so far. */
  #layout() {
    this.#plan = undefined;
    const byId = new Map(this.conflicts.map((c) => [c.id, c]));
    for (const s of this.sheets) {
      const conflict = byId.get(`sheet:${s.number}`);
      if (conflict) s.present = this.#stays(conflict.id, conflict.removedBy!);
      this.#place(s, s.columns, "columns", byId);
      this.#place(s, s.rows, "rows", byId);
    }
    this.#nameSheets(byId);
    this.transports = [O, A, B].map((v) => new Transport(this.context.formulas, this.sheets.flatMap((s): SheetRoute[] => {
      const sheet = s.sheets[v];
      return sheet && this.books[v].sheets.includes(sheet) ? [{ from: sheet.name, to: s.present ? s.name : undefined, rows: s.rows.maps[v], columns: s.columns.maps[v] }] : [];
    }), this.#tables[v])) as [Transport, Transport, Transport];
  }
  #place(s: SheetMerge, axis: Axis, kind: "rows" | "columns", byId: Map<string, Conflict>) {
    const { items, contested } = axis;
    const present = (i: number) => {
      if (!items.o[i] || (items.a[i] && items.b[i])) return true;
      const id = contested.get(i);
      return id !== undefined && this.#stays(id, byId.get(id)!.removedBy!);
    };
    const compare = this.#comparer(s, kind);
    const run = (prefer: Side | "o") => placeItems(items, { present, prefer, compare });
    const id = `order-${kind}:${s.number}`;
    const choice = this.choices.get(id);
    if (items.moved.includes(3)) {
      const byA = run("a"), byB = run("b");
      if (byA.every((i, k) => i === byB[k])) axis.order = byA;
      else {
        if (!byId.has(id)) {
          const conflict: Conflict = { id, kind: `order-${kind}`, sheet: s.number, rows: [], columns: [] };
          for (let i = 1; i <= items.count; i++) if (items.moved[i] === 3) conflict[kind].push(i);
          this.conflicts.push(conflict);
          byId.set(id, conflict);
        }
        axis.order = choice === "a" ? byA : choice === "b" ? byB : run("o");
      }
    } else axis.order = run("o");
    axis.place = new Int32Array(items.o.length);
    axis.order.forEach((i, k) => (axis.place[i] = k + 1));
    const limit = kind === "rows" ? MAX_ROW : MAX_COLUMN;
    axis.maps = [items.ofO, items.ofA, items.ofB].map((of, v) => {
      const to = new Int32Array(of.length);
      for (let p = 1; p < of.length; p++) to[p] = of[p] ? axis.place[of[p]] : 0;
      return new AxisMap(to, this.#tail(axis, of, to, v), limit);
    }) as [AxisMap, AxisMap, AxisMap];
    const filled = axis.order.length;
    const blank = axis.tail.map(([i, r]) => [i, r + axis.maps[O].shift]).filter(([, p]) => p > filled && p <= limit);
    if (!blank.length) return;
    // Item 0 stands for the rows that no version mentions.
    const order = new Int32Array(blank[blank.length - 1][1]);
    order.set(axis.order);
    for (const [i, p] of blank) order[(axis.place[i] = p) - 1] = i;
    axis.order = order;
  }
  /** Shift of the empty rows below everything: that of the last row that nobody added or moved. */
  #tail({ items }: Axis, of: Int32Array, to: Int32Array, v: number): number {
    for (let p = of.length - 1; p > 0; p--) {
      const i = of[p];
      if (to[p] && items.o[i] && !items.moved[i]) return to[p] - p;
    }
    // Without a base, the shift that keeps the tail below the last item.
    return v === O || items.ofO.length > 1 ? 0 : Math.max(0, items.count - of.length + 1);
  }

  /** Orders two additions made at the same spot by what they hold, the way a sorted list would. */
  #comparer(s: SheetMerge, kind: "rows" | "columns") {
    const { values, formulas } = this.context;
    const { items } = s[kind];
    const cells = (i: number): string[] | (number | string)[] => {
      const v = items.a[i] ? A : B, place = v === A ? items.a[i] : items.b[i], { grid } = s.sheets[v]!;
      const list: [number, number][] = [];
      if (kind === "rows") {
        const of = v === A ? s.columns.items.ofA : s.columns.items.ofB;
        if (place <= grid.rows) for (let k = grid.start[place]; k < grid.start[place + 1]; k++) if (grid.content[k]) list.push([s.columns.place[of[grid.column[k]]], k]);
        list.sort((p, q) => p[0] - q[0]);
      } else for (let r = 1; r <= grid.used && list.length < 50; r++) {
        const k = findCell(grid, r, place);
        if (k >= 0 && grid.content[k]) list.push([r, k]);
      }
      return list.map(([, k]) => {
        const c = grid.content[k];
        return c > 0 ? (values.data[c] as string | number) : c < 0 ? `=${formulas.template(grid.formulas[-c - 1].id)}` : "";
      });
    };
    const natural = new Intl.Collator("en", { numeric: true });
    return (x: number, y: number) => {
      const p = cells(x), q = cells(y);
      for (let k = 0; k < Math.min(p.length, q.length); k++) {
        const c = typeof p[k] === "number" && typeof q[k] === "number" ? (p[k] as number) - (q[k] as number) : natural.compare(String(p[k]), String(q[k]));
        if (c) return c;
      }
      return p.length - q.length;
    };
  }

  #nameSheets(byId: Map<string, Conflict>) {
    const taken = new Set<string>();
    const compare = (x: number, y: number) => (this.sheets[x - 1].name < this.sheets[y - 1].name ? -1 : 1);
    const { moved } = this.#sheetItems;
    const order = placeItems(this.#sheetItems, { present: (i) => this.sheets[i - 1].present, prefer: moved.includes(3) ? "a" : "o", compare });
    order.forEach((i, k) => (this.sheets[i - 1].place = k));
    for (const i of order) {
      const s = this.sheets[i - 1], [o, a, b] = s.sheets;
      const names = [o?.name, s.removedBy === "a" ? o?.name : a?.name, s.removedBy === "b" ? o?.name : b?.name];
      let name = (names[A] ?? names[B])!;
      if (o && a && b && names[A] === names[O]) name = names[B]!;
      if (o && a && b && names[A] !== names[O] && names[B] !== names[O] && names[A] !== names[B]) {
        const id = `name:${s.number}`;
        if (!byId.has(id)) {
          const conflict: Conflict = { id, kind: "name", sheet: s.number, rows: [], columns: [], texts: names as [string, string, string] };
          this.conflicts.push(conflict);
          byId.set(id, conflict);
        }
        const choice = this.choices.get(id);
        name = choice === "a" ? names[A]! : choice === "b" ? names[B]! : typeof choice === "object" ? choice.text : names[O]!;
      }
      // One side may have given to a sheet the name that the other side gave to another one.
      let free = name;
      for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name.slice(0, 27)} (${n})`;
      taken.add(free.toLowerCase());
      s.name = free;
    }
  }
  /** Sheets of the result, in order. */
  get result(): SheetMerge[] {
    return this.sheets.filter((s) => s.present).sort((x, y) => x.place - y.place);
  }

  // Cells --------------------------------------------------------------------------------------------

  /** The cells of one row of the result, in the order of the columns of the result. */
  row(s: SheetMerge, item: number): MergedCell[] {
    const { items: rows } = s.rows, { of: columns, place } = s.columns;
    const seen: ([number, number, number] | undefined)[] = [], found: number[] = [];
    let sorted = true;
    for (const v of [O, A, B]) {
      const grid = s.sheets[v]?.grid, r = (v === O ? rows.o : v === A ? rows.a : rows.b)[item];
      if (!grid || !r || r > grid.rows) continue;
      const of = columns[v];
      for (let k = grid.start[r]; k < grid.start[r + 1]; k++) {
        const c = of[grid.column[k]];
        if (!c || !place[c]) continue;
        let at = seen[c];
        if (!at) {
          if (found.length && place[c] < place[found[found.length - 1]]) sorted = false;
          seen[c] = at = [-1, -1, -1];
          found.push(c);
        }
        at[v] = k;
      }
    }
    if (!sorted) found.sort((p, q) => place[p] - place[q]);
    return found.map((column) => this.cell(s, item, column, seen[column]));
  }

  /** Decides of one cell. `at` is where each version holds it, when the caller already knows. */
  cell(s: SheetMerge, row: number, column: number, at = this.#find(s, row, column)): MergedCell {
    const key = cellKey(row, column);
    const cell: MergedCell = { row, column, at, content: NOBODY, format: NOBODY };
    const a = this.#changed(s, A, row, column, at), b = this.#changed(s, B, row, column, at);
    cell.content = a && b ? (s.cellConflicts.has(key) ? CONFLICT : s.stretched.has(key) ? STRETCHED : BY_BOTH) : a ? BY_A : b ? BY_B : NOBODY;
    const [fo, fa, fb] = this.formats(s, cell);
    if (fa !== undefined && fb !== undefined) {
      if (fo === undefined) cell.format = fa === fb ? BY_BOTH : BY_A;
      else cell.format = fa !== fo && fb !== fo ? (s.formatConflicts.has(key) ? CONFLICT : BY_BOTH) : fa !== fo ? BY_A : fb !== fo ? BY_B : NOBODY;
    } else cell.format = (fa ?? fb) === fo ? NOBODY : fa !== undefined ? BY_A : BY_B;
    return cell;
  }
  #find(s: SheetMerge, row: number, column: number): [number, number, number] {
    const { items: rows } = s.rows, { items: columns } = s.columns;
    const find = (v: number, r: number, c: number) => (s.sheets[v] && r && c ? findCell(s.sheets[v]!.grid, r, c) : -1);
    return [find(O, rows.o[row], columns.o[column]), find(A, rows.a[row], columns.a[column]), find(B, rows.b[row], columns.b[column])];
  }
  /** Whether a side gave this cell another content than the base. */
  #changed(s: SheetMerge, v: 1 | 2, row: number, column: number, at: [number, number, number]): boolean {
    const { items: rows } = s.rows, { items: columns } = s.columns;
    if (!(v === A ? rows.a[row] && columns.a[column] : rows.b[row] && columns.b[column])) return false;
    if (at[v] >= 0) return s.changes.cells[v - 1][at[v]] === 1;
    return at[O] >= 0 && (s.changes.emptied[at[O]] & v) !== 0;
  }

  /** Format of a cell in each version. Undefined where the row or the column does not exist. */
  formats(s: SheetMerge, cell: MergedCell): [number | undefined, number | undefined, number | undefined] {
    const { items: rows } = s.rows, { items: columns } = s.columns;
    const r = [rows.o[cell.row], rows.a[cell.row], rows.b[cell.row]], c = [columns.o[cell.column], columns.a[cell.column], columns.b[cell.column]];
    return [O, A, B].map((v) => (s.sheets[v] && r[v] && c[v] ? formatAt(this.books[this.homeOf(s, v)], s.sheets[v]!, cell.at[v], r[v], c[v]) : undefined)) as [number, number, number];
  }
  /** Version whose workbook holds the sheet given to a version: the base, when that side removed the sheet. */
  homeOf(s: SheetMerge, v: number): number {
    return s.sheets[v] === s.sheets[O] ? O : v;
  }
  /** Format of a cell in the result. */
  formatOf(s: SheetMerge, cell: MergedCell): number {
    const [o, a, b] = this.formats(s, cell);
    if (cell.format === CONFLICT || cell.format === BY_BOTH) {
      if (a === b || o === undefined) return a!;
      const f = this.context.formats, x = f.facets(o), y = f.facets(a!), z = f.facets(b!);
      const choice = cell.format === CONFLICT ? this.choices.get(s.formatConflicts.get(cellKey(cell.row, cell.column))!.id) : undefined;
      return f.add(Array.from({ length: FACETS }, (_, k) => {
        if (y[k] === z[k] || z[k] === x[k]) return y[k];
        if (y[k] === x[k]) return z[k];
        return choice === "a" ? y[k] : choice === "b" ? z[k] : x[k];
      }));
    }
    return (cell.format === BY_B ? b : (a ?? b ?? o))!;
  }

  /** Looks for the cells that both sides changed, and says what crossed. */
  #confront(s: SheetMerge) {
    const { formats, formulas } = this.context;
    const { items: rows } = s.rows;
    s.marks = new Uint8Array(rows.o.length);
    if (!s.present) return;
    const [o, a, b] = s.sheets;
    const byFormats = new Map<string, Conflict>();
    const own = [O, A, B].map((v) => (s.sheets[v] ? this.transports[v].route(s.sheets[v]!.name) : undefined));
    const count = (v: number, field: keyof Counts, n = 1) => (this.counts[v - 1][field] += n);
    for (const [axis, added, removed, moved] of [[s.rows, "rowsAdded", "rowsRemoved", "rowsMoved"], [s.columns, "columnsAdded", "columnsRemoved", "columnsMoved"]] as const) {
      const { items } = axis;
      if (o)
        for (let i = 1; i <= items.count; i++) {
          if (!items.o[i]) {
            if (items.a[i]) count(A, added);
            if (items.b[i]) count(B, added);
          } else {
            if (!items.a[i]) count(A, removed);
            if (!items.b[i]) count(B, removed);
            if (items.moved[i] & 1) count(A, moved);
            if (items.moved[i] & 2) count(B, moved);
          }
        }
    }
    const filled = new Map<number, { side: number; rows: number[] }>();
    for (const item of s.rows.order) {
      let mark = 0, byA = false, byB = false;
      const common = o && rows.o[item] && rows.a[item] && rows.b[item];
      for (const cell of this.row(s, item)) {
        const { at, column } = cell;
        const key = cellKey(item, column);
        if (cell.content === BY_BOTH) {
          const x = at[A] < 0 ? 0 : a!.grid.content[at[A]], y = at[B] < 0 ? 0 : b!.grid.content[at[B]];
          let agree = x === y;
          if (x < 0 && y < 0) {
            const f = a!.grid.formulas[-x - 1].id, g = b!.grid.formulas[-y - 1].id;
            agree = this.transports[A].meets(own[A], f, this.transports[B], own[B], g);
            const z = at[O] < 0 ? 0 : o!.grid.content[at[O]];
            if (!agree && z < 0 && formulas.template(f) === formulas.template(g)) {
              const h = o!.grid.formulas[-z - 1].id;
              if (formulas.template(h) === formulas.template(f)) {
                const together = stretchTogether(
                  this.transports[O].slots(own[O], h).slice(), this.transports[A].slots(own[A], f).slice(), this.transports[B].slots(own[B], g));
                if (together) {
                  agree = true;
                  s.stretched.add(key);
                }
              }
            }
          }
          if (!agree) {
            const conflict: Conflict = { id: `cell:${s.number}:${item}:${column}`, kind: "cell", sheet: s.number, rows: [item], columns: [column] };
            s.cellConflicts.set(key, conflict);
            this.conflicts.push(conflict);
            mark |= ROW_CONFLICT;
          }
          count(A, "cells");
          count(B, "cells");
          mark |= ROW_A | ROW_B;
        } else if (cell.content === BY_A) {
          byA = true;
          mark |= ROW_A;
          count(A, "cells");
        } else if (cell.content === BY_B) {
          byB = true;
          mark |= ROW_B;
          count(B, "cells");
        }
        if (common && (cell.content === BY_A || cell.content === BY_B) && (at[O] < 0 || !o!.grid.content[at[O]])) {
          const list = filled.get(column) ?? { side: cell.content, rows: [] };
          filled.set(column, list);
          if (list.side === cell.content) list.rows.push(s.rows.place[item]);
        }
        if (cell.format !== NOBODY) mark |= ROW_FORMAT;
        const [fo, fa, fb] = this.formats(s, cell);
        if (fo !== undefined && fa !== undefined && fb !== undefined) {
          if (fa !== fo) count(A, "formats");
          if (fb !== fo) count(B, "formats");
          if (fa !== fo && fb !== fo && fa !== fb) {
            const x = formats.facets(fo), y = formats.facets(fa), z = formats.facets(fb);
            if (x.some((f, k) => y[k] !== f && z[k] !== f && y[k] !== z[k])) {
              // Cells that went through the same three formats are one question.
              const triple = `${fo},${fa},${fb}`;
              let conflict = byFormats.get(triple);
              if (!conflict) {
                conflict = { id: `format:${s.number}:${item}:${column}`, kind: "format", sheet: s.number, rows: [], columns: [] };
                byFormats.set(triple, conflict);
                this.conflicts.push(conflict);
              }
              conflict.rows.push(item);
              conflict.columns.push(column);
              s.formatConflicts.set(key, conflict);
            }
          }
        }
      }
      if (byA && byB && common) mark |= ROW_CROSSED;
      if (s.rows.contested.has(item)) mark |= ROW_CONFLICT;
      s.marks[item] = mark;
    }
    this.#findGaps(s, filled);
  }

  /**
   * A column that one side filled from top to bottom, and rows that the other side added in the middle:
   * nobody filled those. The merge has nothing to put there, but a person will want to know.
   */
  readonly gaps = new Map<number, number[]>();
  #findGaps(s: SheetMerge, filled: Map<number, { side: number; rows: number[] }>) {
    const list: number[] = [];
    const { items } = s.rows;
    for (const [column, { side, rows }] of filled) {
      if (rows.length < 3) continue;
      const top = rows[0], bottom = rows[rows.length - 1];
      if (rows.length < 0.5 * (bottom - top + 1)) continue;
      for (let p = top; p <= Math.min(bottom + 1, s.rows.order.length); p++) {
        const item = s.rows.order[p - 1];
        if (items.o[item] || (side === BY_A ? !items.b[item] || items.a[item] : !items.a[item] || items.b[item])) continue;
        const v = side === BY_A ? B : A;
        const cell = this.cell(s, item, column);
        if (cell.at[v] >= 0 && s.sheets[v]!.grid.content[cell.at[v]]) continue;
        list.push(cellKey(item, column));
        s.marks[item] |= ROW_GAP;
      }
    }
    if (list.length) this.gaps.set(s.number, list);
  }

  /**
   * Excel refuses a table unless each column is called what its header says, in text, and no other column
   * is. A header typed as a number is thus kept as text, and columns that both sides added under the same
   * title are numbered. Formulas that name a column then follow its title, whoever chose it.
   */
  #nameColumns() {
    this.columnNames.clear();
    this.#titles = new Map();
    const { values } = this.context;
    let renamed = "";
    for (const s of this.sheets) {
      if (!s.present) continue;
      const all = [A, B, O].flatMap((v) => (s.sheets[v]?.tables ?? []).map((table) => ({ v, table, range: readRange(table.range) })));
      for (const key of new Set(all.map(({ table }) => table.name.toLowerCase()))) {
        const found = new Map<number, { v: number; row: number; name: string }>();
        for (const { v, table, range } of all) {
          if (table.name.toLowerCase() !== key || !range) continue;
          const [rows, columns] = [s.rows.items, s.columns.items].map((items) => [items.ofO, items.ofA, items.ofB][v]);
          const row = attribute(table.root, "headerRowCount") === "0" ? 0 : rows[range.r1];
          table.columns.forEach(({ name }, i) => {
            const column = columns[range.c1 + i];
            if (column && s.columns.place[column] && !found.has(column)) found.set(column, { v, row, name });
          });
        }
        const names = new Map<number, string>(), taken = new Set<string>();
        for (const [column, { v, row, name }] of [...found].sort(([p], [q]) => s.columns.place[p] - s.columns.place[q])) {
          const cell = row ? this.cell(s, row, column) : undefined, content = cell && this.contentOf(s, cell), id = `cell:${s.number}:${row}:${column}`;
          if (cell) this.#headers.add(id);
          // A header left as this version had it goes on with the name it had there.
          const kept = !content || content.formula !== undefined || content.constant === (s.sheets[v]!.grid.content[cell.at[v]] ?? 0);
          const title = kept ? name : this.textOf(content) || name;
          let free = title;
          for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${title}${n}`;
          taken.add(free.toLowerCase());
          names.set(column, free);
          if (content && (free !== title || !(kept || values.kinds[content.constant] === TEXT))) this.#titles.set(id, values.text(free));
        }
        this.columnNames.set(`${s.number}:${key}`, names);
        for (const { v, table, range } of all) {
          const route = this.#tables[v].find((t) => t.name.toLowerCase() === key);
          if (!route || table.name.toLowerCase() !== key || !range) continue;
          const { ofO, ofA, ofB } = s.columns.items;
          route.columns.clear();
          for (const [i, { name }] of table.columns.entries()) {
            const now = names.get([ofO, ofA, ofB][v][range.c1 + i]);
            if (now === undefined || now === name) continue;
            route.columns.set(name.toLowerCase(), now);
            renamed += JSON.stringify([key, name, now]);
          }
        }
      }
    }
    // Names of the workbook may read a column too.
    if (renamed !== this.#renamed) this.#plan = undefined;
    this.#renamed = renamed;
  }

  // Results ------------------------------------------------------------------------------------------

  /**
   * What a cell of the result holds. A constant is a number of Values. A formula comes with the version
   * whose text is used and its references in the coordinates of the result.
   */
  contentOf(s: SheetMerge, cell: MergedCell): Content {
    const title = this.#titles.size ? this.#titles.get(`cell:${s.number}:${cell.row}:${cell.column}`) : undefined;
    if (title !== undefined) return { constant: title, version: -1 };
    const choice = this.choiceFor(s, cell.row, cell.column);
    if (choice !== undefined) {
      if (typeof choice === "object") return this.typed(choice.text);
      return this.#take(s, cell, choice === "a" ? A : choice === "b" ? B : O);
    }
    switch (cell.content) {
      case BY_A: case BY_BOTH: return this.#take(s, cell, A);
      case BY_B: return this.#take(s, cell, B);
      case STRETCHED: {
        const [z, x, y] = [O, A, B].map((v) => {
          const content = this.#take(s, cell, v) as { formula: number; slots: Int32Array };
          return { ...content, slots: content.slots.slice() };
        });
        return { constant: 0, formula: x.formula, version: A, slots: stretchTogether(z.slots, x.slots, y.slots) ?? x.slots };
      }
      // Until someone chooses, the cell stays as both sides found it.
      case CONFLICT: return this.#take(s, cell, O);
      default: return this.#unchanged(s, cell);
    }
  }
  /**
   * Nobody changed this cell, so the base speaks. There is one subtlety: the program that moved the rows of
   * one side may have adjusted a range in its own way, which was accepted as no change. It then counts.
   */
  #unchanged(s: SheetMerge, cell: MergedCell): Content {
    const [z, x, y] = [O, A, B].map((v) => (cell.at[v] < 0 ? undefined : this.#take(s, cell, v)));
    const first = x ?? y ?? z ?? { constant: 0, version: O };
    if (first.formula === undefined || !z) return first;
    const formula = s.sheets[O]!.grid.formulas[-s.sheets[O]!.grid.content[cell.at[O]] - 1].id;
    const own = (v: 1 | 2, content: Content | undefined) => {
      const across = this.across[v - 1], sheet = s.sheets[v]!;
      if (!content || this.homeOf(s, v) === O) return false;
      return !across.explains(across.route(s.sheets[O]!.name), formula, sheet.grid.formulas[-sheet.grid.content[cell.at[v]] - 1].id, true);
    };
    const a = own(A, x), b = own(B, y);
    return a && !b ? x! : b && !a ? y! : { ...first, slots: z.slots };
  }
  #take(s: SheetMerge, cell: MergedCell, v: number): Content {
    const sheet = s.sheets[v], k = cell.at[v];
    const c = !sheet || k < 0 ? 0 : sheet.grid.content[k];
    if (c >= 0) return { constant: c, version: v };
    const formula = sheet!.grid.formulas[-c - 1];
    const transport = this.transports[this.homeOf(s, v)];
    return { constant: 0, formula: formula.id, version: v, slots: transport.slots(transport.route(sheet!.name), formula.id) };
  }
  /** Reads what a person types: a number in either notation, TRUE, a formula after "=", or text. */
  typed(text: string): Content {
    const { values, formulas } = this.context;
    const trimmed = text.trim();
    if (!trimmed) return { constant: 0, version: -1 };
    if (trimmed.length > 1 && trimmed[0] === "=") {
      const id = formulas.add(trimmed.slice(1));
      return { constant: 0, formula: id, version: -1, slots: formulas.slots(id) };
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return { constant: values.number(Number(trimmed)), version: -1 };
    if (/^(true|false)$/i.test(trimmed)) return { constant: values.boolean(/^t/i.test(trimmed)), version: -1 };
    return { constant: values.text(text), version: -1 };
  }
  textOf(content: Content): string {
    if (content.formula === undefined) return String(this.context.values.data[content.constant] ?? "");
    return `=${writeSlots(this.context.formulas, content.formula, content.slots!)}`;
  }

  // Choices ------------------------------------------------------------------------------------------

  choiceFor(s: SheetMerge, row: number, column: number): Choice | undefined {
    return this.choices.size ? this.choices.get(`cell:${s.number}:${row}:${column}`) : undefined;
  }
  /** Columns of a row for which something was chosen or typed. */
  typedCells(s: SheetMerge, item: number): number[] {
    return this.#typed.get(`${s.number}:${item}`) ?? [];
  }
  readonly #typed = new Map<string, number[]>();
  /** Records a choice, or forgets it, for one conflict or several. Any cell can be chosen, in conflict or not. */
  choose(what: string | string[], choice: Choice | undefined) {
    const ids = [what].flat();
    for (const id of ids) {
      if (choice === undefined) this.choices.delete(id);
      else this.choices.set(id, choice);
      if (!id.startsWith("cell:")) continue;
      const [, sheet, row, column] = id.split(":"), key = `${sheet}:${row}`;
      const others = (this.#typed.get(key) ?? []).filter((c) => c !== Number(column));
      this.#typed.set(key, choice === undefined ? others : [...others, Number(column)]);
    }
    const lines = ids.some((id) => !/^(cell|format|feature):/.test(id));
    if (lines) this.#layout();
    else if (ids.some((id) => id.startsWith("feature:"))) this.#plan = undefined;
    if (lines || ids.some((id) => this.#headers.has(id))) this.#nameColumns();
  }
  /** Conflicts that nobody settled. Those of a row, a column or a sheet that was let go do not count. */
  get pending(): Conflict[] {
    return this.conflicts.filter((c) => !this.choices.has(c.id) && this.stands(c));
  }
  stands(c: Conflict): boolean {
    const s = this.sheets[c.sheet];
    if (c.kind === "sheet") return true;
    if (s && !s.present) return false;
    if (c.kind !== "cell") return true;
    return !!s.rows.place[c.rows[0]] && !!s.columns.place[c.columns[0]];
  }
}

export interface Content {
  constant: number;
  /** Number of the text in Formulas. */
  formula?: number;
  /** Version it comes from, -1 when typed in. */
  version: number;
  /** References of the formula in the result. Only valid until the next call. */
  slots?: Int32Array;
}

/** Format of a cell, inherited from its row or its column when the file does not mention the cell. */
export function formatAt(book: Workbook, sheet: Sheet, k: number, row: number, column: number): number {
  if (k >= 0) return book.styles.format(sheet.grid.style[k]);
  const element = sheet.grid.rowElements.get(row);
  if (element && flag(element, "customFormat")) return book.styles.format(Number(attribute(element, "s") ?? 0));
  return book.styles.format(Number((columnElement(sheet, column) && attribute(columnElement(sheet, column)!, "style")) ?? 0));
}
export function columnElement(sheet: Sheet, column: number): Element | undefined {
  const columns = sheet.elements.find((e) => e.local === "cols");
  return columns?.children.find((c) => Number(attribute(c, "min")) <= column && column <= Number(attribute(c, "max")));
}
