/**
 * The sheet on screen. Only the cells in view exist in the document. Headers and frozen lines are panes of
 * the same scrolling box that stick to its edges, so nothing has to follow the scroll by hand.
 */
import { BY_A, BY_B, BY_BOTH, CONFLICT, STRETCHED } from "../engine/merge.ts";
import { address, columnName } from "../engine/refs.ts";
import { element, sideOf } from "./dom.ts";
import { lineFacts } from "./facts.ts";
import { ADDED_A, ADDED_B, type CellView, CONTESTED, HIDDEN, type Lines, MOVED_A, MOVED_B, OPEN, QUIET, REMOVED_A, REMOVED_B, type SheetView } from "./protocol.ts";
import { drawThreads, LANES } from "./threads.ts";
import type { Words } from "./words.ts";

const HEAD = 26, MARGIN_ROWS = 8, MARGIN_COLUMNS = 2;
/** Browsers stop laying out boxes that are much taller than this. */
const TALLEST = 17e6;

export interface GridEvents {
  cells(lines: [number, number], columns: [number, number]): Promise<CellView[]>;
  selected(line: number, column: number): void;
  /** A key that the grid does not use itself. Returns whether it was used. */
  key(event: KeyboardEvent): boolean;
  scrolled(): void;
}
interface Place {
  line: number;
  column: number;
  top: number;
  left: number;
}

const stateSide = (state: number, a: number, b: number) => sideOf((state & a ? 1 : 0) | (state & b ? 2 : 0));

export class Grid {
  readonly box: HTMLElement;
  readonly #sizer = element("div", "sizer");
  /** Three bands of three panes: headers, frozen lines, the rest. */
  readonly #panes: HTMLElement[][];
  readonly #events: GridEvents;
  readonly #cursorRow = element("div", "cursor-row");
  readonly #cursor = element("div", "cursor");
  readonly #ruler = document.createElement("canvas").getContext("2d")!;
  readonly #places = new Map<number, Place>();
  #words!: Words;
  view: SheetView | undefined;
  /** Where each line starts, one more entry than there are lines. */
  tops = new Float64Array(1);
  lefts = new Float64Array(1);
  #widths = new Float32Array(0);
  #side = 48;
  #frozenRows = 0;
  #frozenColumns = 0;
  #drawn = "";
  #asked = 0;
  line = 0;
  column = 0;

  constructor(box: HTMLElement, events: GridEvents) {
    this.box = box;
    this.#events = events;
    this.#panes = ["head", "top", "body"].map((band) => ["side", "left", "body"].map((name) => {
      const pane = element("div", `pane ${band}-band ${name}-column`);
      pane.setAttribute("role", "presentation");
      this.#sizer.append(pane);
      return pane;
    }));
    this.#cursor.id = "cursor";
    this.#cursor.setAttribute("role", "gridcell");
    this.#cursorRow.setAttribute("role", "row");
    this.#cursorRow.append(this.#cursor);
    this.#sizer.setAttribute("role", "presentation");
    box.setAttribute("aria-activedescendant", "cursor");
    box.replaceChildren(this.#sizer);
    box.addEventListener("scroll", () => {
      this.#paint();
      events.scrolled();
    });
    box.addEventListener("keydown", (event) => this.#key(event));
    box.addEventListener("pointerdown", (event) => this.#point(event));
    new ResizeObserver(() => {
      this.#freeze();
      this.#paint(true);
      events.scrolled();
    }).observe(box);
  }

  speak(words: Words) {
    this.#words = words;
  }

  /** Shows a sheet. The place where the reader was is kept, even when lines came or went before it. */
  show(view: SheetView) {
    const before = this.view, same = before?.number === view.number;
    let top = this.box.scrollTop, left = this.box.scrollLeft;
    if (before) this.#places.set(before.number, { line: this.line, column: this.column, top, left });
    if (same && this.line < before!.rows.item.length) {
      const item = before!.rows.item[this.line], place = before!.rows.place[this.line], shift = this.tops[this.line] - top;
      const find = (lines: Lines, i: number, p: number) => Math.max(0, i ? lines.item.indexOf(i) : lines.place.indexOf(p));
      this.line = find(view.rows, item, place);
      this.column = find(view.columns, before!.columns.item[this.column], before!.columns.place[this.column]);
      this.view = view;
      this.#measure();
      top = this.tops[this.line] - shift;
    } else {
      const known = this.#places.get(view.number);
      this.view = view;
      this.line = Math.min(known?.line ?? 0, view.rows.item.length - 1);
      this.column = Math.min(known?.column ?? 0, view.columns.item.length - 1);
      this.#widths = view.columns.size.slice();
      this.#measure();
      [top, left] = [known?.top ?? 0, known?.left ?? 0];
    }
    this.#freeze();
    this.box.scrollTo(left, top);
    this.#paint(true);
    this.select(this.line, this.column, "none");
  }
  /** Forgets the places kept for the sheets of another merge. */
  reset() {
    this.#places.clear();
    this.view = undefined;
  }

  #measure() {
    const { rows, columns } = this.view!;
    if (this.#widths.length !== columns.size.length) this.#widths = columns.size.slice();
    const sum = (sizes: Float32Array, limit = Infinity) => {
      const total = sizes.reduce((t, s) => t + s, 0), scale = Math.min(1, limit / total), out = new Float64Array(sizes.length + 1);
      for (let i = 0; i < sizes.length; i++) out[i + 1] = out[i] + (scale < 1 ? sizes[i] * scale : sizes[i]);
      return out;
    };
    this.tops = sum(rows.size, TALLEST);
    this.lefts = sum(this.#widths);
    const last = rows.place.reduce((m, p) => Math.max(m, p), 1);
    this.#side = Math.max(44, String(last).length * 8 + 28) + (rows.moves.length ? LANES : 0);
    this.box.setAttribute("aria-rowcount", String(rows.item.length + 1));
    this.box.setAttribute("aria-colcount", String(columns.item.length + 1));
  }
  /** Frozen lines stay in view as long as they leave most of the box to the others. */
  #freeze() {
    if (!this.view) return;
    const { rows, columns } = this.view, { clientWidth, clientHeight } = this.box;
    this.#frozenRows = this.tops[rows.frozen] < clientHeight * 0.4 ? rows.frozen : 0;
    this.#frozenColumns = this.lefts[columns.frozen] < clientWidth * 0.4 ? columns.frozen : 0;
    const { style } = this.#sizer, w = this.lefts[this.#frozenColumns], h = this.tops[this.#frozenRows];
    style.gridTemplateColumns = `${this.#side}px ${w}px ${this.lefts.at(-1)! - w}px`;
    style.gridTemplateRows = `${HEAD}px ${h}px ${this.tops.at(-1)! - h}px`;
    this.#panes.forEach((band, i) => band.forEach((pane, j) => {
      if (i < 2) pane.style.top = `${[0, HEAD][i]}px`;
      if (j < 2) pane.style.left = `${[0, this.#side][j]}px`;
      pane.hidden = (i === 1 && !h) || (j === 1 && !w);
    }));
  }

  /** Lines in view, besides the frozen ones. */
  #window(starts: Float64Array, frozen: number, from: number, size: number, margin: number): [number, number] {
    const first = Math.max(frozen, at(starts, from + starts[frozen]) - margin);
    return [first, Math.min(starts.length - 1, at(starts, from + size) + 1 + margin)];
  }
  /** First and last line in view. */
  get span(): [number, number] {
    const { scrollTop, clientHeight } = this.box;
    return this.#window(this.tops, 0, scrollTop, clientHeight - HEAD, 0);
  }

  async #paint(again = false): Promise<void> {
    const { view, box } = this;
    if (!view || !box.clientHeight) return;
    const rows = this.#window(this.tops, this.#frozenRows, box.scrollTop, box.clientHeight - HEAD, MARGIN_ROWS);
    const columns = this.#window(this.lefts, this.#frozenColumns, box.scrollLeft, box.clientWidth - this.#side, MARGIN_COLUMNS);
    // A merged area shows the text of its first cell, which may be out of view.
    for (const [r1, r2, c1, c2] of view.merges) {
      if (r2 < rows[0] || r1 >= rows[1] || c2 < columns[0] || c1 >= columns[1]) continue;
      if (r1 >= this.#frozenRows) rows[0] = Math.min(rows[0], Math.max(r1, rows[0] - 200));
      if (c1 >= this.#frozenColumns) columns[0] = Math.min(columns[0], c1);
    }
    const key = [...rows, ...columns].join();
    if (!again && key === this.#drawn) return;
    this.#drawn = key;
    const asked = ++this.#asked;
    const bands: [number, number][] = [[0, this.#frozenRows], rows], spans: [number, number][] = [[0, this.#frozenColumns], columns];
    const cells = await Promise.all(bands.map((b) => Promise.all(spans.map((s) => (b[0] < b[1] && s[0] < s[1] ? this.#events.cells(b, s) : [])))));
    if (asked !== this.#asked || view !== this.view) return;
    // A column that grows must not push the selected cell out of view.
    const seen = this.lefts[this.column + 1] <= box.scrollLeft + box.clientWidth - this.#side && this.lefts[this.column] >= box.scrollLeft;
    if (this.#widen(cells.flat(2))) {
      this.#measure();
      this.#freeze();
      if (seen) this.#reveal(false);
      this.#drawn = "";
      return this.#paint(true);
    }
    const [head, ...rest] = this.#panes;
    spans.forEach((span, j) => head[j + 1].replaceChildren(...this.#heads(span)));
    bands.forEach((band, i) => {
      rest[i][0].replaceChildren(...this.#sides(band));
      if (i === 1 || this.#frozenRows) {
        const threads = drawThreads(view.rows, this.tops, band, this.tops[i ? this.#frozenRows : 0]);
        if (threads) rest[i][0].prepend(threads);
      }
      spans.forEach((span, j) => rest[i][j + 1].replaceChildren(...this.#rows(band, span, cells[i][j])));
    });
    this.#placeCursor();
  }

  /** Numbers, and the two sides of a conflict, are always shown whole. Returns whether a column had to grow. */
  #widen(cells: CellView[]): boolean {
    let grown = false;
    const { font } = getComputedStyle(this.box);
    for (const { column, text, align, rivals, look, unknown } of cells) {
      if (!rivals && (align !== "right" || unknown)) continue;
      this.#ruler.font = /bold/.test(look) ? font.replace(/\b[34]00\b/, "700") : font;
      const wanted = rivals ? Math.min(150, Math.max(...rivals.map((t) => this.#ruler.measureText(t || this.#words.empty).width)) + 22) * 2 : this.#ruler.measureText(text).width + 14;
      if (wanted <= this.#widths[column] || wanted > 320) continue;
      this.#widths[column] = Math.ceil(wanted);
      grown = true;
    }
    return grown;
  }

  #heads([from, to]: [number, number]): HTMLElement[] {
    const { columns } = this.view!, row = element("div", "line");
    row.setAttribute("role", "row");
    for (let c = from; c < to; c++) {
      const head = element("div", "head"), state = columns.state[c];
      head.setAttribute("role", "columnheader");
      head.setAttribute("aria-colindex", String(c + 2));
      head.style.left = `${this.lefts[c] - this.lefts[from < this.#frozenColumns ? 0 : this.#frozenColumns]}px`;
      head.style.width = `${this.lefts[c + 1] - this.lefts[c]}px`;
      this.#dressHeader(head, columns, c, state, "columns");
      row.append(head);
    }
    return [row];
  }
  #sides([from, to]: [number, number]): HTMLElement[] {
    const { rows } = this.view!, out: HTMLElement[] = [];
    for (let r = from; r < to; r++) {
      const row = element("div", "line"), side = element("div", "side");
      row.setAttribute("role", "row");
      row.style.top = `${this.tops[r] - this.tops[from < this.#frozenRows ? 0 : this.#frozenRows]}px`;
      row.style.height = `${this.tops[r + 1] - this.tops[r]}px`;
      side.setAttribute("role", "rowheader");
      this.#dressHeader(side, rows, r, rows.state[r], "rows");
      if (this.view!.tones[r] === OPEN) side.classList.add("open");
      row.append(side);
      out.push(row);
    }
    return out;
  }
  #dressHeader(header: HTMLElement, lines: Lines, i: number, state: number, kind: "rows" | "columns") {
    const name = lines.place[i] ? (kind === "rows" ? String(lines.place[i]) : columnName(lines.place[i])) : "", said = lineFacts(state, kind, this.#words);
    const side = stateSide(state, ADDED_A | REMOVED_A | MOVED_A, ADDED_B | REMOVED_B | MOVED_B);
    if (state & CONTESTED) header.classList.add("contested");
    if (side) header.classList.add("touched", side);
    if (!name) header.classList.add("gone");
    if (state & HIDDEN) header.classList.add("concealed");
    header.append(element("i", side ? `stitch ${side}` : "stitch"), element("span", "", name));
    if (said.length) {
      header.title = said.join(". ");
      header.setAttribute("aria-label", `${name} ${header.title}`.trim());
    }
  }

  #rows([from, to]: [number, number], [left, right]: [number, number], cells: CellView[]): HTMLElement[] {
    if (from >= to || left >= right) return [];
    const { rows, columns, merges } = this.view!, out: HTMLElement[] = [];
    const y = this.tops[from < this.#frozenRows ? 0 : this.#frozenRows], x = this.lefts[left < this.#frozenColumns ? 0 : this.#frozenColumns];
    for (let c = left; c < right; c++) {
      const rule = element("div", columns.place[c] ? "rule" : "rule gone");
      rule.style.left = `${this.lefts[c] - x}px`;
      rule.style.width = `${this.lefts[c + 1] - this.lefts[c]}px`;
      rule.setAttribute("role", "presentation");
      out.push(rule);
    }
    const byLine = new Map<number, CellView[]>();
    for (const cell of cells) byLine.set(cell.line, [...(byLine.get(cell.line) ?? []), cell]);
    for (let r = from; r < to; r++) {
      const state = rows.state[r], row = element("div", "line");
      if (byLine.has(r)) {
        row.setAttribute("role", "row");
        row.setAttribute("aria-rowindex", String(r + 2));
      }
      row.style.top = `${this.tops[r] - y}px`;
      row.style.height = `${this.tops[r + 1] - this.tops[r]}px`;
      const added = stateSide(state, ADDED_A, ADDED_B), removed = rows.place[r] ? "" : stateSide(state, REMOVED_A, REMOVED_B);
      if (added) row.classList.add("added", added);
      if (removed) row.classList.add("removed", removed);
      if (state & CONTESTED && this.view!.tones[r] === OPEN) row.classList.add("open");
      if (rows.count[r] > 1 && left === this.#frozenColumns) row.append(element("div", "fold", this.#words.folded("rows", rows.count[r], removed === "both" ? this.#words.bothSides : removed.toUpperCase())));
      const line = (byLine.get(r) ?? []).sort((p, q) => p.column - q.column);
      line.forEach((cell, k) => {
        const area = merges.find((m) => m[0] === cell.line && m[2] === cell.column);
        let end = area ? area[3] + 1 : cell.column + 1;
        // Text flows over the empty cells that follow, as in any spreadsheet.
        if (!area && cell.align === "left" && !cell.rivals && !/wrap/.test(cell.look)) {
          const next = line.slice(k + 1).find((n) => n.text || n.rivals || n.who || n.gap);
          end = Math.min(next?.column ?? right, right, columns.place.findIndex((p, c) => c > cell.column && !p) >>> 0);
        }
        const e = this.#cell(cell, this.lefts[cell.column + 1] - this.lefts[cell.column], this.lefts[Math.max(end, cell.column + 1)] - this.lefts[cell.column]);
        e.style.left = `${this.lefts[cell.column] - x}px`;
        if (area) {
          e.classList.add("area");
          e.style.width = `${this.lefts[end] - this.lefts[cell.column]}px`;
          e.style.height = `${this.tops[area[1] + 1] - this.tops[area[0]]}px`;
        }
        row.append(e);
      });
      out.push(row);
    }
    return out;
  }
  #cell(cell: CellView, width: number, flow: number): HTMLElement {
    const e = element("div", `cell ${cell.look}`);
    e.setAttribute("role", "gridcell");
    e.setAttribute("aria-colindex", String(cell.column + 2));
    e.style.width = `${width}px`;
    if (cell.align !== "left") e.classList.add(cell.align);
    const who = cell.who === BY_A ? "a" : cell.who === BY_B ? "b" : cell.who === BY_BOTH || cell.who === STRETCHED ? "both" : "";
    if (cell.removed) e.classList.add("removed");
    else if (cell.choice) e.classList.add("settled", cell.choice);
    else if (cell.rivals || cell.whoFormat === CONFLICT) e.classList.add("open");
    else if (who) e.classList.add("changed", who);
    else if (cell.whoFormat === BY_A || cell.whoFormat === BY_B || cell.whoFormat === BY_BOTH) e.classList.add("restyled", sideOf(cell.whoFormat));
    if (cell.gap) e.classList.add("gap");
    if (cell.unknown) e.classList.add("unknown");
    if (cell.note) e.classList.add("noted");
    if (cell.rivals) e.classList.add("torn");
    if (cell.rivals) cell.rivals.forEach((text, i) => e.append(element("span", `rival ${i ? "b" : "a"}${text ? "" : " blank"}`, text || this.#words.empty)));
    else if (cell.text) {
      const text = element(cell.removed ? "del" : "span", "text", cell.text);
      if (flow > width) text.style.maxWidth = `${flow}px`;
      e.append(text);
    }
    return e;
  }

  // Selection ---------------------------------------------------------------------------------------

  select(line: number, column: number, reveal: "none" | "nearest" | "center" = "nearest") {
    const { view } = this;
    if (!view) return;
    const clamp = (i: number, lines: Lines) => Math.max(0, Math.min(lines.item.length - 1, i));
    [line, column] = [clamp(line, view.rows), clamp(column, view.columns)];
    const area = view.merges.find((m) => m[0] <= line && line <= m[1] && m[2] <= column && column <= m[3]);
    this.line = area ? area[0] : line;
    this.column = area ? area[2] : column;
    if (reveal !== "none") this.#reveal(reveal === "center");
    this.#placeCursor();
    this.#events.selected(this.line, this.column);
  }
  /** Scrolls as little as possible to the selected cell, or puts its row in the middle if it was out of view. */
  #reveal(centered: boolean) {
    const { box } = this;
    const aim = (starts: Float64Array, i: number, frozen: number, at: number, size: number, center: boolean) => {
      if (i < frozen) return at;
      const from = starts[i] - starts[frozen], room = size - starts[frozen], to = starts[i + 1] - starts[frozen];
      if (center && (from < at || to > at + room)) return from - room / 2;
      return from < at ? from : to > at + room ? to - room : at;
    };
    box.scrollTo(aim(this.lefts, this.column, this.#frozenColumns, box.scrollLeft, box.clientWidth - this.#side, false), aim(this.tops, this.line, this.#frozenRows, box.scrollTop, box.clientHeight - HEAD, centered));
  }
  #placeCursor() {
    const { line, column, view } = this;
    if (!view) return;
    const i = line < this.#frozenRows ? 0 : 1, j = column < this.#frozenColumns ? 0 : 1, area = view.merges.find((m) => m[0] === line && m[2] === column);
    const top = this.tops[line] - (i ? this.tops[this.#frozenRows] : 0), left = this.lefts[column] - (j ? this.lefts[this.#frozenColumns] : 0);
    Object.assign(this.#cursor.style, {
      top: `${top}px`, left: `${left}px`, height: `${this.tops[(area?.[1] ?? line) + 1] - this.tops[line]}px`, width: `${this.lefts[(area?.[3] ?? column) + 1] - this.lefts[column]}px`,
    });
    this.#cursorRow.setAttribute("aria-rowindex", String(line + 2));
    this.#cursor.setAttribute("aria-colindex", String(column + 2));
    this.#panes[i + 1][j + 1].append(this.#cursorRow);
  }
  /** Words read aloud for the selected cell. */
  announce(text: string) {
    this.#cursor.setAttribute("aria-label", text);
  }
  get address(): string {
    const { rows, columns } = this.view!, r = rows.place[this.line], c = columns.place[this.column];
    return r && c ? address(r, c) : "";
  }

  #point(event: PointerEvent) {
    if (event.button || !this.view) return;
    const box = this.box.getBoundingClientRect(), x = event.clientX - box.left - this.#side, y = event.clientY - box.top - HEAD;
    if (event.clientX - box.left >= this.box.clientWidth || event.clientY - box.top >= this.box.clientHeight) return;
    const pick = (starts: Float64Array, frozen: number, position: number, scroll: number) => (position < 0 ? undefined : at(starts, position < starts[frozen] ? position : position + scroll));
    this.select(pick(this.tops, this.#frozenRows, y, this.box.scrollTop) ?? 0, pick(this.lefts, this.#frozenColumns, x, this.box.scrollLeft) ?? 0, "none");
  }
  #key(event: KeyboardEvent) {
    const { view } = this;
    if (!view || event.altKey) return;
    if (this.#events.key(event)) return event.preventDefault();
    const { line, column } = this, area = view.merges.find((m) => m[0] === line && m[2] === column) ?? [line, line, column, column];
    const all = event.ctrlKey || event.metaKey, page = this.span[1] - this.span[0] - 2;
    const lastRow = view.rows.item.findLastIndex((i) => i > 0), lastColumn = view.columns.item.findLastIndex((i) => i > 0);
    const moves: Record<string, [number, number]> = {
      ArrowUp: [all ? 0 : line - 1, column], ArrowDown: [all ? lastRow : area[1] + 1, column], ArrowLeft: [line, all ? 0 : column - 1], ArrowRight: [line, all ? lastColumn : area[3] + 1],
      PageUp: [line - page, column], PageDown: [line + page, column], Home: [all ? 0 : line, 0], End: [all ? lastRow : line, lastColumn],
    };
    const to = moves[event.key];
    if (!to || event.shiftKey) return;
    event.preventDefault();
    this.select(...to);
  }

  /** First line after a place, or before it, where something changed. */
  changeFrom(line: number, step: 1 | -1): number {
    const { tones } = this.view!;
    let i = line;
    // The rest of the block under the cursor is one change.
    while (tones[i] !== undefined && tones[i] !== QUIET) i += step;
    while (tones[i] !== undefined && tones[i] === QUIET) i += step;
    return tones[i] === undefined ? -1 : i;
  }
}

/** Line that contains a position. */
function at(starts: Float64Array, position: number): number {
  let low = 0, high = starts.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}
