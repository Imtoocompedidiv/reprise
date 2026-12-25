/** What becomes of the rows, or of the columns, of a sheet when it turns into another one. */
import { longestIncreasing } from "./sequence.ts";

export class AxisMap {
  /** New place of each item, from 1. 0 when the item is gone. */
  readonly to: Int32Array;
  readonly size: number;
  /** What is added to the items beyond the last known one. */
  readonly shift: number;
  readonly limit: number;
  readonly identity: boolean;
  /** Whether some items changed their relative order. */
  readonly reordered: boolean;
  /** Result of the last call to `span`. */
  low = 0;
  high = 0;
  #next?: Int32Array;
  #previous?: Int32Array;
  #from?: Int32Array;
  #breaks?: Int32Array;

  constructor(to: Int32Array, shift: number, limit: number) {
    this.to = to;
    this.size = to.length - 1;
    this.shift = shift;
    this.limit = limit;
    let identity = shift === 0, reordered = false, last = 0;
    for (let i = 1; i <= this.size; i++) {
      if (to[i] !== i) identity = false;
      if (!to[i]) continue;
      if (to[i] < last) reordered = true;
      last = to[i];
    }
    this.identity = identity;
    this.reordered = reordered;
  }
  static same(limit: number) {
    return new AxisMap(new Int32Array(1), 0, limit);
  }

  at(i: number): number {
    if (i <= this.size) return this.to[i];
    const moved = i + this.shift;
    return moved > this.limit ? 0 : moved;
  }

  /**
   * Moves a range the way a spreadsheet does: it shrinks to what is left of it, grows around what is
   * inserted inside, and lets go of the items taken elsewhere. Returns false when nothing is left.
   */
  span(i: number, j: number): boolean {
    this.low = i;
    this.high = j;
    if (this.identity || (i <= 1 && j >= this.limit)) return true;
    if (!this.#next) this.#prepare();
    const next = this.#next!, previous = this.#previous!, { size, to, shift } = this;
    const first = i > size ? i : next[i], last = j > size ? j : previous[j];
    if (first <= j && last >= i) {
      this.low = first > size ? first + shift : to[first];
      this.high = last > size ? Math.min(last + shift, this.limit) : to[last];
      if (this.reordered) this.#gather(i, j);
      return this.low <= this.high;
    }
    // Nothing stayed in order. The whole range may have been taken elsewhere: follow it.
    for (let k = i; k <= Math.min(j, size); k++)
      if (to[k]) {
        this.low = this.high = to[k];
        this.#gather(i, j);
        return true;
      }
    return false;
  }
  /** Whether a range arrives whole, in the same order, with nothing inserted in it. */
  solid(i: number, j: number): boolean {
    if (this.identity) return true;
    const { to, size } = this;
    if (!this.#breaks) {
      this.#breaks = new Int32Array(size + 2);
      for (let k = 1; k <= size; k++) {
        const next = k < size ? to[k + 1] : k + 1 + this.shift;
        this.#breaks[k + 1] = this.#breaks[k] + (to[k] && next === to[k] + 1 ? 0 : 1);
      }
    }
    if (i > size) return true;
    return !!to[i] && this.#breaks[Math.min(j, size + 1)] === this.#breaks[i];
  }
  /** Item that arrives at a place, or 0. */
  back(place: number): number {
    if (this.identity) return place;
    const from = this.#inverse();
    if (place < from.length && from[place]) return from[place];
    const i = place - this.shift;
    return i > this.size ? i : 0;
  }
  /** Places taken by a range, as runs. Unlike `span`, follows every item: a list of ranges can be in pieces. */
  runs(i: number, j: number): [number, number][] {
    if (!this.reordered || (i <= 1 && j >= this.limit)) return this.span(i, j) ? [[this.low, this.high]] : [];
    const from = this.#inverse();
    const places: number[] = [];
    for (let k = i; k <= Math.min(j, this.size); k++) if (this.to[k]) places.push(this.to[k]);
    places.sort((p, q) => p - q);
    const runs: [number, number][] = [];
    for (const p of places) {
      const last = runs.at(-1);
      let next = last ? last[1] + 1 : 0;
      // What was inserted between two items of the range belongs to it.
      while (last && next < p && !from[next]) next++;
      if (last && next === p) last[1] = p;
      else runs.push([p, p]);
    }
    if (j > this.size) {
      const low = Math.max(i, this.size + 1) + this.shift, high = Math.min(j + this.shift, this.limit), last = runs.at(-1);
      if (last && last[1] + 1 >= low) last[1] = Math.max(last[1], high);
      else runs.push([low, high]);
    }
    return runs;
  }
  #inverse(): Int32Array {
    if (!this.#from) {
      const { to, size } = this;
      let most = 0;
      for (const p of to) most = Math.max(most, p);
      this.#from = new Int32Array(most + 1);
      for (let i = 1; i <= size; i++) if (to[i]) this.#from[to[i]] = i;
    }
    return this.#from;
  }

  /** After a sort the items of a range are still side by side, in another order: take them all. */
  #gather(i: number, j: number) {
    const from = this.#inverse();
    const belongs = (p: number) => from[p] >= i && from[p] <= j;
    for (let p = this.low - 1; p > 0 && (from[p] === 0 || belongs(p)); p--) if (from[p]) this.low = p;
    for (let p = this.high + 1; p < from.length && (from[p] === 0 || belongs(p)); p++) if (from[p]) this.high = p;
  }
  #prepare() {
    const { size, to } = this;
    const still = this.reordered ? longestIncreasing(to) : undefined;
    const next = (this.#next = new Int32Array(size + 2)), previous = (this.#previous = new Int32Array(size + 2));
    next[size + 1] = size + 1;
    for (let i = size; i > 0; i--) next[i] = to[i] && (!still || still[i]) ? i : next[i + 1];
    for (let i = 1; i <= size; i++) previous[i] = to[i] && (!still || still[i]) ? i : previous[i - 1];
  }
}
