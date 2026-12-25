/** Time and memory on large sheets: `node scripts/benchmark.ts 50000`. */
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { largeCase } from "../tests/support/large.ts";

const size = Number(process.argv[2] ?? 50000), files = await largeCase(size);
globalThis.gc?.();
const before = process.memoryUsage().rss;
let peak = before;
const start = performance.now();
const merge = await mergeWorkbooks({ name: "base", bytes: files.base }, { name: "a", bytes: files.a }, { name: "b", bytes: files.b });
const merged = performance.now();
peak = Math.max(peak, process.memoryUsage().rss);
const { bytes, computed, unknown } = await writeMerge(merge);
const written = performance.now();
peak = Math.max(peak, process.memoryUsage().rss);
console.log(JSON.stringify({
  rows: size, cells: merge.books[0].sheets[0].grid.content.length, megabytes: +(files.base.length / 1e6).toFixed(2),
  readAndMergeMs: Math.round(merged - start), writeMs: Math.round(written - merged), peakMegabytes: Math.round(peak / 1e6), addedMegabytes: Math.round((peak - before) / 1e6),
  changes: merge.counts, conflicts: merge.pending.length, computed, unknown, output: bytes.length,
}));
