/**
 * Damaged files. Whatever happened to a workbook, the merge gives a workbook or a reason, never a crash and
 * never an endless loop. SEED and CASES choose the damages.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WorkbookError } from "../src/engine/errors.ts";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { encode } from "../src/engine/xml.ts";
import { pack, readZip, unpack, writeZip } from "../src/engine/zip.ts";
import { Random } from "./support/random.ts";

const first = Number(process.env.SEED ?? 1), count = Number(process.env.CASES ?? 300);
const read = (name: string) => ({ name, bytes: new Uint8Array(readFileSync(new URL(`../public/examples/${name}.xlsx`, import.meta.url))) });
const [base, a, b] = ["fair-budget", "fair-budget-lise", "fair-budget-omar"].map(read);

/** Cuts, repeats or replaces a piece of a text. */
function harm(text: string, random: Random): string {
  const at = random.int(0, text.length - 1), size = random.chance(0.5) ? random.int(1, 12) : random.int(1, 400);
  const piece = random.pick(["", text.slice(at, at + size).repeat(2), "0", "-1", "99999999999", "1e400", "<", "&", "\0", "\u{1f9f5}", "XFE1048577", "</c>", 'r="A1"', "<!DOCTYPE x>", "NaN"]);
  return text.slice(0, at) + piece + text.slice(at + size);
}
async function damage(bytes: Uint8Array, random: Random): Promise<Uint8Array> {
  if (random.chance(0.25)) {
    const out = random.chance(0.3) ? bytes.slice(0, random.int(0, bytes.length)) : bytes.slice();
    for (let k = random.int(1, 6); k && out.length; k--) out[random.int(0, out.length - 1)] = random.int(0, 255);
    return out;
  }
  // The archive is sound and a part of it is not: what a careless program would write.
  const entries = readZip(bytes), path = random.pick([...entries.keys()].filter((name) => /\.(xml|rels|vml)$/.test(name)));
  const text = new TextDecoder().decode(await unpack(entries.get(path)!));
  entries.set(path, await pack(path, encode(random.chance(0.05) ? "" : harm(random.chance(0.5) ? harm(text, random) : text, random))));
  if (random.chance(0.05)) entries.delete(random.pick([...entries.keys()]));
  return writeZip(entries.values());
}

test(`${count} damaged workbooks from seed ${first}`, async () => {
  const failures: string[] = [];
  let merged = 0;
  for (let seed = first; seed < first + count; seed++) {
    const random = new Random(seed), files: { name: string; bytes: Uint8Array }[] = [base, a, b], at = random.int(0, 2);
    files[at] = { ...files[at], bytes: await damage(files[at].bytes, random) };
    try {
      const [o, x, y] = files, { bytes } = await writeMerge(await mergeWorkbooks(o, x, y));
      merged++;
      // What is written can be read again.
      const again = { name: "merged", bytes };
      await mergeWorkbooks(again, again, again);
    } catch (problem) {
      if (!(problem instanceof WorkbookError)) failures.push(`seed ${seed}: ${(problem as Error).stack?.split("\n").slice(0, 4).join("\n")}`);
    }
  }
  console.log(`${merged} merged, ${count - merged} refused`);
  assert.equal(failures.length, 0, `${failures.length} failures\n${failures.slice(0, 12).join("\n")}`);
});
