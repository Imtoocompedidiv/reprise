/** The whole height of the sheet beside the grid: where each side changed something, where a conflict waits. */
import { byId } from "./dom.ts";
import type { Grid } from "./grid.ts";
import { FROM_A, FROM_B, OPEN, QUIET } from "./protocol.ts";

const COLOURS = { a: "#a3243b", b: "#27457f", both: "#5b2a6e", open: "#f5c518", ink: "#1c2326", view: "#1c232614" };

export class Strip {
  readonly #canvas = byId<HTMLCanvasElement>("strip");
  readonly #grid: Grid;

  constructor(grid: Grid) {
    this.#grid = grid;
    const go = (event: PointerEvent) => {
      const { top, height } = this.#canvas.getBoundingClientRect(), { box, tops } = grid;
      box.scrollTop = ((event.clientY - top) / height) * tops.at(-1)! - box.clientHeight / 2;
    };
    this.#canvas.addEventListener("pointerdown", (event) => {
      this.#canvas.setPointerCapture(event.pointerId);
      go(event);
    });
    this.#canvas.addEventListener("pointermove", (event) => event.buttons && go(event));
  }

  draw() {
    const { view, tops, box } = this.#grid, canvas = this.#canvas, { clientWidth: width, clientHeight: height } = canvas;
    const context = canvas.getContext("2d")!, scale = devicePixelRatio;
    canvas.width = width * scale;
    canvas.height = height * scale;
    if (!view) return;
    context.scale(scale, scale);
    const total = Math.max(tops.at(-1)!, box.clientHeight), at = (y: number) => (y / total) * height;
    context.fillStyle = COLOURS.view;
    context.fillRect(0, at(box.scrollTop), width, Math.max(8, at(box.clientHeight)));
    // A on the left, B on the right: the side is read without the colour.
    const half = width / 2;
    const conflicts: number[] = [];
    view.tones.forEach((tone, line) => {
      if (tone === QUIET) return;
      const y = at(tops[line]), h = Math.max(2, at(tops[line + 1]) - y);
      if (tone === OPEN) return conflicts.push(y);
      context.fillStyle = tone === (FROM_A | FROM_B) ? COLOURS.both : tone === FROM_A ? COLOURS.a : COLOURS.b;
      context.fillRect(tone === FROM_B ? half : 1, y, tone === (FROM_A | FROM_B) ? width - 2 : half - 1, h);
    });
    context.fillStyle = COLOURS.open;
    context.strokeStyle = COLOURS.ink;
    for (const y of conflicts) {
      context.fillRect(1.5, y, width - 3, 7);
      context.strokeRect(1.5, y, width - 3, 7);
    }
  }
}
