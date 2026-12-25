/**
 * Random merges as files, for other programs.
 *     node tests/support/export.ts write folder count seed    base, A, B and the expected workbook
 *     node tests/support/export.ts merge folder               merges every case found there
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeWorkbooks, writeMerge } from "../../src/engine/index.ts";
import { makeCase } from "./cases.ts";
import { writeModel } from "./model.ts";

const [mode, folder, count = "100", first = "1"] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
if (mode === "write")
  for (let seed = Number(first); seed < Number(first) + Number(count); seed++) {
    const c = makeCase(seed);
    const files = { base: await writeModel(c.base), a: await writeModel(c.a, { shared: true }), b: await writeModel(c.b, { inline: true, shuffle: 2 }), expected: await writeModel(c.merged) };
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(folder, `${seed}-${name}.xlsx`), bytes);
  }
else {
  let computed = 0, unknown = 0, cases = 0;
  for (const file of readdirSync(folder).filter((f) => f.endsWith("-base.xlsx"))) {
    const seed = file.slice(0, -"-base.xlsx".length);
    // Every other case starts from files that LibreOffice wrote: other markup, and values next to the formulas.
    const [base, a, b] = ["base", "a", "b"].map((name) => {
      const saved = join(folder, "recalculated", `${seed}-${name}.xlsx`);
      return { name, bytes: new Uint8Array(readFileSync(Number(seed) % 2 && existsSync(saved) ? saved : join(folder, `${seed}-${name}.xlsx`))) };
    });
    const written = await writeMerge(await mergeWorkbooks(base, a, b));
    computed += written.computed;
    unknown += written.unknown;
    cases++;
    writeFileSync(join(folder, `${seed}-merged.xlsx`), written.bytes);
  }
  console.log(`${cases} merges, ${computed} values computed, ${unknown} left to the spreadsheet`);
}
