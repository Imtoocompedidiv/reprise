/**
 * Everything in a sheet, outside its cells, that says where something is: merged cells, validations,
 * conditional formats, links, filters, frozen panes, page breaks. When rows and columns move, these
 * places are rewritten in the bytes of the part, and nothing around them.
 */
import type { Formulas } from "./formula.ts";
import { offsetFormula } from "./grid.ts";
import { MAX_COLUMN, MAX_ROW, type Range, readRange, writeArea } from "./refs.ts";
import type { SheetRoute, Transport } from "./transport.ts";
import { attribute, childrenOf, type Edits, type Element, textOf } from "./xml.ts";

export interface Route extends SheetRoute {
  transport: Transport;
  formulas: Formulas;
}

export function moveRange(route: SheetRoute, range: Range): Range | undefined {
  if (!route.rows.span(range.r1, range.r2) || !route.columns.span(range.c1, range.c2)) return undefined;
  return { r1: route.rows.low, r2: route.rows.high, c1: route.columns.low, c2: route.columns.high };
}
export const readRanges = (text: string) => text.trim().split(/\s+/).map(readRange).filter((r) => r !== undefined);
/** Moves a list of ranges. Items taken elsewhere stay in the list, wherever they went. */
export function moveRanges(route: SheetRoute, ranges: Range[]): Range[] {
  return ranges.flatMap((r) => {
    const rows = route.rows.runs(r.r1, r.r2), columns = route.columns.runs(r.c1, r.c2);
    return rows.flatMap(([r1, r2]) => columns.map(([c1, c2]) => ({ r1, r2, c1, c2 })));
  });
}
/** A list as text. What does not move keeps its words. */
const moveList = (route: SheetRoute, text: string) => text.trim().split(/\s+/).flatMap((word) => {
  const range = readRange(word), after = range ? moveRanges(route, [range]).map(writeArea) : [];
  return after.length === 1 && after[0] === writeArea(range!) ? [word] : after;
}).join(" ");

/**
 * Formulas of a rule are written for the first cell of its range. If that cell is gone or if another
 * one arrives first, the formula is written again for the new first cell.
 */
export function moveRelative(route: Route, text: string, before: Range, after: Range): string {
  const first = (axis: SheetRoute["rows"], low: number, high: number) => {
    for (let p = low; p <= Math.min(high, low + 5000); p++) if (axis.back(p)) return p;
    return low;
  };
  const row = first(route.rows, after.r1, after.r2), column = first(route.columns, after.c1, after.c2);
  const own = offsetFormula(text, (route.rows.back(row) || before.r1) - before.r1, (route.columns.back(column) || before.c1) - before.c1);
  return offsetFormula(route.transport.text(route, route.formulas.add(own)), after.r1 - row, after.c1 - column);
}
const moveFormula = (route: Route, text: string) => route.transport.text(route, route.formulas.add(text));

/** Lists that the schema does not allow to be empty. */
const LISTS = new Set(["mergeCells", "dataValidations", "hyperlinks", "protectedRanges", "ignoredErrors", "cellWatches", "conditionalFormattings", "sparklines", "sparklineGroup", "sparklineGroups", "ext", "extLst"]);

/**
 * Rewrites the places named in an element. Returns false when nothing is left of what it was about.
 * `filtered` is the new range of a filter when it is already known: that of the table it belongs to.
 */
export function rewrite(edits: Edits, element: Element, route: Route, filtered?: Range): boolean {
  const { bytes } = edits;
  const get = (name: string) => attribute(element, name);
  const setText = (e: Element, text: string) => {
    if (text !== textOf(bytes, e)) edits.setText(e, text);
  };

  // Rules: a list of ranges and formulas relative to its first cell. The x14 variants spell the list as text.
  const list = element.children.find((c) => c.local === "sqref");
  const sqref = get("sqref") ?? (list && textOf(bytes, list));
  if (sqref !== undefined && ["conditionalFormatting", "dataValidation", "sparkline"].includes(element.local)) {
    const before = readRanges(sqref), after = moveRanges(route, before);
    if (!before.length) return true;
    if (!after.length) return false;
    const text = moveList(route, sqref);
    if (list) setText(list, text);
    else if (text !== sqref) edits.set(element, "sqref", text);
    const visit = (e: Element) => {
      if (["formula", "formula1", "formula2", "f"].includes(e.local) && !e.children.length) setText(e, moveRelative(route, textOf(bytes, e), before[0], after[0]));
      else if (e.local === "cfvo" && attribute(e, "type") === "formula" && attribute(e, "val")) edits.set(e, "val", moveRelative(route, attribute(e, "val")!, before[0], after[0]));
      else e.children.forEach(visit);
    };
    element.children.forEach(visit);
    return true;
  }

  switch (element.local) {
    case "mergeCell": {
      const range = readRange(get("ref") ?? "");
      if (!range) return true;
      const after = moveRange(route, range);
      const size = (r: Range) => (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);
      if (!after || (size(after) === 1 && size(range) > 1)) return false;
      if (writeArea(after) !== writeArea(range)) edits.set(element, "ref", writeArea(after));
      return true;
    }
    case "autoFilter": case "sortState": {
      const range = readRange(get("ref") ?? "");
      const after = filtered ?? (range && moveRange(route, range));
      if (!range) return true;
      if (!after) return false;
      edits.set(element, "ref", writeArea(after));
      // Filtered columns are counted from the first column of the range.
      for (const c of childrenOf(element, "filterColumn")) {
        const column = route.columns.at(range.c1 + Number(attribute(c, "colId")));
        if (column) edits.set(c, "colId", String(column - after.c1));
        else edits.remove(c);
      }
      break;
    }
    case "hyperlink": {
      const after = moveList(route, get("ref") ?? "");
      if (!after) return false;
      edits.set(element, "ref", after);
      const location = get("location");
      if (location && !/^#/.test(location)) edits.set(element, "location", moveFormula(route, location));
      return true;
    }
    case "sheetView": {
      const cell = get("topLeftCell");
      if (cell) edits.set(element, "topLeftCell", moveCell(route, cell));
      break;
    }
    case "pane": {
      const cell = readRange(get("topLeftCell") ?? "");
      if (!cell) return true;
      const moved = readRange(moveCell(route, get("topLeftCell")!))!;
      if (get("state")?.startsWith("frozen")) {
        // The pane stays under the row it was under, and what scrolls starts after it.
        const place = (name: string, axis: SheetRoute["rows"], top: number, to: number) => {
          const split = Number(get(name) ?? 0);
          if (!split) return to;
          const now = axis.at(split) || split;
          if (now !== split) edits.set(element, name, String(now));
          return top <= split ? to : top === split + 1 ? now + 1 : Math.max(to, now + 1);
        };
        moved.r1 = moved.r2 = place("ySplit", route.rows, cell.r1, moved.r1);
        moved.c1 = moved.c2 = place("xSplit", route.columns, cell.c1, moved.c1);
      }
      edits.set(element, "topLeftCell", writeArea(moved));
      return true;
    }
    case "selection": {
      if (get("activeCell")) edits.set(element, "activeCell", moveCell(route, get("activeCell")!));
      if (get("sqref")) edits.set(element, "sqref", moveList(route, get("sqref")!) || "A1");
      return true;
    }
    case "rowBreaks": case "colBreaks": {
      const axis = element.local === "rowBreaks" ? route.rows : route.columns;
      for (const b of childrenOf(element, "brk")) {
        // A break belongs to the row that opens the next page.
        const next = axis.at(Number(attribute(b, "id")) + 1);
        if (next > 1) edits.set(b, "id", String(next - 1));
        else edits.remove(b);
      }
      return true;
    }
    case "protectedRange": case "ignoredError": {
      const after = moveList(route, sqref ?? "");
      if (sqref && !after) return false;
      if (sqref) edits.set(element, "sqref", after);
      return true;
    }
    case "cellWatch": case "sortCondition": case "inputCells": {
      const name = element.local === "sortCondition" ? "ref" : "r";
      const after = moveList(route, get(name) ?? "");
      if (after) edits.set(element, name, after);
      return !!after || element.local === "inputCells";
    }
    case "f":
      if (!element.children.length) setText(element, moveFormula(route, textOf(bytes, element)));
      return true;
  }
  const gone = element.children.filter((c) => !rewrite(edits, c, route));
  if (!gone.length) return true;
  const left = element.children.length - gone.length;
  if (!left && LISTS.has(element.local)) return false;
  gone.forEach((c) => edits.remove(c));
  if (get("count")) edits.set(element, "count", String(left));
  return true;
}

export function moveCell(route: SheetRoute, text: string): string {
  const cell = readRange(text);
  if (!cell) return text;
  // A cell that is gone leaves its place to the next one.
  const next = (axis: SheetRoute["rows"], i: number, limit: number) => {
    for (let k = i; k < i + 5000 && k <= limit; k++) if (axis.at(k)) return axis.at(k);
    return i;
  };
  const r = next(route.rows, cell.r1, MAX_ROW), c = next(route.columns, cell.c1, MAX_COLUMN);
  return writeArea({ r1: r, r2: r, c1: c, c2: c });
}
