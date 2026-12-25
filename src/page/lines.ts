/**
 * The rows and columns that the grid shows: those of the result and, where they were, those that a side
 * removed. Works in the thread of the engine.
 */
import { columnsOf, mergeAttributes, rowVersions } from "../engine/attributes.ts";
import type { Grid } from "../engine/grid.ts";
import { A, B, type Merge, O, type SheetMerge } from "../engine/merge.ts";
import { MAX_COLUMN, MAX_ROW } from "../engine/refs.ts";
import { part } from "../engine/workbook.ts";
import { attribute, child } from "../engine/xml.ts";
import { ADDED_A, ADDED_B, CONTESTED, HIDDEN, type Lines, type Move, MOVED_A, MOVED_B, REMOVED_A, REMOVED_B } from "./protocol.ts";

export interface Axis extends Lines {
  /** Line of each item, -1 when it is nowhere. A folded item has the line of its block. */
  lineOf: Int32Array;
  /** Line of each place of the result. */
  lineAt: Int32Array;
}

/** Longer removals are shown as one line. */
const FOLD = 6;
const ROW_HEIGHT = 22, POINT = 4 / 3;
/** Pixels of a width counted in digits, as Excel does with the usual font. */
const pixels = (digits: number) => Math.min(600, Math.max(20, Math.round(digits * 7 + 5)));

function filledColumns(grid: Grid): Uint8Array {
  const filled = new Uint8Array(grid.extent + 1);
  grid.content.forEach((c, k) => c && (filled[grid.column[k]] = 1));
  return filled;
}

export function linesOf(merge: Merge, s: SheetMerge, kind: "rows" | "columns"): Axis {
  const { items, order, place } = s[kind], grid = s.sheets[O]?.grid;
  const filled = grid && kind === "columns" && order.length < items.o.length ? filledColumns(grid) : undefined;
  const isBlank = (o: number) => {
    if (!grid || filled) return !filled?.[o];
    for (let k = grid.start[o]; k < grid.start[o + 1]; k++) if (grid.content[k]) return false;
    return true;
  };

  // What is gone, and what was taken elsewhere, hang from the last item before them that stayed.
  const gone = new Map<number, number[][]>(), origin = new Map<number, number>();
  let anchor = 0;
  for (let i = 1; i < items.ofO.length; i++) {
    if (place[i] && !items.moved[i]) anchor = i;
    else if (place[i]) origin.set(i, anchor);
    else if (!isBlank(i)) {
      const runs = gone.get(anchor) ?? [], last = runs.at(-1);
      gone.set(anchor, runs);
      if (last?.at(-1) === i - 1 && !items.a[i] === !items.a[i - 1] && !items.b[i] === !items.b[i - 1]) last.push(i);
      else runs.push([i]);
    }
  }

  const item: number[] = [], places: number[] = [], count: number[] = [];
  const push = (i: number, p: number, n = 1) => {
    item.push(i);
    places.push(p);
    count.push(n);
  };
  const pushGone = (after: number) => {
    for (const run of gone.get(after) ?? []) {
      if (run.length > FOLD) push(run[0], 0, run.length);
      else run.forEach((i) => push(i, 0));
    }
  };
  pushGone(0);
  order.forEach((i, k) => {
    push(i, k + 1);
    if (i && gone.has(i)) pushGone(i);
  });
  // Room to breathe after the last cell, as in any sheet.
  const [limit, end] = kind === "rows" ? [MAX_ROW, Math.max(40, order.length + 8)] : [MAX_COLUMN, Math.max(26, order.length + 2)];
  for (let p = order.length + 1; p <= Math.min(limit, end); p++) push(0, p);

  const lineOf = new Int32Array(items.o.length).fill(-1), lineAt = new Int32Array(Math.min(limit, end) + 2).fill(-1);
  item.forEach((i, line) => {
    if (places[line]) lineAt[places[line]] = line;
    if (i) for (let n = 0; n < count[line]; n++) lineOf[i + n] = line;
  });

  const disputed = new Set(merge.pending.flatMap((c) => (c.sheet === s.number && c.kind === `order-${kind}` ? c[kind] : [])));
  const state = Uint8Array.from(item, (i, line) => {
    if (!i || i > items.count || !s.sheets[O]) return 0;
    if (!items.o[i]) return (items.a[i] ? ADDED_A : 0) | (items.b[i] ? ADDED_B : 0);
    const removed = (items.a[i] ? 0 : REMOVED_A) | (items.b[i] ? 0 : REMOVED_B);
    if (!places[line]) return removed;
    return (removed || disputed.has(i) ? removed | CONTESTED : 0) | (items.moved[i] & 1 ? MOVED_A : 0) | (items.moved[i] & 2 ? MOVED_B : 0);
  });

  const moves: Move[] = [];
  for (let line = 0; line < item.length; line++) {
    const i = item[line], from = origin.get(i);
    if (from === undefined || !places[line]) continue;
    const last = moves.at(-1), start = from ? lineOf[from] + 1 : 0, side = items.moved[i];
    if (last && last.line + last.count === line && last.from === start && last.side === side) last.count++;
    else moves.push({ line, count: 1, from: start, side });
  }

  const size = Float32Array.from(item, () => ROW_HEIGHT);
  if (kind === "rows") sizeRows(merge, s, item, size, state);
  else sizeColumns(merge, s, item, places, size, state);
  return {
    item: Int32Array.from(item), place: Int32Array.from(places), count: Int32Array.from(count), state, size,
    moves: moves.filter((m) => m.from < m.line || m.from > m.line + m.count), frozen: frozen(merge, s, kind, lineAt), lineOf, lineAt,
  };
}

function sizeRows(merge: Merge, s: SheetMerge, item: number[], size: Float32Array, state: Uint8Array) {
  const { o, a, b } = s.rows.items, elements = s.sheets.map((sheet) => sheet?.grid.rowElements);
  if (elements.every((e) => !e?.size)) return;
  item.forEach((i, line) => {
    if (!i) return;
    const own = [a[i], b[i], o[i]].map((p, k) => (p ? elements[[A, B, O][k]]?.get(p) : undefined));
    if (!own.some(Boolean)) return;
    const { merged } = rowVersions(merge, s, i), height = Number(merged.get("ht") ?? own.map((e) => e && attribute(e, "ht")).find(Boolean) ?? 0);
    if (height) size[line] = Math.min(400, Math.max(ROW_HEIGHT, height * POINT + 2));
    if (merged.get("hidden") === "1") state[line] |= HIDDEN;
  });
}

function sizeColumns(merge: Merge, s: SheetMerge, item: number[], places: number[], size: Float32Array, state: Uint8Array) {
  const { o, a, b } = s.columns.items, versions = [O, A, B].map((v) => columnsOf(merge, s, v));
  const format = [A, B, O].map((v) => s.sheets[v] && part(s.sheets[v], "sheetFormatPr")).find(Boolean);
  const usual = Number((format && (attribute(format, "defaultColWidth") ?? attribute(format, "baseColWidth"))) ?? 8.43);
  item.forEach((i, line) => {
    // Beyond the last known column, the settings of A go on.
    const [x, y, z] = [o, a, b].map((list, v) => versions[v]?.attributes[i ? list[i] : s.columns.maps[v].back(places[line])]);
    const merged = mergeAttributes(x, y, z);
    size[line] = pixels(Number(merged.get("width") ?? usual));
    if (merged.get("hidden") === "1") state[line] |= HIDDEN;
  });
}

/** Number of lines that the workbook keeps in view. */
function frozen(merge: Merge, s: SheetMerge, kind: "rows" | "columns", lineAt: Int32Array): number {
  const theirs = merge.plan.sheets.get(s)?.settings.get("sheetViews"), v = theirs || !s.sheets[A] ? B : A;
  const views = theirs ?? part(s.sheets[v]!, "sheetViews"), view = views?.children[0], pane = view && child(view, "pane");
  if (!pane || !/^frozen/.test(attribute(pane, "state") ?? "")) return 0;
  const top = /(\d+)$/.exec(attribute(view, "topLeftCell") ?? "")?.[1];
  // A sheet frozen while scrolled hides its first rows: keeping them all in view would fill the page.
  if (kind === "rows" && Number(top ?? 1) > 1) return 0;
  const split = Number(attribute(pane, kind === "rows" ? "ySplit" : "xSplit") ?? 0), last = split ? s[kind].maps[v].at(split) : 0;
  return last > 0 && last < lineAt.length ? lineAt[last] + 1 : 0;
}
