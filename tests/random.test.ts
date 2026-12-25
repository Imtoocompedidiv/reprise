/**
 * Thousands of random merges whose right answer is known by construction (see support/cases.ts).
 * CASES sets their number and SEED the first one: `SEED=1234 CASES=1 node --test tests/random.test.ts`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { makeCase } from "./support/cases.ts";
import { copy, type Dialect, type Model, writeModel } from "./support/model.ts";
import { plainOf, readPlain } from "./support/read.ts";

const first = Number(process.env.SEED ?? 1), count = Number(process.env.CASES ?? 300);
const dialects: Dialect[] = [{}, { shared: true }, { inline: true, shuffle: 3 }, { shared: true, shuffle: 7 }];

test(`${count} random merges from seed ${first}`, async () => {
  let conflicts = 0, edits = 0;
  const failures: string[] = [];
  for (let seed = first; seed < first + count; seed++) {
    const c = makeCase(seed);
    edits += c.log.length;
    conflicts += c.conflicts.length;
    const write = (m: Model, k: number) => writeModel(m, dialects[(seed + k) % dialects.length]);
    const [base, a, b] = [await write(c.base, 0), await write(c.a, 0), await write(c.b, seed % 5 ? 0 : 1)];
    const say = () => `seed ${seed}\n${c.log.join("\n")}`;
    try {
      const merge = await mergeWorkbooks({ name: "base", bytes: base }, { name: "a", bytes: a }, { name: "b", bytes: b });
      assert.equal(merge.pending.length, c.conflicts.length, `${merge.pending.map((p) => p.id)} pending`);
      assert.deepEqual(await readPlain((await writeMerge(merge)).bytes), plainOf(c.merged));
      // The same cells when the two sides are exchanged.
      const other = await mergeWorkbooks({ name: "base", bytes: base }, { name: "b", bytes: b }, { name: "a", bytes: a });
      assert.deepEqual(await readPlain((await writeMerge(other)).bytes), plainOf(c.merged));
      // Choosing B everywhere gives the values of B.
      if (c.conflicts.length) {
        for (const p of merge.pending) merge.choose(p.id, "b");
        assert.equal(merge.pending.length, 0);
        const chosen = copy(c.merged);
        for (const { sheet, row, column } of c.conflicts) {
          const find = (m: Model) => m.sheets.find((s) => s.id === sheet)!.cells;
          find(chosen).set(`${row}:${column}`, find(c.b).get(`${row}:${column}`)!);
        }
        assert.deepEqual(await readPlain((await writeMerge(merge)).bytes), plainOf(chosen));
      }
    } catch (problem) {
      failures.push(`${say()}\n${problem instanceof Error ? (problem.stack ?? problem.message).slice(0, 1800) : problem}`);
      if (failures.length >= Number(process.env.SHOW ?? 3)) break;
    }
  }
  assert.equal(failures.length, 0, `\n${failures.join("\n\n")}`);
  console.log(`${count} merges, ${edits} edits, ${conflicts} conflicts, seeds ${first} to ${first + count - 1}`);
});
