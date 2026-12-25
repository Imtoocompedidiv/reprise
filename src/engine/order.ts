/**
 * Merges two orders that come from the same one. Rows, columns and sheets all go through here.
 *
 * The items that neither side moved keep the order of the base and form a spine. Everything else is put
 * back by the side that placed it, between the same two items of the spine: what a side added, and what
 * it moved. When a side inserted something inside a block that the other side took elsewhere, it follows
 * the block. When both sides placed something at the same spot, the contents decide which comes first, so
 * that the result does not depend on which file is called A. Items that both sides moved, each to its own
 * place, are the only conflict: they stay where the base had them until someone chooses.
 */
import { longestIncreasing } from "./sequence.ts";

export type Side = "a" | "b";

/** One line per item, numbered from 1. A place of 0 means that the version does not have the item. */
export interface Items {
  count: number;
  o: Int32Array;
  a: Int32Array;
  b: Int32Array;
  /** Item of each place of each version. */
  ofO: Int32Array;
  ofA: Int32Array;
  ofB: Int32Array;
  /** 1 when A moved the item, 2 when B did, 3 for both. */
  moved: Uint8Array;
}

export interface OrderInput {
  /** From the base to A and to B. Entry i is the new place of i, 0 when it is gone. */
  toA: Int32Array;
  toB: Int32Array;
  sizeA: number;
  sizeB: number;
  /** Whether an item removed by one side stays all the same. */
  keep: (o: number) => boolean;
  /** A number equal for two additions that hold the same thing. 0 if it has no equal. */
  keyA: (place: number) => number;
  keyB: (place: number) => number;
  weight?: (o: number) => number;
}

/**
 * Marks the items that each side left in place. When two items change order, either of them may be called
 * the one that moved. The two sides are read alike: the longest list of items that nobody moved is found
 * first, and each side is then explained around it.
 */
function findStill(toA: Int32Array, toB: Int32Array, weights: Float64Array): [Uint8Array, Uint8Array] {
  const a = longestIncreasing(toA, weights), b = longestIncreasing(toB, weights);
  if (a.every((still, i) => still || !toA[i]) || b.every((still, i) => still || !toB[i])) return [a, b];
  const within = (to: Int32Array, still: Uint8Array) => longestIncreasing(to.map((p, i) => (still[i] ? p : 0)), weights);
  const weigh = (list: Uint8Array) => list.reduce((sum, still, i) => sum + (still ? weights[i] : 0), 0);
  // An approximation: the longest for A then for B, or the reverse. The choice does not depend on their names.
  const x = within(toB, a), y = within(toA, b), first = x.findIndex((still, i) => still !== y[i]);
  const common = weigh(x) - weigh(y) || (first < 0 ? 0 : x[first] - y[first]);
  const still = common >= 0 ? x : y, bonus = weights.reduce((sum, w) => sum + w, 1);
  const heavier = weights.map((w, i) => (still[i] ? w + bonus : w));
  return [longestIncreasing(toA, heavier), longestIncreasing(toB, heavier)];
}

/** Numbers the items: base items first, then what A added, then what only B added. */
export function listItems(input: OrderInput): Items {
  const { toA, toB, sizeA, sizeB } = input;
  const n = toA.length - 1;
  const weights = new Float64Array(n + 1).map((_, i) => (i && input.weight ? input.weight(i) : 1));
  const [stillA, stillB] = findStill(toA, toB, weights);
  const ofA = new Int32Array(sizeA + 1), ofB = new Int32Array(sizeB + 1), ofO = new Int32Array(n + 1);
  const o = [0], a = [0], b = [0], moved = [0];
  for (let i = 1; i <= n; i++) {
    ofO[i] = i;
    o.push(i);
    a.push(toA[i]);
    b.push(toB[i]);
    moved.push((toA[i] && !stillA[i] ? 1 : 0) | (toB[i] && !stillB[i] ? 2 : 0));
    if (toA[i]) ofA[toA[i]] = i;
    if (toB[i]) ofB[toB[i]] = i;
  }
  const add = (pa: number, pb: number) => {
    o.push(0);
    a.push(pa);
    b.push(pb);
    return moved.push(0) - 1;
  };
  // Additions of the two sides between the same neighbours are one addition when they hold the same thing.
  const spine = (i: number) => !!i && !moved[i] && (!!(a[i] && b[i]) || input.keep(i));
  const gaps = (of: Int32Array) => {
    const map = new Map<number, number[]>();
    let last = 0;
    for (let p = 1; p < of.length; p++) {
      if (spine(of[p])) last = of[p];
      else if (!of[p]) {
        const list = map.get(last);
        if (list) list.push(p);
        else map.set(last, [p]);
      }
    }
    return map;
  };
  const inA = gaps(ofA), inB = gaps(ofB);
  for (const [gap, left] of inA) {
    const right = inB.get(gap) ?? [];
    let from = 0;
    const places = new Map<number, number[]>();
    right.forEach((p, k) => {
      const key = input.keyB(p);
      if (key) places.set(key, [...(places.get(key) ?? []), k]);
    });
    for (const p of left) {
      const key = input.keyA(p);
      const k = key ? places.get(key)?.find((q) => q >= from) : undefined;
      if (k === undefined) ofA[p] = add(p, 0);
      else {
        ofA[p] = ofB[right[k]] = add(p, right[k]);
        from = k + 1;
      }
    }
  }
  for (let p = 1; p <= sizeB; p++) if (!ofB[p]) ofB[p] = add(0, p);
  return {
    count: o.length - 1, o: Int32Array.from(o), a: Int32Array.from(a), b: Int32Array.from(b), ofO, ofA, ofB, moved: Uint8Array.from(moved),
  };
}

export interface Placement {
  /** Whether the item is part of the result. */
  present: (item: number) => boolean;
  /** Who places what both sides moved. "o" leaves it where the base had it. */
  prefer: Side | "o";
  /** Order of two additions made at the same spot. Must not depend on which side made them. */
  compare: (x: number, y: number) => number;
}

/** Returns the items of the result in order. */
export function placeItems(items: Items, { present, prefer, compare }: Placement): Int32Array {
  const { o, a, b, ofO, ofA, ofB, moved, count } = items;
  /** Who decides of the place of an item: 0 nobody, it is on the spine; 1 A, 2 B, 3 both alike, 4 the base. */
  const owner = new Uint8Array(count + 1);
  let total = 0;
  for (let i = 1; i <= count; i++) {
    if (!present(i)) owner[i] = 9;
    else {
      total++;
      if (!o[i]) owner[i] = a[i] && b[i] ? 3 : a[i] ? 1 : 2;
      else if (moved[i] === 3) owner[i] = prefer === "a" ? 1 : prefer === "b" ? 2 : 4;
      else owner[i] = moved[i];
    }
  }

  const collect = (of: Int32Array, mine: number) => {
    const gaps = new Map<number, number[]>();
    let last = 0;
    for (let p = 1; p < of.length; p++) {
      const i = of[p];
      if (!owner[i]) last = i;
      else if (owner[i] === mine || (owner[i] === 3 && mine !== 4)) {
        const list = gaps.get(last);
        if (list) list.push(i);
        else gaps.set(last, [i]);
      }
    }
    return gaps;
  };
  const byA = collect(ofA, 1), byB = collect(ofB, 2), byO = collect(ofO, 4);

  /** Runs of one side found, in that side, between two neighbours that the other side took elsewhere. */
  const attached = new Map<number, number[][]>();
  const attach = (of: Int32Array, mine: number, theirs: number, lists: Map<number, number[]>) => {
    const place = new Map<number, [number[], number]>();
    for (const list of lists.values()) list.forEach((i, k) => place.set(i, [list, k]));
    const held = new Set<number>();
    let before = 0, run: number[] = [];
    for (let p = 1; p <= of.length; p++) {
      const i = p < of.length ? of[p] : 0;
      if (p < of.length && owner[i] === 9) continue;
      if (p < of.length && owner[i] === mine) {
        run.push(i);
        continue;
      }
      if (run.length && owner[before] === theirs && owner[i] === theirs) {
        const x = place.get(before), y = place.get(i);
        if (x && y && x[0] === y[0] && x[1] < y[1]) {
          attached.set(before, [...(attached.get(before) ?? []), run]);
          for (const r of run) held.add(r);
        }
      }
      run = [];
      before = i;
    }
    return held;
  };
  const heldA = attach(ofA, 1, 2, byB), heldB = attach(ofB, 2, 1, byA);

  const emit = (follow: boolean) => {
    const out = new Int32Array(total);
    let n = 0;
    const put = (i: number) => {
      out[n++] = i;
      if (follow) for (const run of attached.get(i) ?? []) run.forEach(put);
    };
    const free = (list: number[] | undefined, held: Set<number>) => (!list ? [] : follow ? list.filter((i) => !held.has(i)) : list);
    const together = (x: number[], y: number[]) => {
      let order = 0;
      for (let k = 0; !order && k < Math.min(x.length, y.length); k++) order = compare(x[k], y[k]);
      for (const i of (order || x.length - y.length) <= 0 ? [...x, ...y] : [...y, ...x]) put(i);
    };
    const gap = (at: number) => {
      byO.get(at)?.forEach(put);
      const left = free(byA.get(at), heldA), right = free(byB.get(at), heldB);
      const shared = new Map<number, number>();
      right.forEach((i, k) => owner[i] === 3 && shared.set(i, k));
      let j = 0, segment: number[] = [];
      for (const i of left) {
        const k = owner[i] === 3 ? shared.get(i) : undefined;
        if (k === undefined) segment.push(i);
        else {
          together(segment, right.slice(j, k));
          put(i);
          segment = [];
          j = k + 1;
        }
      }
      together(segment, right.slice(j));
    };
    gap(0);
    for (let i = 1; i < ofO.length; i++)
      if (!owner[i]) {
        put(i);
        gap(i);
      }
    return n === total ? out : undefined;
  };
  // Two runs can only hold each other in contrived cases. Then nothing follows anything.
  return emit(true) ?? emit(false)!;
}
