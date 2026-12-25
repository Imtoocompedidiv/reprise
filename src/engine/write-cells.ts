/**
 * Writes the rows, cells and columns of a sheet of the result into the part of the workbook that carries it.
 * A cell that says what it said, where it was, leaves with its own bytes.
 */
import type { Calculation } from "./calculate.ts";
import { ARRAY, DATA_TABLE, isBlock, offsetFormula, SHARED, SHARED_MASTER, SPILLED } from "./grid.ts";
import { A, B, type Merge, O } from "./merge.ts";
import { address, MAX_COLUMN, type Range, readRange, writeArea } from "./refs.ts";
import type { Result, ResultFormula, ResultSheet } from "./result.ts";
import { moveCell } from "./rewrite.ts";
import type { StyleWriter } from "./styles.ts";
import { BOOLEAN, ERROR, NUMBER } from "./values.ts";
import type { Sheet, Workbook } from "./workbook.ts";
import { attribute, concat, type Edits, type Element, encode, escapeAttribute, escapeText, flag, parseElement, readTag } from "./xml.ts";

/** Prefix that a part gives to the elements of the spreadsheet namespace, with its colon. */
export const prefixOf = (root: Element) => root.name.slice(0, root.name.length - root.local.length);

/** The table of texts of the workbook being written. Texts it lacks are added at its end. */
export class Strings {
  readonly #merge: Merge;
  readonly #book: Workbook;
  readonly #index = new Map<number, number>();
  readonly #added: (string | Uint8Array)[] = [];
  #uses = 0;

  constructor(merge: Merge, book: Workbook) {
    this.#merge = merge;
    this.#book = book;
    const content = book.shared?.content ?? [];
    for (let i = content.length - 1; i >= 0; i--) this.#index.set(content[i], i);
  }
  /** Markup of the value of a cell that holds a text, and its type. */
  cell(content: number, prefix: string): { type: string; markup: string } {
    const text = this.#merge.context.values.data[content] as string;
    const { shared } = this.#book;
    if (!shared) return { type: "inlineStr", markup: `<${prefix}is>${this.#plain(text, prefix)}</${prefix}is>` };
    let index = this.#index.get(content);
    if (index === undefined) {
      index = shared.content.length + this.#added.length;
      this.#index.set(content, index);
      const own = prefixOf(shared.root);
      this.#added.push(this.#original(content, own) ?? `<${own}si>${this.#plain(text, own)}</${own}si>`);
    }
    this.#uses++;
    return { type: "s", markup: `<${prefix}v>${index}</${prefix}v>` };
  }
  #plain(text: string, prefix: string) {
    // Characters that XML refuses are written the way Excel does.
    const safe = text.replace(/_x[0-9A-F]{4}_/g, "_x005F$&").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`);
    return `<${prefix}t${/^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : ""}>${escapeText(safe)}</${prefix}t>`;
  }
  /** A text with formats of its own is copied from the table of the workbook where it was read. */
  #original(content: number, prefix: string): Uint8Array | undefined {
    if (!this.#merge.context.values.isRich(content)) return undefined;
    for (const { shared } of this.#merge.books) {
      const i = shared?.content.indexOf(content) ?? -1;
      if (i >= 0 && prefixOf(shared!.root) === prefix) return shared!.bytes.subarray(shared!.from[i], shared!.to[i]);
    }
    return undefined;
  }
  write(edits: Edits) {
    const root = this.#book.shared!.root;
    if (!this.#added.length) return;
    const all = concat(this.#added.map((item) => (typeof item === "string" ? encode(item) : item)));
    if (root.to >= 0) edits.append(root, new TextDecoder().decode(all));
    else edits.replace(root.close, root.close, all);
    const count = attribute(root, "count");
    if (count) edits.set(root, "count", String(Number(count) + this.#uses));
    if (attribute(root, "uniqueCount")) edits.set(root, "uniqueCount", String(this.#book.shared!.content.length + this.#added.length));
  }
  get touched() {
    return this.#added.length > 0;
  }
}

/** Bytes being written: spans of the original and new text. */
class Output {
  readonly #source: Uint8Array;
  #data: Uint8Array;
  #length = 0;
  #from = 0;
  #to = 0;
  constructor(source: Uint8Array, room: number) {
    this.#source = source;
    this.#data = new Uint8Array(room + 1024);
  }
  #reserve(more: number) {
    if (this.#length + more <= this.#data.length) return;
    const data = new Uint8Array(Math.max(this.#data.length * 2, this.#length + more));
    data.set(this.#data.subarray(0, this.#length));
    this.#data = data;
  }
  #flush() {
    const size = this.#to - this.#from;
    if (!size) return;
    this.#reserve(size);
    if (size < 40) for (let i = 0; i < size; i++) this.#data[this.#length + i] = this.#source[this.#from + i];
    else this.#data.set(this.#source.subarray(this.#from, this.#to), this.#length);
    this.#length += size;
    this.#from = this.#to = 0;
  }
  /** Copies a span of the original. Neighbouring spans are copied together. */
  copy(from: number, to: number) {
    if (from !== this.#to || this.#from === this.#to) {
      this.#flush();
      this.#from = from;
    }
    this.#to = to;
  }
  text(text: string) {
    this.#flush();
    this.#reserve(text.length * 3);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code > 127) {
        const rest = encode(text.slice(i));
        this.#data.set(rest, this.#length);
        this.#length += rest.length;
        return;
      }
      this.#data[this.#length++] = code;
    }
  }
  done(): Uint8Array {
    this.#flush();
    return this.#data.subarray(0, this.#length);
  }
}

export interface SheetTarget {
  merge: Merge;
  result: Result;
  calculation: Calculation;
  sheet: ResultSheet;
  /** Side whose part carries the sheet. It is A's, unless A does not have the sheet: the part is then foreign. */
  version: 1 | 2;
  foreign: boolean;
  styles: StyleWriter;
  strings: Strings;
}

/** Decides which shared formulas can stay shared: those that still are a copy of the first one. */
function shareAgain({ result, sheet, version }: SheetTarget, own: Sheet) {
  const groups = new Map<number, { master?: ResultFormula; members: { f: ResultFormula; k: number }[] }>();
  const { grid } = own;
  for (const f of sheet.formulas) {
    const k = f.at[version], c = k < 0 ? 0 : grid.content[k];
    if (c >= 0) continue;
    const formula = grid.formulas[-c - 1];
    if (formula.kind !== SHARED && formula.kind !== SHARED_MASTER) continue;
    let group = groups.get(formula.group);
    if (!group) groups.set(formula.group, (group = { members: [] }));
    if (formula.kind === SHARED_MASTER) group.master = f;
    group.members.push({ f, k });
  }
  /** For the formulas that stay shared: the range to state on the first one, "" on the others. */
  const shared = new Map<ResultFormula, string>();
  for (const { master, members } of groups.values()) {
    if (!master) continue;
    const text = result.text(master), hull: Range = { r1: master.row, r2: master.row, c1: master.column, c2: master.column };
    let alone = true;
    for (const { f } of members) {
      if (f === master) continue;
      const after = f.row > master.row || (f.row === master.row && f.column > master.column);
      if (!after || result.text(f) !== offsetFormula(text, f.row - master.row, f.column - master.column)) continue;
      shared.set(f, "");
      alone = false;
      hull.r2 = Math.max(hull.r2, f.row);
      hull.c1 = Math.min(hull.c1, f.column);
      hull.c2 = Math.max(hull.c2, f.column);
    }
    // The range may be larger than what uses it. It stays as it is where nothing moved.
    const stated = grid.formulas[-grid.content[master.at[version]] - 1].range, before = readRange(stated);
    const still = before && before.r1 <= master.row && before.c1 <= hull.c1 && before.r2 >= hull.r2 && before.c2 >= hull.c2 && members.every(({ f, k }) => grid.column[k] === f.column && k >= grid.start[f.row] && k < grid.start[f.row + 1]);
    if (still || !alone) shared.set(master, still ? stated : writeArea(hull));
  }
  return shared;
}

/** Writes the content of <sheetData>, or returns undefined when nothing in it changes. */
export function writeData(target: SheetTarget): { bytes: Uint8Array; formulasMoved: boolean } | undefined {
  const { merge, result, calculation, sheet, version, foreign, styles, strings } = target;
  const own = sheet.merge.sheets[version]!, { bytes, grid } = own;
  const { values, formulas } = merge.context;
  const source = merge.books[version];
  const p = prefixOf(own.root);
  const mine = version === A ? sheet.inA : sheet.inB;
  const shared = shareAgain(target, own);
  const out = new Output(bytes, own.data.close - own.data.open);
  const { items: rows } = sheet.merge.rows;
  const placeOf = version === A ? rows.a : rows.b;
  let touched = false, formulasMoved = false;

  const styleOf = (k: number, inCarrier: number): string => {
    if (!foreign && inCarrier >= 0 && source.styles.format(grid.style[inCarrier]) === sheet.format[k]) return grid.style[inCarrier] ? ` s="${grid.style[inCarrier]}"` : "";
    const index = styles.index(sheet.format[k]);
    return index ? ` s="${index}"` : "";
  };
  const valueMarkup = (id: number): { type: string; markup: string } => {
    const data = values.data[id];
    switch (values.kinds[id]) {
      case NUMBER: return { type: "", markup: `<${p}v>${data}</${p}v>` };
      case BOOLEAN: return { type: "b", markup: `<${p}v>${data ? 1 : 0}</${p}v>` };
      case ERROR: return { type: "e", markup: `<${p}v>${escapeText(String(data))}</${p}v>` };
      default: return { type: "str", markup: `<${p}v>${escapeText(String(data ?? ""))}</${p}v>` };
    }
  };

  /** Whether a cell can leave with the bytes it had, apart from its address. */
  const isRaw = (k: number, inCarrier: number): boolean => {
    if (foreign || inCarrier < 0 || source.styles.format(grid.style[inCarrier]) !== sheet.format[k]) return false;
    const c = sheet.content[k], before = grid.content[inCarrier];
    if (c >= 0 || before >= 0) return c === before;
    const f = sheet.formulas[-c - 1], g = grid.formulas[-before - 1];
    if (g.kind !== f.kind || (g.cached && calculation.value(f) !== g.cached)) return false;
    if (f.kind === SPILLED) return true;
    if (g.kind === SHARED) return shared.get(f) === "";
    if (result.text(f) !== formulas.texts[g.id]) return false;
    if (g.kind === SHARED_MASTER) return shared.get(f) === g.range.replaceAll("$", "");
    return !isBlock(f.kind) || (!!f.range && writeArea(f.range) === g.range.replaceAll("$", ""));
  };
  const formulaMarkup = (f: ResultFormula, inCarrier: number): string => {
    if (f.kind === SPILLED) return "";
    const text = escapeText(result.text(f));
    if (isBlock(f.kind) && f.version >= 0) {
      const from = sheet.merge.sheets[f.version]!, cell = parseElement(from.bytes, from.grid.from[f.at[f.version]]);
      const element = cell.children.find((c) => c.local === "f")!;
      const route = merge.transports[merge.homeOf(sheet.merge, f.version)].route(from.name)!;
      const attributes = element.attributes.map(({ name, value }) => {
        const moved = name === "ref" ? writeArea(f.range ?? { r1: f.row, r2: f.row, c1: f.column, c2: f.column }) : name === "r1" || name === "r2" ? moveCell(route, value) : value;
        return ` ${name}="${escapeAttribute(moved)}"`;
      });
      return `<${p}f${attributes.join("")}>${f.kind === DATA_TABLE ? "" : text}</${p}f>`;
    }
    const range = shared.get(f), g = inCarrier >= 0 ? grid.formulas[-grid.content[inCarrier] - 1] : undefined;
    const from = f.version >= 0 ? sheet.merge.sheets[f.version]!.grid : undefined;
    const manner = from?.formulas[-from.content[f.at[f.version]] - 1]?.manner ?? "";
    if (range === undefined || !g) return `<${p}f${manner}>${text}</${p}f>`;
    return range ? `<${p}f t="shared"${manner} ref="${range}" si="${g.group}">${text}</${p}f>` : `<${p}f t="shared"${manner} si="${g.group}"/>`;
  };
  /** Attributes of a cell that point to a table of the workbook, such as those of a dynamic array. */
  const metadata = (f: ResultFormula | undefined, inCarrier: number): string => {
    if (!f || f.kind !== ARRAY || f.version < 0) return "";
    const from = sheet.merge.sheets[f.version]!, tag = readTag(from.bytes, from.grid.from[f.at[f.version]]), cm = attribute(tag, "cm");
    return cm && (inCarrier >= 0 || sameMetadata(merge, f.version)) ? ` cm="${cm}"` : "";
  };

  for (let row = 1; row <= sheet.rows; row++) {
    const item = sheet.merge.rows.order[row - 1], before = placeOf[item];
    const has = before > 0 && before <= grid.rows && grid.rowFrom[before] > 0;
    const first = sheet.start[row], last = sheet.start[row + 1];
    const attributes = rowAttributes(target, item);
    const inPlace = has && before === row && attributes === undefined && last - first === grid.start[row + 1] - grid.start[row];
    let raw = inPlace;
    for (let k = first; raw && k < last; k++) {
      const c = mine[k];
      raw = c >= 0 && grid.column[c] === sheet.column[k] && isRaw(k, c);
    }
    if (raw) {
      out.copy(grid.rowFrom[row], grid.rowTo[row]);
      continue;
    }
    const tag = has ? readTag(bytes, grid.rowFrom[before]) : undefined;
    const kept = attributes ?? (tag?.attributes ?? []).filter((x) => x.name !== "r" && x.name !== "spans").map((x) => ` ${x.name}="${escapeAttribute(x.value)}"`).join("");
    if (first === last && !kept) {
      if (has && before !== row) touched = true;
      continue;
    }
    touched = true;
    out.text(`<${p}row r="${row}"${kept}${first === last ? "/>" : ">"}`);
    if (first === last) continue;
    for (let k = first; k < last; k++) {
      const c = mine[k], column = sheet.column[k];
      if (isRaw(k, c)) {
        const from = grid.from[c], to = grid.to[c];
        if (sheet.content[k] < 0 && (before !== row || grid.column[c] !== column)) formulasMoved = true;
        const at = before === row && grid.column[c] === column && hasAddress(bytes, from) ? undefined : readTag(bytes, from);
        if (!at) out.copy(from, to);
        else {
          const r = at.attributes.find((x) => x.name === "r");
          if (r) {
            out.copy(from, r.from);
            out.text(address(row, column));
            out.copy(r.to, to);
          } else {
            out.copy(from, from + 1 + at.name.length);
            out.text(` r="${address(row, column)}"`);
            out.copy(from + 1 + at.name.length, to);
          }
        }
        continue;
      }
      const f = result.formulaAt(sheet, k), style = styleOf(k, c), start = `<${p}c r="${address(row, column)}"${style}`;
      const had = c >= 0 && grid.content[c] < 0;
      if (had !== !!f || (f && (before !== row || grid.column[c] !== column))) formulasMoved = true;
      if (f) {
        const value = calculation.value(f), v = value === undefined ? { type: "", markup: "" } : valueMarkup(value);
        out.text(`${start}${v.type ? ` t="${v.type}"` : ""}${metadata(f, c)}>${formulaMarkup(f, c)}${v.markup}</${p}c>`);
      } else if (!sheet.content[k]) out.text(`${start}/>`);
      else {
        const id = sheet.content[k], v = values.kinds[id] === NUMBER || values.kinds[id] === BOOLEAN || values.kinds[id] === ERROR ? valueMarkup(id) : strings.cell(id, p);
        out.text(`${start}${v.type ? ` t="${v.type}"` : ""}>${v.markup}</${p}c>`);
      }
    }
    out.text(`</${p}row>`);
  }
  // A row that is gone leaves no trace in the loop above.
  const { of, place } = sheet.merge.rows;
  const gone = grid.rowFrom.some((from, r) => from > 0 && !place[of[version][r]]);
  return touched || gone ? { bytes: out.done(), formulasMoved: formulasMoved || gone } : undefined;
}
/** Whether a cell states its address, which the format does not require. */
function hasAddress(bytes: Uint8Array, from: number): boolean {
  for (let i = from + 2; bytes[i] !== 62; i++) if (bytes[i] === 114 && bytes[i + 1] === 61 && bytes[i - 1] === 32) return true;
  return false;
}
function sameMetadata(merge: Merge, version: number): boolean {
  const part = (v: number) => {
    const { package: pack, path } = merge.books[v], relation = pack.relations(path).find((r) => r.type === "sheetMetadata");
    return relation && pack.has(relation.target) ? pack.entries.get(relation.target) : undefined;
  };
  const x = part(A), y = part(version);
  return !!x && !!y && x.crc === y.crc && x.size === y.size;
}

// Attributes of rows and columns -----------------------------------------------------------------------

type Attributes = Map<string, string>;
/**
 * Three-way merge of the attributes of a row or a column. Sizes are not worth a question: when both sides
 * changed one, the larger wins, and what one side shows is shown.
 */
function mergeAttributes(o: Attributes | undefined, a: Attributes | undefined, b: Attributes | undefined): Attributes {
  if (!a || !b) return a ?? b ?? o ?? new Map();
  const out: Attributes = new Map(), base = o ?? new Map<string, string>();
  for (const name of new Set([...base.keys(), ...a.keys(), ...b.keys()])) {
    const [x, y, z] = [base.get(name), a.get(name), b.get(name)];
    let value = y === z || z === x ? y : y === x ? z : undefined;
    if (y !== z && y !== x && z !== x) {
      if (name === "hidden") value = undefined;
      else if (name === "style" || name === "s") value = x;
      else value = [y, z].filter((v) => v !== undefined).sort((p, q) => Number(q) - Number(p))[0];
    }
    if (value !== undefined) out.set(name, value);
  }
  return out;
}
const sameAttributes = (x: Attributes, y: Attributes) => x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);

/** Reads the attributes of a row. Its style is replaced by the number of the format it stands for. */
function readRow(book: Workbook, element: Element | undefined): Attributes {
  const out: Attributes = new Map();
  if (!element) return out;
  const custom = flag(element, "customHeight"), styled = flag(element, "customFormat");
  for (const { name, value } of element.attributes) {
    if (name === "r" || name === "spans" || name.includes(":")) continue;
    // A height that nobody set is computed again by the program that opens the file.
    if (name === "ht" && !custom) continue;
    if (name === "s" ? !styled : value === "0" || value === "false") continue;
    out.set(name, name === "s" ? String(book.styles.format(Number(value))) : value === "true" ? "1" : value);
  }
  return out;
}
/** Attributes to write on a row, or undefined when those it carries are right. */
function rowAttributes({ merge, sheet, version, foreign, styles }: SheetTarget, item: number): string | undefined {
  const s = sheet.merge, { o, a, b } = s.rows.items, places = [o[item], a[item], b[item]];
  const read = [O, A, B].map((v) => (s.sheets[v] && places[v] ? readRow(merge.books[merge.homeOf(s, v)], s.sheets[v]!.grid.rowElements.get(places[v])) : undefined));
  const own = read[version];
  const merged = mergeAttributes(read[O], read[A], read[B]);
  if (own && !foreign && sameAttributes(own, merged)) return undefined;
  return writeAttributes(merged, "s", styles);
}
function writeAttributes(attributes: Attributes, style: string, styles: StyleWriter): string {
  return [...attributes].map(([name, value]) => ` ${name}="${escapeAttribute(name === style ? String(styles.index(Number(value))) : value)}"`).join("");
}

function readColumn(book: Workbook, element: Element | undefined): Attributes | undefined {
  if (!element) return undefined;
  const out: Attributes = new Map();
  for (const { name, value } of element.attributes) {
    if (name === "min" || name === "max" || name.includes(":") || ((value === "0" || value === "false") && name !== "width" && name !== "style")) continue;
    if (name === "style") {
      const format = book.styles.format(Number(value));
      if (format !== book.styles.format(0)) out.set(name, String(format));
    } else out.set(name, name === "width" ? String(Number(Number(value).toFixed(3))) : value === "true" ? "1" : value);
  }
  return out;
}
/** Writes <cols>, or returns undefined when nothing in it changes. */
export function writeColumns({ merge, sheet, version, foreign, styles }: SheetTarget): string | undefined {
  const s = sheet.merge, p = prefixOf(s.sheets[version]!.root);
  const versions = [O, A, B].map((v) => {
    const own = s.sheets[v];
    if (!own) return undefined;
    const elements: (Attributes | undefined)[] = Array(MAX_COLUMN + 1), raw: (Element | undefined)[] = Array(MAX_COLUMN + 1);
    for (const e of own.elements.find((x) => x.local === "cols")?.children ?? []) {
      const attributes = readColumn(merge.books[merge.homeOf(s, v)], e);
      for (let c = Number(attribute(e, "min")); c <= Math.min(MAX_COLUMN, Number(attribute(e, "max"))); c++) [elements[c], raw[c]] = [attributes, e];
    }
    return { elements, raw, map: s.columns.maps[v] };
  });
  const own = versions[version]!, nothing: Attributes = new Map();
  let same = !foreign, markup = "", run = { from: 1, text: "" };
  const close = (to: number) => {
    if (run.text) markup += `<${p}col min="${run.from}" max="${to}"${run.text}/>`;
  };
  const texts = new Map<string, string>();
  for (let c = 1; c <= MAX_COLUMN; c++) {
    const [o, a, b] = versions.map((v) => {
      const place = v?.map.back(c);
      return place ? (v!.elements[place] ?? nothing) : undefined;
    });
    const mine = own.map.back(c);
    let text: string;
    if ((a === b || !a || !b || b === o) && (version === A ? a : b) === (a ?? b ?? o) && !foreign && mine) {
      // Nothing to merge: the carrier's own words are kept.
      text = (own.raw[mine]?.attributes ?? []).filter((x) => x.name !== "min" && x.name !== "max").map((x) => ` ${x.name}="${escapeAttribute(x.value)}"`).join("");
      if (mine !== c && text) same = false;
    } else {
      const merged = mergeAttributes(o, a, b), key = [...merged].join("|");
      let written = texts.get(key);
      if (written === undefined) texts.set(key, (written = merged.size ? writeAttributes(merged, "style", styles) : ""));
      text = written;
      if (!mine ? merged.size : !sameAttributes(own.elements[mine] ?? nothing, merged)) same = false;
      else if (!foreign && mine) text = (own.raw[mine]?.attributes ?? []).filter((x) => x.name !== "min" && x.name !== "max").map((x) => ` ${x.name}="${escapeAttribute(x.value)}"`).join("");
    }
    if (text !== run.text) {
      close(c - 1);
      run = { from: c, text };
    }
  }
  close(MAX_COLUMN);
  // Columns that carried something and are gone.
  const lost = own.raw.some((e, c) => e && !s.columns.maps[version].at(c));
  if (same && !lost) return undefined;
  return markup ? `<${p}cols>${markup}</${p}cols>` : "";
}
