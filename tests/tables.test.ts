/**
 * Tables of Excel. It refuses a file where a column is not called what its header says, where two columns
 * share a name or where a header is a number, and a formula that names a column must find it. The merged
 * files go to the folder KEEP, if there is one, to be opened by Excel itself (scripts/excel.ps1).
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import type { Choice } from "../src/engine/merge.ts";
import { Context, readWorkbook } from "../src/engine/workbook.ts";
import { type Table, workbook } from "./support/book.ts";
import { readPlain } from "./support/read.ts";

/** Five rows make the table, and a formula below reads its second column. */
const list = (titles: (string | undefined)[], change?: (rows: Table) => void): Table => {
  const rows: Table = [titles, ["Rope", 4], ["Glue", 6], ["Paint", 9], ["Sand", 3], [], ["Total", `=SUM(T[${titles[1]}])`]];
  change?.(rows);
  return rows;
};
let kept = 0;
/** Merges, settles all the conflicts in the same way, and gives the titles and the cells of the file. */
async function merged(base: Table, a: Table, b: Table, choice?: Choice) {
  const [o, x, y] = await Promise.all([base, a, b].map((rows) => workbook(rows, 5)));
  const merge = await mergeWorkbooks({ name: "base", bytes: o }, { name: "a", bytes: x }, { name: "b", bytes: y });
  const conflicts = merge.pending.length;
  if (choice) merge.choose(merge.pending.map((c) => c.id), choice);
  const { bytes } = await writeMerge(merge), { cells } = (await readPlain(bytes)).sheets[0];
  if (process.env.KEEP) writeFileSync(join(process.env.KEEP, `table-${++kept}.xlsx`), bytes);
  const [table] = (await readWorkbook(bytes, "", new Context())).sheets[0].tables, names = table.columns.map((c) => c.name);
  assert.deepEqual(names.map((_, i) => cells[`${"ABCDEF"[i]}1`]), names, "the table and its headers");
  assert.equal(new Set(names.map((name) => name.toLowerCase())).size, names.length, "each name once");
  return { conflicts, names, cells };
}
const base = list(["Item", "Price"]);

test("formulas of one side follow the column that the other side renamed", async () => {
  const more = list(["Item", "Price"], (rows) => rows.push(["Highest", "=MAX(T[Price])"]));
  for (const [a, b] of [[list(["Item", "Cost"]), more], [more, list(["Item", "Cost"])]]) {
    const { conflicts, names, cells } = await merged(base, a, b);
    assert.deepEqual([conflicts, names, cells.B7, cells.B8], [0, ["Item", "Cost"], "=SUM(T[Cost])", "=MAX(T[Cost])"]);
  }
});

test("a column that both sides renamed is called what was chosen, in formulas too", async () => {
  const [a, b] = [list(["Item", "Cost"]), list(["Item", "Amount"])];
  for (const [choice, name] of [[undefined, "Price"], ["a", "Cost"], ["b", "Amount"], [{ text: "Price [€]" }, "Price [€]"], [{ text: "2026" }, "2026"]] as [Choice | undefined, string][]) {
    const { conflicts, names, cells } = await merged(base, a, b, choice);
    assert.deepEqual([conflicts, names, cells.B7], [1, ["Item", name], `=SUM(T[${name.replace(/[[\]]/g, "'$&")}])`]);
  }
});

test("two columns added under the same title get two names", async () => {
  const [a, b] = ["thin", "thick"].map((text) => list(["Item", "Price", "Notes"], (rows) => rows[1].push(text)));
  const { conflicts, names, cells } = await merged(base, a, b);
  assert.deepEqual([conflicts, names, cells.C2, cells.D2], [0, ["Item", "Price", "Notes", "Notes2"], "thick", "thin"]);
});
