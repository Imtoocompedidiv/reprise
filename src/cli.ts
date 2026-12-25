/** Command line, and merge driver for git. */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { WorkbookError } from "./engine/errors.ts";
import { mergeWorkbooks, writeMerge } from "./engine/index.ts";
import { describeConflict } from "./engine/inspect.ts";

const USAGE = `Usage: node src/cli.ts [options] BASE A B

Merges two workbooks that come from the same one. Prints the conflicts, if any.

  -o, --output FILE   where to write the merged workbook
  --take a|b          settle every conflict in favour of one side
  --git               act as a merge driver for git: write the result over A

Exit code: 0 when nothing is left to settle, 1 when conflicts remain (a cell in
conflict then holds what the base had, and a row that one side removed is still
there), 2 when a file cannot be read.

As a driver for git:
  git config merge.reprise.driver "node /path/to/reprise/src/cli.ts --git %O %A %B"
  echo "*.xlsx merge=reprise" >> .gitattributes`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { output: { type: "string", short: "o" }, take: { type: "string" }, git: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length !== 3 || (values.take && values.take !== "a" && values.take !== "b")) {
    console.error(USAGE);
    return 2;
  }
  const [base, a, b] = positionals.map((path) => ({ name: basename(path), bytes: new Uint8Array(readFileSync(path)) }));
  const merge = await mergeWorkbooks(base, a, b);
  // Settling one conflict can raise another, such as a cell in a row that was going to disappear.
  if (values.take) for (let left = merge.pending; left.length; left = merge.pending) merge.choose(left.map((c) => c.id), values.take as "a" | "b");
  const { pending } = merge;
  for (const c of pending) console.error(`conflict  ${describeConflict(merge, c)}`);
  const { bytes, notices } = await writeMerge(merge);
  for (const n of notices) console.error(`note      ${n.sheet === undefined ? "" : `${merge.sheets[n.sheet].name}: `}${NOTES[n.code](n.about)}`);
  const output = values.git ? positionals[1] : values.output;
  if (output) writeFileSync(output, bytes);
  const [x, y] = merge.counts;
  console.error(`${x.cells} cells changed by A, ${y.cells} by B, ${pending.length} conflict${pending.length === 1 ? "" : "s"}${output ? `, written to ${output}` : ""}`);
  return pending.length ? 1 : 0;
}
const NOTES = {
  "kept-a": (about: string) => `${about} was changed on both sides, the version of A is kept`,
  "not-carried": (about: string) => `${about} of B is not carried over`,
  "covered": (about: string) => `${about} holds a value under merged cells`,
  "thread": () => "threaded comments of B are carried over as notes",
};

try {
  process.exitCode = await main();
} catch (problem) {
  if (!(problem instanceof WorkbookError) && !(problem instanceof Error && ("code" in problem))) throw problem;
  console.error(`${problem instanceof WorkbookError && problem.file ? `${problem.file}: ` : ""}${problem.message}`);
  process.exitCode = 2;
}
