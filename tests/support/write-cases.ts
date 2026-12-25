/** Writes random cases for other programs: `node tests/support/write-cases.ts folder count seed`. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCase } from "./cases.ts";
import { writeModel } from "./model.ts";

const [folder, count, first] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
for (let seed = Number(first); seed < Number(first) + Number(count); seed++) {
  const c = makeCase(seed);
  const files = { base: await writeModel(c.base), a: await writeModel(c.a, { shared: true }), b: await writeModel(c.b, { inline: true, shuffle: 2 }), expected: await writeModel(c.merged) };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(folder, `${seed}-${name}.xlsx`), bytes);
}
