/**
 * Every way to rearrange a sheet of three rows, on both sides: any of the rows removed, the others in any
 * order, one new row anywhere or none. For each pair the result is checked against what any right merge
 * must satisfy, stated without reference to how the merge is done.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeWorkbooks, type Merge } from "../src/engine/index.ts";
import { type Model, writeModel } from "./support/model.ts";

const WORDS: Record<string, string[]> = {
  p: ["masonry walls", "10"], q: ["roof timber", "20"], r: ["window glass", "30"], // The base.
  x: ["garden fence", "40"], y: ["copper pipes", "50"], // The new row of A, that of B.
};
function arrangements(rows: string): string[] {
  if (!rows) return [""];
  const out = new Set(arrangements(rows.slice(1)));
  for (const rest of arrangements(rows.slice(1))) for (let i = 0; i <= rest.length; i++) out.add(rest.slice(0, i) + rows[0] + rest.slice(i));
  return [...out];
}
const sides = (added: string) => arrangements("pqr").flatMap((s) => [s, ...Array.from({ length: s.length + 1 }, (_, i) => s.slice(0, i) + added + s.slice(i))]);
const fileOf = (rows: string): Promise<Uint8Array> => {
  const cells = new Map([...rows].flatMap((row, i) => WORDS[row].map((text, k) => [`${i + 1}:${k + 1}`, k ? Number(text) : text] as const)));
  const model: Model = { names: [], sheets: [{ id: 1, name: "S", rows: [...rows].map((_, i) => i + 1), columns: [1, 2], cells, looks: new Map(), heights: new Map(), areas: [] }] };
  return writeModel(model);
};
const nameOf = new Map(Object.entries(WORDS).map(([row, [text]]) => [text, row]));
/** The rows of the result, as letters. */
const resultOf = (merge: Merge) => {
  const [s] = merge.sheets, out: string[] = [];
  for (const item of s.rows.order) for (const cell of merge.row(s, item)) out.push(nameOf.get(merge.textOf(merge.contentOf(s, cell))) ?? "");
  return out.join("");
};

test("every rearrangement of three rows on both sides", async () => {
  const as = sides("x"), bs = sides("y"), files = new Map<string, Uint8Array>();
  for (const rows of new Set([...as, ...bs])) files.set(rows, await fileOf(rows));
  const merged = (a: string, b: string) => mergeWorkbooks({ name: "o", bytes: files.get("pqr")! }, { name: "a", bytes: files.get(a)! }, { name: "b", bytes: files.get(b)! });
  const before = (rows: string, i: string, j: string) => rows.indexOf(i) < rows.indexOf(j);
  files.set("", await fileOf(""));
  let pairs = 0, contested = 0;
  for (const a of as)
    for (const b of bs) {
      const merge = await merged(a, b), result = resultOf(merge), say = `base pqr, A ${a || "empty"}, B ${b || "empty"}: ${result || "empty"}`;
      pairs++;
      assert.equal(new Set(result).size, result.length, `a row appears twice: ${say}`);
      if (b === "pqr") assert.equal(result, a, say);
      if (a === "pqr") assert.equal(result, b, say);
      if (a === b) assert.deepEqual([result, merge.pending.length], [a, 0], say);
      for (const row of "pqrxy") {
        const [inA, inB] = [a.includes(row), b.includes(row)];
        // New rows and those that nobody removed are there. A row that one side removed and the other left alone is not.
        if ("xy".includes(row) ? inA || inB : inA && inB) assert.ok(result.includes(row), `${row} is missing: ${say}`);
        else if (!inA && !inB) assert.ok(!result.includes(row), `${row} should be gone: ${say}`);
        else if (!merge.pending.some((c) => c.kind === "rows")) assert.ok(!result.includes(row), `${row} should be gone: ${say}`);
      }
      if (merge.pending.length) {
        contested++;
        continue;
      }
      // Two rows in the same order on both sides keep it.
      for (const i of result) for (const j of result) if (a.includes(i) && a.includes(j) && b.includes(i) && b.includes(j) && before(a, i, j) && before(b, i, j)) assert.ok(before(result, i, j), `${i} should come before ${j}: ${say}`);
      const other = resultOf(await merged(b, a));
      assert.equal(other, result, `not symmetric: ${say}`);
    }
  console.log(`${pairs} pairs, ${contested} with a conflict`);
  // A program that called everything a conflict would pass what precedes.
  assert.ok(contested < pairs / 4, `${contested} conflicts out of ${pairs}`);
});
