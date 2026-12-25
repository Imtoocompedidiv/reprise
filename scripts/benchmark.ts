/**
 * Time and memory on large sheets: `node scripts/benchmark.ts 10000 50000`. Each measure is taken three
 * times in a process of its own, and the middle one is printed.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { largeCase } from "../tests/support/large.ts";

const args = process.argv.slice(2);
if (args[0] === "one") {
  const files = args.slice(1).map((path) => ({ name: path, bytes: new Uint8Array(readFileSync(path)) }));
  const start = performance.now();
  const merge = await mergeWorkbooks(files[0], files[1], files[2]);
  const merged = performance.now();
  await writeMerge(merge);
  const written = performance.now();
  const cells = merge.books[0].sheets[0].grid.content.length;
  console.log(JSON.stringify({ cells, conflicts: merge.pending.length, merge: merged - start, write: written - merged, memory: process.resourceUsage().maxRSS / 1024 }));
} else {
  console.log(`${cpus()[0].model}, Node ${process.version}`);
  for (const rows of args.length ? args.map(Number) : [50000]) {
    const folder = mkdtempSync(join(tmpdir(), "reprise-")), files = await largeCase(rows);
    const paths = Object.entries(files).map(([name, bytes]) => {
      const path = join(folder, `${name}.xlsx`);
      writeFileSync(path, bytes);
      return path;
    });
    const measure = () => JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), "one", ...paths], { encoding: "utf8" }));
    const runs = [measure(), measure(), measure()];
    const middle = (what: string) => runs.map((r) => r[what] as number).sort((x, y) => x - y)[1];
    console.log(`${rows} rows, ${runs[0].cells} cells, ${(files.base.length / 1e6).toFixed(1)} MB: read and merged in ${(middle("merge") / 1000).toFixed(1)} s, recalculated and written in ${(middle("write") / 1000).toFixed(1)} s, ${Math.round(middle("memory"))} MB of memory at most, ${runs[0].conflicts} conflicts`);
    rmSync(folder, { recursive: true });
  }
}
