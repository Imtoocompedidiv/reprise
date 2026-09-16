import { performance } from "node:perf_hooks";
import { makeWorkbook, type Item } from "./fixtures";
import { analyze } from "../src/core/analyze";
import { readWorkbook, guessMapping } from "../src/core/workbook";
import { exportWorkbook } from "../src/core/export";
import { ROLES, type Mapping, type Role, type Workbook, type Decisions } from "../src/core/types";
for (const count of [1000, 2500]) {
  const items: Item[] = Array.from({ length: count }, (_, i) => ({
    code: `P${i}`,
    description: `Ouvrage ${i} fourniture et pose`,
    unit: "m²",
    quantity: String(5 + (i % 100)),
    price: String(10 + (i % 80)) + ".25",
  }));
  const buffers = {
    base: makeWorkbook(items),
    offer: makeWorkbook(items, { priced: true }),
    target: makeWorkbook([...items].reverse()),
  };
  const books = {} as Record<Role, Workbook>,
    mappings = {} as Record<Role, Mapping>,
    start = performance.now();
  for (const role of ROLES) {
    books[role] = await readWorkbook(buffers[role]);
    mappings[role] = { ...guessMapping(books[role]), end: 7 + count };
  }
  const parsed = performance.now(),
    a = await analyze(books, mappings),
    analyzed = performance.now();
  if (a.proposals.some((p) => p.status !== "ready" || p.target.code !== p.base?.code))
    throw new Error("Correspondance incorrecte.");
  const decisions: Decisions = Object.fromEntries(
    a.proposals.map((p) => [p.id, { fingerprint: p.fingerprint, mode: "reuse" }]),
  );
  const { report } = await exportWorkbook(books, a, decisions),
    end = performance.now();
  console.log(
    JSON.stringify({
      rows: count,
      readMs: Math.round(parsed - start),
      matchMs: Math.round(analyzed - parsed),
      exportAndVerifyMs: Math.round(end - analyzed),
      writes: report.writes.length,
      formulas: report.preservedFormulas,
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
    }),
  );
}
