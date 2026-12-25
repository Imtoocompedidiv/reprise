/** Threads in the margin of the grid: from the place that a block of rows left to the place where it is. */
import { sideOf } from "./dom.ts";
import type { Lines } from "./protocol.ts";

/** Width kept for them beside the row numbers. */
export const LANES = 26;
const STEP = 6, MOST = 40;
const SVG = "http://www.w3.org/2000/svg";

/** Draws the threads that cross some lines, in a pane that starts at `paneTop`. */
export function drawThreads(rows: Lines, tops: Float64Array, [from, to]: [number, number], paneTop: number): SVGSVGElement | undefined {
  const seen = rows.moves.filter((m) => Math.min(m.from, m.line) < to && Math.max(m.from, m.line + m.count) > from);
  // After a sort every row moved: threads would say nothing, the marks beside the numbers do.
  if (!seen.length || seen.length > MOST) return undefined;
  const svg = document.createElementNS(SVG, "svg"), origin = tops[from];
  svg.setAttribute("class", "threads");
  svg.setAttribute("width", String(LANES));
  svg.setAttribute("height", String(tops[to] - origin));
  svg.setAttribute("aria-hidden", "true");
  svg.style.top = `${origin - paneTop}px`;
  const ends: number[] = [];
  for (const { line, count, from: left, side } of seen) {
    const start = tops[left] - origin, top = tops[line] - origin + 3, bottom = tops[line + count] - origin - 3, middle = (top + bottom) / 2;
    const [low, high] = [Math.min(start, top), Math.max(start, bottom)];
    let lane = ends.findIndex((end) => end < low);
    if (lane < 0) lane = ends.length < 3 ? ends.length : 2;
    ends[lane] = high;
    const x = LANES - 11 - lane * STEP, path = document.createElementNS(SVG, "path"), dot = document.createElementNS(SVG, "circle");
    path.setAttribute("d", `M${LANES} ${start}H${x}V${middle}M${LANES} ${top}H${LANES - 3}V${bottom}H${LANES}M${LANES - 3} ${middle}H${x}`);
    dot.setAttribute("cx", String(LANES - 1));
    dot.setAttribute("cy", String(start));
    dot.setAttribute("r", "2.5");
    const group = document.createElementNS(SVG, "g");
    group.setAttribute("class", sideOf(side));
    group.append(path, dot);
    svg.append(group);
  }
  return svg;
}
