/**
 * The merged workbook as plain arrays, in the coordinates of the result, once every choice is applied.
 * The writer, the calculation and the page all read this, so what is shown is what is saved.
 */
import { isBlock } from "./grid.ts";
import { A, B, type Merge, type MergedCell, type SheetMerge } from "./merge.ts";
import { type Range, readRange } from "./refs.ts";
import { moveRange } from "./rewrite.ts";
import { writeSlots } from "./transport.ts";
import { Ints } from "./values.ts";

export interface ResultFormula {
  sheet: ResultSheet;
  /** Position in the arrays of the sheet. */
  k: number;
  row: number;
  column: number;
  /** Number, in Formulas, of the text the references below come from. */
  id: number;
  /** References in the coordinates of the result. */
  slots: Int32Array;
  kind: number;
  /** Cells covered by an array formula or a data table. */
  range: Range | undefined;
  /** Version the text comes from, -1 when typed in. */
  version: number;
  /** Same cell in each version, -1 when it has none there. */
  at: [number, number, number];
}

export interface ResultSheet {
  merge: SheetMerge;
  index: number;
  rows: number;
  width: number;
  /** Cells of row r: from start[r] to start[r + 1]. */
  start: Int32Array;
  column: Int32Array;
  /** Number in Values, or -(k + 1) for formulas[k]. */
  content: Int32Array;
  format: Int32Array;
  /** Version the content comes from. */
  version: Int8Array;
  /** Who decided of the content and of the format, as in MergedCell. */
  who: Uint8Array;
  whoFormat: Uint8Array;
  /** Index of the cell in the grids of A and B, -1 when it has none. */
  inA: Int32Array;
  inB: Int32Array;
  formulas: ResultFormula[];
}

export class Result {
  readonly merge: Merge;
  readonly sheets: ResultSheet[];
  readonly #byName = new Map<string, ResultSheet>();

  constructor(merge: Merge) {
    this.merge = merge;
    this.sheets = merge.result.map((s, index) => this.#build(s, index));
    for (const s of this.sheets) this.#byName.set(s.merge.name.toLowerCase(), s);
  }
  sheet(name: string): ResultSheet | undefined {
    return this.#byName.get(name.toLowerCase());
  }

  #build(s: SheetMerge, index: number): ResultSheet {
    const { merge } = this;
    const { order } = s.rows;
    const start = new Int32Array(order.length + 2);
    const column = new Ints(), content = new Ints(), format = new Ints(), version = new Ints(), who = new Ints(), whoFormat = new Ints(), inA = new Ints(), inB = new Ints();
    const formulas: ResultFormula[] = [];
    const sheet = { merge: s, index, formulas } as unknown as ResultSheet;
    let width = 0;
    order.forEach((item, i) => {
      start[i + 1] = column.length;
      const cells = merge.row(s, item);
      for (const cell of this.#typedIn(s, item, cells)) {
        const what = merge.contentOf(s, cell), c = s.columns.place[cell.column];
        if (what.formula === undefined) content.push(what.constant);
        else {
          const own = what.version < 0 ? undefined : s.sheets[what.version]!.grid.formulas[-s.sheets[what.version]!.grid.content[cell.at[what.version]] - 1];
          const area = own && isBlock(own.kind) ? readRange(own.range) : undefined;
          const route = own && merge.transports[merge.homeOf(s, what.version)].route(s.sheets[what.version]!.name);
          formulas.push({
            sheet, k: column.length, row: i + 1, column: c, id: what.formula, slots: what.slots!.slice(), kind: own?.kind ?? 0,
            range: area && route && moveRange(route, area), version: what.version, at: cell.at,
          });
          content.push(-formulas.length);
        }
        if (what.constant || what.formula !== undefined) width = Math.max(width, c);
        column.push(c);
        format.push(merge.formatOf(s, cell));
        version.push(what.version);
        who.push(cell.content);
        whoFormat.push(cell.format);
        inA.push(cell.at[A]);
        inB.push(cell.at[B]);
      }
    });
    start[order.length + 1] = column.length;
    if (!order.length) start[1] = 0;
    return Object.assign(sheet, {
      rows: order.length, width, start, column: column.done(), content: content.done(), format: format.done(), version: Int8Array.from(version.done()),
      who: Uint8Array.from(who.done()), whoFormat: Uint8Array.from(whoFormat.done()), inA: inA.done(), inB: inB.done(),
    });
  }
  /** A value may be typed in a cell that no version mentions. */
  #typedIn(s: SheetMerge, item: number, cells: MergedCell[]): MergedCell[] {
    const extra = this.merge.typedCells(s, item).filter((c) => s.columns.place[c] && !cells.some((cell) => cell.column === c));
    if (!extra.length) return cells;
    return [...cells, ...extra.map((c) => this.merge.cell(s, item, c))].sort((p, q) => s.columns.place[p.column] - s.columns.place[q.column]);
  }

  find(sheet: ResultSheet, row: number, column: number): number {
    if (row < 1 || row > sheet.rows) return -1;
    let low = sheet.start[row], high = sheet.start[row + 1] - 1;
    while (low <= high) {
      const middle = (low + high) >> 1, c = sheet.column[middle];
      if (c === column) return middle;
      if (c < column) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }
  formulaAt(sheet: ResultSheet, k: number): ResultFormula | undefined {
    const c = sheet.content[k];
    return c < 0 ? sheet.formulas[-c - 1] : undefined;
  }
  /** Text of a formula in the result. */
  text(f: ResultFormula): string {
    const text = writeSlots(this.merge.context.formulas, f.id, f.slots);
    return f.version === B && this.externals.size ? renumberExternals(text, this.externals) : text;
  }
  /** Numbers that the other workbooks known to B have in the workbook being written, when they differ. */
  readonly externals = new Map<number, number>();
}
/** In a file, another workbook is a number between brackets: [2]Sheet1!A1. */
export const renumberExternals = (text: string, numbers: Map<number, number>) =>
  text.replace(/"(?:[^"]|"")*"|(?<![\p{L}\p{N}_.\]])\[(\d+)\]/gu, (whole, n?: string) => (n ? `[${numbers.get(Number(n)) ?? n}]` : whole));
