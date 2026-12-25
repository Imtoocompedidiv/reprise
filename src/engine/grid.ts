/** The cells of a sheet, read from the bytes of its <sheetData> in one pass, into arrays of numbers. */
import { WorkbookError } from "./errors.ts";
import { ABS_C1, ABS_C2, ABS_R1, ABS_R2, AREA, CELL, COLUMNS, type Formulas, lex, type Reference, ROWS, writeReference } from "./formula.ts";
import { address, MAX_COLUMN, MAX_ROW, readRange } from "./refs.ts";
import { fontKey } from "./styles.ts";
import { Ints, type Values } from "./values.ts";
import { decode, type Element, decodeString, parseElement, prefixOf, readTag, textOf, unescape } from "./xml.ts";

export const PLAIN = 0, ARRAY = 1, SHARED = 2, SHARED_MASTER = 3, DATA_TABLE = 4, SPILLED = 5;
/** Array formulas and data tables fill a block of cells that only moves as a whole. */
export const isBlock = (kind: number) => kind === ARRAY || kind === DATA_TABLE || kind === SPILLED;

export interface CellFormula {
  /** Number of the text in Formulas. For a shared formula, the text this cell would have on its own. */
  id: number;
  kind: number;
  /** Range of an array formula, a data table or a shared group. */
  range: string;
  group: number;
  /** Last value computed by the program that saved the file. */
  cached: number;
  /** Attributes that say how to compute it, as they were written. */
  manner: string;
}

export interface Grid {
  /** Last row that has a <row> element, and last row that holds something. */
  rows: number;
  used: number;
  /** Last column that holds something, and last column that has a cell, even an empty one with a format. */
  width: number;
  extent: number;
  /** Cells of row r: from start[r] to start[r + 1]. */
  start: Int32Array;
  column: Int32Array;
  style: Int32Array;
  /** Number in Values, or -(k + 1) for formulas[k]. */
  content: Int32Array;
  from: Int32Array;
  to: Int32Array;
  formulas: CellFormula[];
  /** Start tag of each row element, 0 where there is none. */
  rowFrom: Int32Array;
  rowTo: Int32Array;
  /** Attributes of the row other than its number, for the rows that have a height, a style or are hidden. */
  rowElements: Map<number, Element>;
}

const LT = 60, GT = 62, SLASH = 47, QUOTE = 34, APOSTROPHE = 39;
const corrupt = (detail: string) => new WorkbookError("xml", detail);

/** Copies a formula to another cell: references without "$" follow. */
export function offsetFormula(text: string, down: number, right: number, parsed = lex(text).references): string {
  if (!down && !right) return text;
  let out = "", at = 0;
  for (const r of parsed) {
    const moved = offsetReference(r, down, right);
    if (moved === undefined) continue;
    out += text.slice(at, r.body) + moved;
    at = r.to;
  }
  return out + text.slice(at);
}
function offsetReference(r: Reference, down: number, right: number): string | undefined {
  if (r.kind !== CELL && r.kind !== AREA && r.kind !== COLUMNS && r.kind !== ROWS) return undefined;
  // Like Excel, a shift past the edge of the sheet comes back on the other side.
  const row = (v: number, bit: number) => (r.abs & bit || !v ? v : ((v + down - 1 + MAX_ROW) % MAX_ROW) + 1);
  const column = (v: number, bit: number) => (r.abs & bit || !v ? v : ((v + right - 1 + MAX_COLUMN) % MAX_COLUMN) + 1);
  return writeReference(r.kind, r.abs, row(r.r1, ABS_R1), column(r.c1, ABS_C1), row(r.r2, ABS_R2), column(r.c2, ABS_C2));
}

const POWERS = Array.from({ length: 23 }, (_, n) => 10 ** n);
/** Reads a plain decimal without building a string. Exact, because both operands of the division are. */
function readNumber(bytes: Uint8Array, from: number, to: number): number {
  let at = from, value = 0, digits = 0, point = -1;
  const negative = bytes[at] === 45;
  if (negative) at++;
  if (at === to) return NaN;
  for (; at < to; at++) {
    const d = bytes[at] - 48;
    if (d >= 0 && d < 10) {
      value = value * 10 + d;
      if (value > 0) digits++;
      if (digits > 15) return Number(decode(bytes, from, to));
    } else if (bytes[at] === 46 && point < 0) point = at;
    else return Number(decode(bytes, from, to));
  }
  const decimals = point < 0 ? 0 : to - point - 1;
  if (decimals > 22) return Number(decode(bytes, from, to));
  if (decimals) value /= POWERS[decimals];
  return negative ? -value || 0 : value;
}

export function readGrid(bytes: Uint8Array, open: number, close: number, shared: Int32Array, values: Values, formulas: Formulas): Grid {
  const start = new Ints(), rowFrom = new Ints(), rowTo = new Ints();
  const column = new Ints(), style = new Ints(), content = new Ints(), from = new Ints(), to = new Ints();
  const list: CellFormula[] = [];
  const rowElements = new Map<number, Element>();
  const masters = new Map<number, { row: number; column: number; text: string; references: Reference[] }>();
  let row = 0, used = 0, width = 0, extent = 0;
  start.push(0);
  rowFrom.push(0);
  rowTo.push(0);

  const fillTo = (r: number) => {
    while (start.length <= r) {
      start.push(column.length);
      rowFrom.push(0);
      rowTo.push(0);
    }
  };

  let at = open;
  while (at < close) {
    at = bytes.indexOf(LT, at);
    if (at < 0 || at >= close) break;
    if (bytes[at + 1] === SLASH || bytes[at + 1] === 33 || bytes[at + 1] === 63) {
      at = bytes.indexOf(GT, at) + 1;
      continue;
    }
    const tag = readTag(bytes, at);
    if (tag.local !== "row") {
      at = parseElement(bytes, at).to;
      continue;
    }
    const r = tag.attributes.find((a) => a.name === "r");
    const next = r ? Number(r.value) : row + 1;
    if (!(next > row && next <= MAX_ROW)) throw corrupt(`row ${r?.value} after row ${row}`);
    fillTo(next);
    row = next;
    rowFrom.data[row] = at;
    if (tag.attributes.some((a) => a.name !== "r" && a.name !== "spans" && !a.name.includes(":"))) rowElements.set(row, tag);
    if (tag.to >= 0) {
      at = rowTo.data[row] = tag.to;
    } else {
      at = cells(tag.open);
      rowTo.data[row] = at;
    }
  }
  fillTo(row + 1);

  /** Reads the cells of the current row and returns the position after </row>. */
  function cells(position: number): number {
    let at = position, last = 0;
    for (;;) {
      at = bytes.indexOf(LT, at);
      if (at < 0 || at >= close) throw corrupt(`row ${row} is never closed`);
      const next = bytes[at + 1];
      if (next === SLASH) return bytes.indexOf(GT, at) + 1;
      if (next === 33 || next === 63) {
        at = bytes.indexOf(GT, at) + 1;
        continue;
      }
      const begin = at++;
      let letter = bytes[at++];
      // Skips a namespace prefix, as in <x:c>.
      for (let k = at; bytes[k] !== GT && bytes[k] !== 32 && bytes[k] !== SLASH; k++)
        if (bytes[k] === 58) {
          letter = bytes[k + 1];
          at = k + 2;
        }
      if (letter !== 99 || (bytes[at] !== 32 && bytes[at] !== GT && bytes[at] !== SLASH && bytes[at] !== 10 && bytes[at] !== 13)) {
        at = parseElement(bytes, begin).to;
        continue;
      }
      let place = last + 1, s = 0, type = 0;
      for (;;) {
        let byte = bytes[at];
        while (byte === 32 || byte === 10 || byte === 13 || byte === 9) byte = bytes[++at];
        if (byte === GT || byte === SLASH) break;
        const name = at;
        while (bytes[at] !== 61 && at < close) at++;
        const length = at - name;
        do at++;
        while (bytes[at] !== QUOTE && bytes[at] !== APOSTROPHE && at < close);
        const quote = bytes[at], value = ++at;
        while (bytes[at] !== quote) if (++at >= close) throw corrupt("unterminated attribute");
        if (length === 1) {
          if (byte === 114) {
            place = 0;
            let k = value;
            while (bytes[k] >= 65) place = place * 26 + (bytes[k++] & 31);
            let line = 0;
            while (k < at) line = line * 10 + bytes[k++] - 48;
            if (line !== row) throw corrupt(`cell ${decode(bytes, value, at)} in row ${row}`);
          } else if (byte === 115) {
            for (let k = value; k < at; k++) s = s * 10 + bytes[k] - 48;
          } else if (byte === 116) type = at - value === 1 ? bytes[value] : bytes[value] === 105 ? 1 /* inlineStr */ : bytes[value] === 115 ? 2 /* str */ : 0;
        }
        at++;
      }
      if (!(place > last && place <= MAX_COLUMN)) throw corrupt(`cell ${address(row, place)} is out of order`);
      last = place;
      let formula: Element | undefined, holds = 0;
      if (bytes[at] === SLASH) at += 2;
      else {
        at++;
        for (;;) {
          at = bytes.indexOf(LT, at);
          if (at < 0 || at >= close) throw corrupt(`cell ${address(row, place)} is never closed`);
          if (bytes[at + 1] === SLASH) {
            at = bytes.indexOf(GT, at) + 1;
            break;
          }
          const inner = parseElement(bytes, at);
          if (inner.local === "v") holds = value(inner, type);
          else if (inner.local === "is") holds = readText(bytes, inner, values);
          else if (inner.local === "f") formula = inner;
          at = inner.to;
        }
      }
      if (formula) holds = keep(formula, place, holds);
      if (holds) {
        used = row;
        if (place > width) width = place;
      }
      if (place > extent) extent = place;
      column.push(place);
      style.push(s);
      content.push(holds);
      from.push(begin);
      to.push(at);
    }
  }

  function value(element: Element, type: number): number {
    const { open: a, close: b } = element;
    if (a === b) return type === 2 ? values.text("") : 0;
    switch (type) {
      case 115: { // s
        const index = readNumber(bytes, a, b);
        if (!(index >= 0 && index < shared.length)) throw corrupt(`shared string ${index}`);
        return shared[index];
      }
      case 98: return values.boolean(bytes[a] === 49 || bytes[a] === 116); // b
      case 101: return values.error(unescape(decode(bytes, a, b))); // e
      case 2: return values.text(decodeString(textOf(bytes, element)));
      case 100: return values.text(decode(bytes, a, b)); // d, an ISO date
    }
    const n = readNumber(bytes, a, b);
    return Number.isNaN(n) ? values.text(textOf(bytes, element)) : values.number(n);
  }

  function keep(element: Element, place: number, cached: number): number {
    let text = textOf(bytes, element);
    const get = (name: string) => element.attributes.find((a) => a.name === name)?.value;
    const type = get("t");
    let kind = PLAIN, range = "", group = -1;
    if (type === "shared") {
      group = Number(get("si"));
      kind = text ? SHARED_MASTER : SHARED;
      range = get("ref") ?? "";
      if (text) masters.set(group, { row, column: place, text, references: lex(text).references });
      else {
        const master = masters.get(group);
        if (!master) return cached;
        text = offsetFormula(master.text, row - master.row, place - master.column, master.references);
      }
    } else if (type === "array" || type === "dataTable") {
      kind = type === "array" ? ARRAY : DATA_TABLE;
      range = get("ref") ?? "";
    } else if (!text) return cached;
    let manner = "";
    for (const { name, value } of element.attributes) if (name === "ca" || name === "aca" || name === "bx") manner += ` ${name}="${value}"`;
    return -list.push({ id: formulas.add(text), kind, range, group, cached, manner });
  }

  const grid: Grid = {
    rows: row, used, width, extent, start: start.done(), column: column.done(), style: style.done(), content: content.done(),
    from: from.done(), to: to.done(), formulas: list, rowFrom: rowFrom.done(), rowTo: rowTo.done(), rowElements,
  };
  spill(grid);
  return grid;
}

/**
 * The cells that an array formula fills hold nothing but its last results. They are not values that
 * somebody typed, so they are read as parts of the formula.
 */
function spill(grid: Grid) {
  for (const f of grid.formulas.slice()) {
    if (f.kind !== ARRAY && f.kind !== DATA_TABLE) continue;
    const area = readRange(f.range);
    if (!area || (area.r1 === area.r2 && area.c1 === area.c2)) continue;
    for (let r = area.r1; r <= Math.min(area.r2, grid.rows); r++)
      for (let c = area.c1; c <= area.c2; c++) {
        const k = findCell(grid, r, c);
        if (k >= 0 && grid.content[k] >= 0) grid.content[k] = -grid.formulas.push({ ...f, kind: SPILLED, cached: grid.content[k] });
      }
  }
}

/** Text of a string item or an inline string, with the formats of its runs. */
export function readText(bytes: Uint8Array, item: Element, values: Values): number {
  let text = "", runs = "", last = "";
  for (const part of item.children) {
    if (part.local === "t") text += decodeString(textOf(bytes, part));
    else if (part.local === "r") {
      const font = part.children.find((c) => c.local === "rPr"), key = font ? fontKey(font) : "";
      if (key !== last) runs += `${text.length}:${(last = key)}\n`;
      for (const t of part.children) if (t.local === "t") text += decodeString(textOf(bytes, t));
    }
  }
  const markup = { bytes, from: item.open, to: item.close, prefix: prefixOf(item) };
  if (runs) return values.rich(text, runs, markup);
  const id = values.text(text);
  // The reading guide of a Japanese text goes with it, and does not make another text of it.
  if (item.children.some((c) => c.local === "rPh")) values.markup.set(id, markup);
  return id;
}

/** Index of the cell in a grid, or -1. */
export function findCell(grid: Grid, row: number, column: number): number {
  if (row < 1 || row > grid.rows) return -1;
  let low = grid.start[row], high = grid.start[row + 1] - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const c = grid.column[middle];
    if (c === column) return middle;
    if (c < column) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}
