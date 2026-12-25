/** Heights, widths, visibility and formats of whole rows and columns, merged attribute by attribute. */
import { A, B, type Merge, O, type SheetMerge } from "./merge.ts";
import { MAX_COLUMN } from "./refs.ts";
import type { Workbook } from "./workbook.ts";
import { attribute, type Element, flag } from "./xml.ts";

export type Attributes = Map<string, string>;
/**
 * Three-way merge of the attributes of a row or a column. Sizes are not worth a question: when both sides
 * changed one, the larger wins, and what one side shows is shown.
 */
export function mergeAttributes(o: Attributes | undefined, a: Attributes | undefined, b: Attributes | undefined): Attributes {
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
export const sameAttributes = (x: Attributes, y: Attributes) => x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);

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
/** What each version says of a row of the result, then what the merge keeps. */
export function rowVersions(merge: Merge, s: SheetMerge, item: number): { read: (Attributes | undefined)[]; merged: Attributes } {
  const { o, a, b } = s.rows.items, places = [o[item], a[item], b[item]];
  const read = [O, A, B].map((v) => (s.sheets[v] && places[v] ? readRow(merge.books[merge.homeOf(s, v)], s.sheets[v]!.grid.rowElements.get(places[v])) : undefined));
  return { read, merged: mergeAttributes(read[O], read[A], read[B]) };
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
/** Columns of a version, by their place there. */
export function columnsOf(merge: Merge, s: SheetMerge, v: number): { attributes: (Attributes | undefined)[]; elements: (Element | undefined)[] } | undefined {
  const own = s.sheets[v];
  if (!own) return undefined;
  const attributes: (Attributes | undefined)[] = Array(MAX_COLUMN + 1), elements: (Element | undefined)[] = Array(MAX_COLUMN + 1);
  for (const e of own.elements.find((x) => x.local === "cols")?.children ?? []) {
    const read = readColumn(merge.books[merge.homeOf(s, v)], e);
    for (let c = Number(attribute(e, "min")); c <= Math.min(MAX_COLUMN, Number(attribute(e, "max"))); c++) [attributes[c], elements[c]] = [read, e];
  }
  return { attributes, elements };
}
