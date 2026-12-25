/** Answers the questions of the page about a merge. Works in the thread of the engine. */
import type { Calculation } from "../engine/calculate.ts";
import { formatValue, type Words } from "../engine/format.ts";
import { mergeWorkbooks, writeMerge } from "../engine/index.ts";
import { saidBy } from "../engine/inspect.ts";
import { A, B, cellKey, type Choice, type Conflict, keyColumn, keyRow, type Merge, NOBODY, O, ROW_A, ROW_B, type SheetMerge } from "../engine/merge.ts";
import { address } from "../engine/refs.ts";
import { Result, type ResultSheet } from "../engine/result.ts";
import { ALIGNMENT, FILL, FONT } from "../engine/styles.ts";
import { BOOLEAN, ERROR, NUMBER } from "../engine/values.ts";
import { calculate } from "../engine/write.ts";
import { attribute, child, encode, flag, parse } from "../engine/xml.ts";
import { type Axis, linesOf } from "./lines.ts";
import { ADDED_A, ADDED_B, type Answers, type CellView, type ConflictView, type FileGiven, FROM_A, FROM_B, type Inspection, type Locale, MOVED_A, MOVED_B, OPEN, type Overview, QUIET, REMOVED_A, REMOVED_B, type Saved, type SheetView, type Told } from "./protocol.ts";

const WORDS: Record<Locale, Words> = {
  fr: { locale: "fr-FR", decimal: ",", group: "\u00a0", yes: "VRAI", no: "FAUX" },
  en: { locale: "en-GB", decimal: ".", group: ",", yes: "TRUE", no: "FALSE" },
};

interface Look {
  classes: string;
  align: CellView["align"] | undefined;
}
interface Shape {
  rows: Axis;
  columns: Axis;
}

export class View implements Answers {
  #merge!: Merge;
  #result!: Result;
  #calculation!: Calculation;
  readonly #shapes = new Map<number, Shape>();
  readonly #looks = new Map<number, Look>();

  /** Reads the three files and merges them. */
  async open(files: [FileGiven, FileGiven, FileGiven]): Promise<Overview> {
    this.#merge = await mergeWorkbooks(...files);
    this.#looks.clear();
    this.#refresh();
    return this.#overview();
  }
  #refresh() {
    this.#shapes.clear();
    this.#result = new Result(this.#merge);
    this.#calculation = calculate(this.#merge, this.#result);
  }
  choose(id: string, choice: Choice | undefined): Overview {
    this.#merge.choose(id, choice);
    this.#refresh();
    return this.#overview();
  }

  #shape(s: SheetMerge): Shape {
    let shape = this.#shapes.get(s.number);
    if (!shape) this.#shapes.set(s.number, (shape = { rows: linesOf(this.#merge, s, "rows"), columns: linesOf(this.#merge, s, "columns") }));
    return shape;
  }

  // The whole ---------------------------------------------------------------------------------------

  #overview(): Overview {
    const merge = this.#merge;
    const sheets = merge.result.map((s) => {
      const { items } = s.rows, whole = !s.sheets[O] || s.removedBy ? (items.a.some(Boolean) && merge.homeOf(s, A) === A ? FROM_A : 0) | (merge.homeOf(s, B) === B ? FROM_B : 0) : 0;
      const tone = s.marks.reduce((t, m) => t | (m & (ROW_A | ROW_B)), this.#shiftedBy(s) | whole);
      return { number: s.number, name: s.name, hasCells: s.sheets.some((x) => x?.hasCells), tone };
    });
    const place = (c: ConflictView) => [merge.sheets[c.sheet]?.place ?? -1, c.at?.[0] ?? -1, c.at?.[1] ?? -1];
    const conflicts = merge.conflicts.filter((c) => merge.stands(c)).map((c) => this.#conflict(c)).sort((x, y) => {
      const p = place(x), q = place(y);
      return p[0] - q[0] || p[1] - q[1] || p[2] - q[2];
    });
    const gaps = merge.result.flatMap((s) => (merge.gaps.get(s.number) ?? []).filter((key) => !merge.choiceFor(s, keyRow(key), keyColumn(key))).slice(0, 500).flatMap((key) => {
      const at = this.#locate(s, keyRow(key), keyColumn(key));
      return at ? [{ sheet: s.number, at }] : [];
    }));
    const same = (v: 1 | 2) => !sheets.some((s) => s.tone & v) && !conflicts.length && merge.counts[v - 1].formats === 0;
    return { names: merge.books.map((w) => w.name) as [string, string, string], counts: merge.counts, sheets, conflicts, gaps, same: [same(A), same(B)] };
  }
  /** Sides that added, removed or moved rows or columns. */
  #shiftedBy(s: SheetMerge): number {
    let tone = 0;
    if (!s.sheets[O]) return tone;
    for (const { items } of [s.rows, s.columns])
      for (let i = 1; i <= items.count; i++) {
        if (!items.o[i] === !!items.a[i] || items.moved[i] & 1) tone |= FROM_A;
        if (!items.o[i] === !!items.b[i] || items.moved[i] & 2) tone |= FROM_B;
      }
    return tone;
  }
  #locate(s: SheetMerge, row: number, column: number): [number, number] | undefined {
    const { rows, columns } = this.#shape(s), at: [number, number] = [rows.lineOf[row] ?? -1, columns.lineOf[column] ?? -1];
    return at[0] >= 0 && at[1] >= 0 ? at : undefined;
  }
  #conflict(c: Conflict): ConflictView {
    const s = this.#merge.sheets[c.sheet];
    let at: ConflictView["at"], edited = false;
    if (s && (c.rows.length || c.columns.length)) {
      const { rows, columns } = this.#shape(s);
      let row = c.rows.length ? c.rows[0] : rows.item[0], column = c.columns.length ? c.columns[0] : columns.item[0];
      // The question is about the whole line: what the other side wrote in it is what matters.
      const written = c.kind === "rows" ? this.#edited(s, c.rows, [...columns.item]) : c.kind === "columns" ? this.#edited(s, [...rows.item], c.columns) : undefined;
      if (written) [row, column, edited] = [...written, true];
      at = this.#locate(s, row, column);
    }
    return { id: c.id, edited, kind: c.kind, sheet: c.sheet, at, removedBy: c.removedBy, label: c.label, texts: c.texts, count: Math.max(c.rows.length, c.columns.length), choice: this.#merge.choices.get(c.id) };
  }

  /** First cell that a side changed among some rows and columns. */
  #edited(s: SheetMerge, rows: number[], columns: number[]): [number, number] | undefined {
    for (const row of rows) for (const column of columns) if (row && column && this.#merge.cell(s, row, column).content !== NOBODY) return [row, column];
    return undefined;
  }

  // One sheet ---------------------------------------------------------------------------------------

  #sheet(number: number): { s: SheetMerge; own: ResultSheet | undefined; shape: Shape } {
    const s = this.#merge.sheets[number];
    return { s, own: this.#result.sheets.find((r) => r.merge === s), shape: this.#shape(s) };
  }
  sheet(number: number): SheetView {
    const { s, shape } = this.#sheet(number), { rows, columns } = shape;
    const pending = new Set<number>();
    for (const c of this.#merge.pending) if (c.sheet === number) c.rows.forEach((r) => pending.add(r));
    const tones = Uint8Array.from(rows.item, (i, line) => {
      if (!i) return QUIET;
      if (pending.has(i)) return OPEN;
      const state = rows.state[line], mark = rows.place[line] ? s.marks[i] : 0;
      return (mark & ROW_A || state & (ADDED_A | REMOVED_A | MOVED_A) ? FROM_A : 0) | (mark & ROW_B || state & (ADDED_B | REMOVED_B | MOVED_B) ? FROM_B : 0);
    });
    const merges = (this.#merge.plan.sheets.get(s)?.merges.list ?? []).map((r): [number, number, number, number] => {
      const line = (axis: Axis, p: number) => axis.lineAt[Math.min(p, axis.lineAt.length - 2)];
      return [line(rows, r.r1), line(rows, r.r2), line(columns, r.c1), line(columns, r.c2)];
    }).filter((m) => m.every((x) => x >= 0));
    const lines = ({ item, place, count, state, size, moves, frozen }: Axis) => ({ item, place, count, state, size, moves, frozen });
    return { number, rows: lines(rows), columns: lines(columns), tones, merges };
  }

  /** How a format looks, as far as the grid shows it. Colours are left out: here they say who changed what. */
  #look(format: number): Look {
    let look = this.#looks.get(format);
    if (look) return look;
    const { formats } = this.#merge.context, facets = formats.facets(format);
    const element = (facet: number) => {
      const { markup } = formats.markup(facets[facet]);
      return markup.startsWith("<") ? parse(encode(markup)) : undefined;
    };
    const font = element(FONT), alignment = element(ALIGNMENT), fill = element(FILL);
    const has = (name: string) => {
      const e = font && child(font, name);
      return !!e && !["0", "false", "none"].includes(attribute(e, "val") ?? "1");
    };
    const pattern = fill?.children[0], classes: string[] = [];
    if (has("b")) classes.push("bold");
    if (has("i")) classes.push("italic");
    if (has("u")) classes.push("underline");
    if (has("strike")) classes.push("strike");
    if (Number(font && child(font, "sz") && attribute(child(font, "sz")!, "val")) >= 14) classes.push("large");
    if (pattern && !["none", undefined].includes(attribute(pattern, "patternType")) && !/FFFFFF"/i.test(formats.markup(facets[FILL]).markup)) classes.push("filled");
    if (alignment && flag(alignment, "wrapText")) classes.push("wrap");
    const horizontal = alignment && attribute(alignment, "horizontal");
    const align = horizontal === "left" || horizontal === "right" || horizontal === "center" ? horizontal : horizontal === "centerContinuous" ? "center" : undefined;
    this.#looks.set(format, (look = { classes: classes.join(" "), align }));
    return look;
  }
  #show(value: number, format: number, locale: Locale): { text: string; align: CellView["align"] } {
    const { values, formats } = this.#merge.context, kind = values.kinds[value];
    const text = formatValue(values.data[value], formats.code(format), WORDS[locale], this.#merge.books[O].date1904);
    return { text, align: kind === NUMBER ? "right" : kind === BOOLEAN || kind === ERROR ? "center" : "left" };
  }

  cells(number: number, lines: [number, number], span: [number, number], locale: Locale, formulas: boolean): CellView[] {
    const { s, own, shape } = this.#sheet(number), { rows, columns } = shape, merge = this.#merge, out: CellView[] = [];
    if (!own) return out;
    const gaps = new Set(merge.gaps.get(number)), notes = new Set(merge.plan.sheets.get(s)?.notes.list.map((n) => `${n.row}:${n.column}`));
    const gone: number[] = [];
    for (let c = span[0]; c < Math.min(span[1], columns.item.length); c++) if (!columns.place[c]) gone.push(c);
    for (let line = lines[0]; line < Math.min(lines[1], rows.item.length); line++) {
      const row = rows.place[line], item = rows.item[line];
      if (!row) {
        if (rows.count[line] === 1) for (let c = span[0]; c < Math.min(span[1], columns.item.length); c++) this.#removed(s, line, c, item, columns.item[c], locale, out);
        continue;
      }
      if (row > own.rows) continue;
      for (const c of gone) if (columns.count[c] === 1) this.#removed(s, line, c, item, columns.item[c], locale, out);
      for (let k = own.start[row]; k < own.start[row + 1]; k++) {
        const c = columns.lineAt[own.column[k]];
        if (c < span[0] || c >= span[1] || c === undefined) continue;
        const column = columns.item[c], look = this.#look(own.format[k]), key = cellKey(item, column);
        const cell: CellView = { line, column: c, text: "", align: "left", look: look.classes, who: own.who[k], whoFormat: own.whoFormat[k] };
        const formula = this.#result.formulaAt(own, k), value = formula ? this.#calculation.value(formula) : own.content[k];
        if (formula && (formulas || value === undefined)) {
          cell.text = `=${this.#result.text(formula)}`;
          cell.unknown = !formulas;
        } else if (value) Object.assign(cell, this.#show(value, own.format[k], locale));
        if (look.align && !(formula && formulas)) cell.align = look.align;
        const choice = merge.choiceFor(s, item, column);
        if (choice !== undefined) cell.choice = typeof choice === "object" ? "typed" : choice;
        else if (s.cellConflicts.has(key)) {
          const [, a, b] = this.#told(s, item, column, locale);
          cell.rivals = [a.value ?? a.text, b.value ?? b.text];
        }
        if (gaps.has(key) && !own.content[k]) cell.gap = true;
        if (notes.has(`${row}:${own.column[k]}`)) cell.note = true;
        if (cell.text || cell.look || cell.who || cell.whoFormat || cell.rivals || cell.choice || cell.gap || cell.note) out.push(cell);
      }
      // A cell to fill may not exist in any of the files.
      for (const key of gaps) {
        if (keyRow(key) !== item || this.#result.find(own, row, s.columns.place[keyColumn(key)]) >= 0) continue;
        out.push({ line, column: columns.lineOf[keyColumn(key)], text: "", align: "left", look: "", who: NOBODY, whoFormat: NOBODY, gap: true });
      }
    }
    return out;
  }
  /** A cell of a row or a column that is not in the result, as the base had it. */
  #removed(s: SheetMerge, line: number, column: number, row: number, item: number, locale: Locale, out: CellView[]) {
    if (!item) return;
    const [{ text, value }] = saidBy(this.#merge, s, row, item), [format] = this.#merge.formats(s, this.#merge.cell(s, row, item));
    const shown = value ? this.#show(value, format ?? 0, locale) : { text, align: "left" as const };
    if (shown.text) out.push({ line, column, ...shown, look: "", who: NOBODY, whoFormat: NOBODY, removed: true });
  }

  /** A constant as it would be typed, with all its digits. */
  #plain(value: number, locale: Locale): string {
    const { values } = this.#merge.context, data = values.data[value] ?? "";
    if (values.kinds[value] === NUMBER) return String(data).replace(".", WORDS[locale].decimal);
    return typeof data === "boolean" ? (data ? WORDS[locale].yes : WORDS[locale].no) : String(data);
  }

  // One cell ----------------------------------------------------------------------------------------

  #told(s: SheetMerge, row: number, column: number, locale: Locale): [Told, Told, Told] {
    const said = saidBy(this.#merge, s, row, column), formats = this.#merge.formats(s, this.#merge.cell(s, row, column));
    return said.map((x, v): Told => {
      const value = x.value ? this.#show(x.value, formats[v] ?? 0, locale).text : undefined, text = x.text.startsWith("=") ? x.text : this.#plain(x.value ?? 0, locale);
      return { address: x.at, text, value: value === text ? undefined : value };
    }) as [Told, Told, Told];
  }
  inspect(number: number, line: number, at: number, locale: Locale): Inspection {
    const { s, own, shape } = this.#sheet(number), merge = this.#merge;
    const row = shape.rows.item[line], column = shape.columns.item[at], r = shape.rows.place[line], c = shape.columns.place[at];
    const nothing: Told = { address: undefined, text: "", value: undefined };
    const places = (axis: SheetMerge["rows"], item: number): [number, number, number] => (item ? [axis.items.o[item], axis.items.a[item], axis.items.b[item]] : [0, 0, 0]);
    const out: Inspection = {
      address: r && c ? address(r, c) : "", id: `cell:${number}:${row}:${column}`, told: [nothing, nothing, nothing], result: nothing, who: NOBODY, whoFormat: NOBODY, facets: [[], []],
      row: { state: shape.rows.state[line], places: places(s.rows, row) }, column: { state: shape.columns.state[at], places: places(s.columns, column) },
      choice: undefined, note: undefined, gap: false, conflicts: [],
    };
    if (!row || !column) return out;
    const cell = merge.cell(s, row, column), key = cellKey(row, column);
    out.told = this.#told(s, row, column, locale);
    out.choice = merge.choiceFor(s, row, column);
    out.gap = merge.gaps.get(number)?.includes(key) ?? false;
    const formats = merge.formats(s, cell), facets = formats.map((f) => (f === undefined ? undefined : merge.context.formats.facets(f)));
    out.facets = [A, B].map((v) => (facets[O] && facets[v] ? facets[O].flatMap((f, i) => (f === facets[v]![i] ? [] : [i])) : [])) as Inspection["facets"];
    if (r && c) {
      out.who = cell.content;
      out.whoFormat = cell.format;
      out.note = merge.plan.sheets.get(s)?.notes.list.find((n) => n.row === r && n.column === c)?.text;
      const k = own ? this.#result.find(own, r, c) : -1;
      if (own && k >= 0) {
        const formula = this.#result.formulaAt(own, k), value = formula ? this.#calculation.value(formula) : own.content[k];
        const shown = value ? this.#show(value, own.format[k], locale).text : undefined;
        const text = formula ? `=${this.#result.text(formula)}` : this.#plain(value ?? 0, locale);
        out.result = { address: out.address, text, value: shown === text ? undefined : shown };
      } else out.result = { ...nothing, address: out.address };
    }
    const ids = [s.cellConflicts.get(key)?.id, s.rows.contested.get(row), s.columns.contested.get(column), s.formatConflicts.get(key)?.id];
    for (const conflict of merge.conflicts) {
      if (conflict.sheet !== number) continue;
      if (/^order-/.test(conflict.kind) && (conflict.kind === "order-rows" ? conflict.rows.includes(row) && shape.rows.state[line] & (MOVED_A | MOVED_B) : conflict.columns.includes(column))) ids.push(conflict.id);
      if (conflict.kind === "feature" && conflict.rows[0] === row && conflict.columns[0] === column) ids.push(conflict.id);
    }
    out.conflicts = ids.filter((id) => id !== undefined);
    return out;
  }

  async save(): Promise<Saved> {
    const merge = this.#merge, { bytes, kept, changed, added, removed, notices, computed, unknown } = await writeMerge(merge, new Result(merge));
    const named = notices.map((n) => ({ ...n, sheetName: n.sheet === undefined ? "" : (merge.sheets[n.sheet]?.name ?? "") }));
    return { bytes, kept: kept.length, changed, added, removed, notices: named, computed, unknown };
  }
}
