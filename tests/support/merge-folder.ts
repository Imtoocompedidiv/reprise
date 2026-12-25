/**
 * Merges every NAME-base.xlsx of a folder with NAME-a.xlsx and NAME-b.xlsx into NAME-merged.xlsx, and says
 * in merges.json what happened to each: `node tests/support/merge-folder.ts folder`.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeWorkbooks, writeMerge } from "../../src/engine/index.ts";

const [folder] = process.argv.slice(2), report: Record<string, object> = {};
let computed = 0, unknown = 0;
for (const file of readdirSync(folder).filter((f) => f.endsWith("-base.xlsx"))) {
  const name = file.slice(0, -"-base.xlsx".length);
  try {
    const [base, a, b] = ["base", "a", "b"].map((side) => ({ name: side, bytes: new Uint8Array(readFileSync(join(folder, `${name}-${side}.xlsx`))) }));
    const merge = await mergeWorkbooks(base, a, b), { bytes, ...rest } = await writeMerge(merge);
    writeFileSync(join(folder, `${name}-merged.xlsx`), bytes);
    computed += rest.computed;
    unknown += rest.unknown;
    report[name] = { ...rest, conflicts: merge.pending.map((c) => c.id) };
  } catch (problem) {
    report[name] = { error: problem instanceof Error ? `${"code" in problem ? problem.code : problem.stack}: ${problem.message}` : String(problem) };
  }
}
writeFileSync(join(folder, "merges.json"), JSON.stringify(report));
console.log(`${Object.keys(report).length} merges, ${computed} values computed, ${unknown} left to the spreadsheet`);
