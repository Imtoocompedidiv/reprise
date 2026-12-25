/** The whole height of the sheet beside the grid: where each side changed something, where a conflict waits. */
import { byId } from "./dom.ts";
import type { Grid } from "./grid.ts";
import { FROM_A, FROM_B, FROM_BOTH, OPEN, QUIET } from "./protocol.ts";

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
    // A on the left, B on the right: the side is read without the colour. Where a pixel stands for many
    // rows, its strength says how many of them changed.
    const half = width / 2, conflicts: number[] = [];
    const touched = [new Float32Array(height), new Float32Array(height), new Float32Array(height)], rows = Math.max(1, view.tones.length / height);
    view.tones.forEach((tone, line) => {
      if (tone === QUIET) return;
      const from = Math.min(height - 1, Math.floor(at(tops[line]))), to = Math.min(height - 1, Math.max(from, Math.ceil(at(tops[line + 1])) - 1));
      if (tone === OPEN) conflicts.push(from);
      else for (let y = from; y <= to; y++) touched[tone - 1][y]++;
    });
    const draw = (side: number, colour: string, x: number, size: number) => {
      context.fillStyle = colour;
      touched[side - 1].forEach((count, y) => {
        if (!count) return;
        context.globalAlpha = Math.min(1, 0.25 + (count / rows) * 0.75);
        context.fillRect(x, y, size, 1);
      });
    };
    draw(FROM_A, COLOURS.a, 1, half - 1);
    draw(FROM_B, COLOURS.b, half, half - 1);
    draw(FROM_BOTH, COLOURS.both, 1, width - 2);
    context.globalAlpha = 1;
    context.fillStyle = COLOURS.open;
    context.strokeStyle = COLOURS.ink;
    for (const y of conflicts) {
      context.fillRect(1.5, y, width - 3, 7);
      context.strokeRect(1.5, y, width - 3, 7);
    }
  }
}
