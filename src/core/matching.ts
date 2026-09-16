import { normalized } from "./workbook";
import type { Line, Proposal } from "./types";

// Rectangular minimum-cost assignment. Dummy columns let each target remain unmatched.
export function hungarian(cost: number[][]): number[] {
  const n = cost.length,
    m = cost[0]?.length ?? 0;
  if (!n) return [];
  if (m < n || cost.some((r) => r.length !== m || r.some((v) => !Number.isFinite(v))))
    throw new Error("Matrice d’affectation invalide.");
  const u = new Float64Array(n + 1),
    v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1),
    way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const min = new Float64Array(m + 1).fill(Infinity),
      used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity,
        j1 = 0;
      for (let j = 1; j <= m; j++)
        if (!used[j]) {
          const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < min[j]) {
            min[j] = cur;
            way[j] = j0;
          }
          if (min[j] < delta) {
            delta = min[j];
            j1 = j;
          }
        }
      for (let j = 0; j <= m; j++)
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else min[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const result = Array(n).fill(-1) as number[];
  for (let j = 1; j <= m; j++) if (p[j]) result[p[j] - 1] = j - 1;
  return result;
}
function grams(s: string): Set<string> {
  const result = new Set<string>();
  for (let i = 0; i < s.length - 2; i++) result.add(s.slice(i, i + 3));
  return result;
}
function jaccard(a: Set<string>, b: Set<string>): number {
  let intersection = 0;
  for (const x of a) if (b.has(x)) intersection++;
  return intersection / Math.max(1, a.size + b.size - intersection);
}
const features = (l: Line) => ({
  code: normalized(l.code),
  text: normalized(l.description),
  unit: normalized(l.unit),
  words: new Set(normalized(l.description).split(" ")),
  grams: grams(normalized(l.description)),
});
type Features = ReturnType<typeof features>;
function similarity(a: Features, b: Features): number {
  if (a.text === b.text) return a.unit === b.unit ? 1 : 0.91;
  return Math.min(
    1,
    0.6 * jaccard(a.words, b.words) +
      0.3 * jaccard(a.grams, b.grams) +
      (a.unit === b.unit ? 0.06 : 0) +
      (a.code && a.code === b.code ? 0.04 : 0),
  );
}
export type Match = {
  source?: number;
  score: number;
  method: Proposal["method"];
  ambiguous: boolean;
  candidates: { index: number; score: number }[];
  crowded?: boolean;
};
export function matchLines(
  base: Line[],
  target: Line[],
  overrides: Record<string, string | null> = {},
): Match[] {
  const result: Match[] = target.map(() => ({
    score: 0,
    method: "none",
    ambiguous: false,
    candidates: [],
  }));
  const reserved = new Set<number>(),
    done = new Set<number>();
  const bf = base.map(features),
    tf = target.map(features);
  for (const [id, source] of Object.entries(overrides)) {
    const t = target.findIndex((l) => l.id === id),
      b = base.findIndex((l) => l.id === source);
    if (t < 0 || (source !== null && b < 0) || reserved.has(b))
      throw new Error("Association manuelle inconnue ou poste source utilisé deux fois.");
    done.add(t);
    if (source !== null) reserved.add(b);
    result[t] = {
      source: source === null ? undefined : b,
      score: source === null ? 0 : similarity(tf[t], bf[b]),
      method: "manual",
      ambiguous: false,
      candidates: [],
    };
  }
  for (const key of ["code", "content"] as const) {
    const value = (f: Features) => (key === "code" ? f.code : `${f.text}|${f.unit}`);
    const sources = new Map<string, number[]>(),
      targets = new Map<string, number[]>();
    bf.forEach((f, i) => {
      const k = value(f);
      if (!reserved.has(i) && k) sources.set(k, [...(sources.get(k) ?? []), i]);
    });
    tf.forEach((f, i) => {
      const k = value(f);
      if (!done.has(i) && k) targets.set(k, [...(targets.get(k) ?? []), i]);
    });
    for (const [k, ts] of targets) {
      const bs = sources.get(k);
      if (ts.length !== 1 || bs?.length !== 1) continue;
      const t = ts[0],
        b = bs[0];
      reserved.add(b);
      done.add(t);
      result[t] = {
        source: b,
        score: similarity(tf[t], bf[b]),
        method: key,
        ambiguous: false,
        candidates: [{ index: b, score: similarity(tf[t], bf[b]) }],
      };
    }
  }
  const edges = new Map<number, { index: number; score: number }[]>(),
    reverse = new Map<number, number[]>();
  tf.forEach((f, t) => {
    if (done.has(t)) return;
    const candidates: { index: number; score: number }[] = [];
    bf.forEach((b, i) => {
      if (reserved.has(i)) return;
      const score = similarity(f, b);
      if (score >= 0.46) {
        candidates.push({ index: i, score });
        reverse.set(i, [...(reverse.get(i) ?? []), t]);
      }
    });
    candidates.sort((a, b) => b.score - a.score || a.index - b.index);
    edges.set(t, candidates);
    result[t].candidates = candidates.slice(0, 5);
  });
  const visited = new Set<number>();
  for (const start of edges.keys()) {
    if (visited.has(start)) continue;
    const ts: number[] = [],
      bs = new Set<number>(),
      queue = [start];
    visited.add(start);
    for (let head = 0; head < queue.length; head++) {
      const t = queue[head];
      ts.push(t);
      for (const c of edges.get(t) ?? []) {
        bs.add(c.index);
        for (const other of reverse.get(c.index) ?? [])
          if (!visited.has(other)) {
            visited.add(other);
            queue.push(other);
          }
      }
    }
    if (Math.max(ts.length, bs.size) > 64) {
      ts.forEach((t) => {
        result[t].crowded = true;
        result[t].ambiguous = true;
      });
      continue;
    }
    const columns = [...bs];
    const cost = ts.map((t) => {
      const scores = new Map(edges.get(t)?.map((c) => [c.index, c.score]));
      return [...columns.map((b) => 1 - (scores.get(b) ?? 0)), ...ts.map(() => 0.42)];
    });
    const assignment = hungarian(cost);
    assignment.forEach((col, row) => {
      if (col >= columns.length || cost[row][col] >= 0.42) return;
      const t = ts[row],
        b = columns[col],
        score = 1 - cost[row][col];
      const targetAlternative = Math.max(
        0,
        ...(edges.get(t) ?? []).filter((c) => c.index !== b).map((c) => c.score),
      );
      const sourceAlternative = Math.max(
        0,
        ...(reverse.get(b) ?? [])
          .filter((other) => other !== t)
          .map((other) => edges.get(other)!.find((c) => c.index === b)!.score),
      );
      result[t] = {
        ...result[t],
        source: b,
        score,
        method: "assignment",
        ambiguous: score - Math.max(targetAlternative, sourceAlternative) < 0.12,
      };
    });
  }
  return result;
}
