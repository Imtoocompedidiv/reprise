/**
 * Time and memory on large sheets: `node scripts/benchmark.ts 50000`. The base has ten columns, two of
 * them formulas, and a total. A changes prices and adds rows, B moves, removes, adds and edits others.
 */
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { pack, writeZip } from "../src/engine/zip.ts";
import { Random } from "../tests/support/random.ts";

interface Row {
  id: number;
  label: string;
  quantity: number;
  price: number;
  note: string;
}
const WORDS = "wall floor door window paint tile roof beam pipe cable lamp stair frame joint panel screw glue sand brick stone".split(" ");
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.";

async function write(rows: Row[]): Promise<Uint8Array> {
  const texts = new Map<string, number>();
  const text = (t: string) => {
    if (!texts.has(t)) texts.set(t, texts.size);
    return `t="s"><v>${texts.get(t)}</v></c>`;
  };
  const out: string[] = [];
  rows.forEach((row, i) => {
    const r = i + 1;
    out.push(`<row r="${r}"><c r="A${r}"><v>${row.id}</v></c><c r="B${r}" ${text(row.label)}<c r="C${r}" ${text(WORDS[row.id % 20])}<c r="D${r}"><v>${row.quantity}</v></c><c r="E${r}"><v>${row.price}</v></c>` +
      `<c r="F${r}"><f>D${r}*E${r}</f><v>${row.quantity * row.price}</v></c><c r="G${r}"><f>ROUND(F${r}*1.2,2)</f><v>${Math.round(row.quantity * row.price * 120) / 100}</v></c><c r="H${r}" ${text(row.note)}<c r="I${r}"><v>${row.id % 7}</v></c><c r="J${r}" t="b"><v>${row.id % 2}</v></c></row>`);
  });
  out.push(`<row r="${rows.length + 2}"><c r="G${rows.length + 2}"><f>SUM(G1:G${rows.length})</f></c></row>`);
  const parts: Record<string, string> = {
    "[Content_Types].xml": `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${CT}sharedStrings+xml"/></Types>`,
    "_rels/.rels": `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${HEAD}<workbook ${NS} xmlns:r="${R}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `${HEAD}<worksheet ${NS}><sheetData>${out.join("")}</sheetData></worksheet>`,
    "xl/sharedStrings.xml": `${HEAD}<sst ${NS} count="${texts.size}" uniqueCount="${texts.size}">${[...texts.keys()].map((t) => `<si><t>${t}</t></si>`).join("")}</sst>`,
  };
  return writeZip(await Promise.all(Object.entries(parts).map(([name, t]) => pack(name, new TextEncoder().encode(t)))));
}

/** Three versions of a list, with edits in proportion to its length. */
export async function largeCase(size: number, seed = 1) {
  const random = new Random(seed);
  let id = 0;
  const make = (): Row => ({ id: ++id, label: `${random.pick(WORDS)} ${random.pick(WORDS)} ${random.int(1, 99999)}`, quantity: random.int(1, 500), price: random.int(100, 99999) / 100, note: random.chance(0.3) ? `see ${random.pick(WORDS)}` : "ok" });
  const base = Array.from({ length: size }, make);
  const a = base.map((row, i) => (i % 97 === 0 ? { ...row, price: random.int(100, 99999) / 100 } : row));
  for (let i = 0; i < size / 200; i++) a.splice(random.int(0, a.length), 0, make());
  let b = base.map((row, i) => (i % 89 === 1 ? { ...row, quantity: 1000 + (i % 13) } : i % 101 === 2 ? { ...row, label: `${row.label} (new)` } : row));
  for (let i = 0; i < size / 1000; i++) {
    const from = random.int(0, b.length - 20), block = b.splice(from, random.int(1, 8));
    b.splice(random.int(0, b.length), 0, ...block);
  }
  b = b.filter((_, i) => i % 211 !== 5);
  for (let i = 0; i < size / 200; i++) b.splice(random.int(0, b.length), 0, make());
  return { base: await write(base), a: await write(a), b: await write(b) };
}

if (import.meta.main) {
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
}
