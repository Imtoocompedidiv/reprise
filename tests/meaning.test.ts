/** What counts as a change and what counts as a conflict, on tables small enough to be read. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { describeConflict } from "../src/engine/inspect.ts";
import { address } from "../src/engine/refs.ts";
import { pack, readZip, unpack, writeZip } from "../src/engine/zip.ts";
import { type Table, workbook } from "./support/book.ts";
import { readPlain } from "./support/read.ts";

const _ = undefined;

/** Merges both ways round, and checks the result and the conflicts of each. */
async function check(base: Table, a: Table, b: Table, wanted: Table, conflicts: string[] = []) {
  const [o, x, y] = await Promise.all([base, a, b].map((rows) => workbook(rows)));
  for (const swapped of [false, true]) {
    const merge = await mergeWorkbooks({ name: "base", bytes: o }, { name: "a", bytes: swapped ? y : x }, { name: "b", bytes: swapped ? x : y });
    const said = merge.pending.map((c) => describeConflict(merge, c));
    const exchange = (text: string) => (swapped ? text.replace(/\bA "(.*)", B "(.*)"/, 'A "$2", B "$1"').replace(/by ([AB]), used by [AB]/, (_all, by) => (by === "A" ? "by B, used by A" : "by A, used by B")) : text);
    assert.deepEqual(said, conflicts.map(exchange));
    const { cells } = (await readPlain((await writeMerge(merge)).bytes)).sheets[0];
    const expected = Object.fromEntries(wanted.flatMap((row, r) => row.flatMap((v, c) => (v === undefined ? [] : [[address(r + 1, c + 1), v]]))));
    assert.deepEqual(cells, Object.fromEntries(Object.entries(expected).sort(([p], [q]) => (p < q ? -1 : 1))));
  }
}
const list: Table = [["Item", "Price", "Number"], ["Rope", 4, 10], ["Glue", 6, 2], ["Paint", 9, 5], ["Sand", 3, 7], ["Total", "=SUM(B2:B5)"]];
const edit = (table: Table, change: (t: Table) => void) => {
  const copy = table.map((row) => [...row]);
  change(copy);
  return copy;
};

test("each side changes its own cells, in the same row too", () =>
  check(list, edit(list, (t) => (t[1][1] = 5)), edit(list, (t) => { t[1][2] = 11; t[3][1] = 8; }), edit(list, (t) => { t[1] = ["Rope", 5, 11]; t[3][1] = 8; })));

test("the same change on both sides is one change", () => check(list, edit(list, (t) => (t[1][1] = 5)), edit(list, (t) => (t[1][1] = 5)), edit(list, (t) => (t[1][1] = 5))));

test("two different changes of one cell are a conflict, and the cell keeps the base", () =>
  check(list, edit(list, (t) => (t[1][1] = 5)), edit(list, (t) => (t[1][1] = 7)), list, ['Sheet!B2: base "4", A "5", B "7"']));

test("a change follows its row when the other side sorts the table", () =>
  check(list, edit(list, (t) => (t[4][1] = 1)), [list[0], list[2], list[3], list[1], list[4], list[5]], [list[0], list[2], list[3], list[1], ["Sand", 1, 7], list[5]]));

test("a formula that followed inserted rows has not changed, and both insertions stretch it", () =>
  check(
    list,
    [list[0], list[1], ["Nails", 2, 90], ...list.slice(2, 5), ["Total", "=SUM(B2:B6)"]],
    [...list.slice(0, 4), ["Varnish", 12, 1], list[4], ["Total", "=SUM(B2:B6)"]],
    [list[0], list[1], ["Nails", 2, 90], list[2], list[3], ["Varnish", 12, 1], list[4], ["Total", "=SUM(B2:B7)"]],
  ));

test("a row removed by one side goes when the other side left it alone", () =>
  check(list, edit(list, (t) => (t[1][1] = 5)), [...list.slice(0, 2), ...list.slice(3, 5), ["Total", "=SUM(B2:B4)"]], [list[0], ["Rope", 5, 10], list[3], list[4], ["Total", "=SUM(B2:B4)"]]));

test("a row removed by one side and changed by the other is a conflict, and it stays meanwhile", () =>
  check(list, edit(list, (t) => (t[2][1] = 7)), [...list.slice(0, 2), ...list.slice(3, 5), ["Total", "=SUM(B2:B4)"]], edit(list, (t) => (t[2][1] = 7)), ["Sheet!row 3: removed by B, used by A"]));

test("two people who each add a column get two columns", () =>
  check(list, edit(list, (t) => { t[0][3] = "Shop"; t[1][3] = "Nord"; }), edit(list, (t) => { t[0][3] = "Aisle"; t[2][3] = 12; }),
    edit(list, (t) => { t[0].push("Aisle", "Shop"); t[1].push(_, "Nord"); t[2].push(12); })));

test("two people who write in the same free column, in other rows, share it", () =>
  check(list, edit(list, (t) => (t[1][3] = "check")), edit(list, (t) => (t[4][3] = "late")), edit(list, (t) => { t[1][3] = "check"; t[4][3] = "late"; })));

test("what a text cannot say in XML arrives as it was", () =>
  // The file writes a carriage return as _x000D_, and _x000D_ itself as _x005F_x000D_.
  check(list, edit(list, (t) => (t[1][0] = "Rope_x000D_\n10 m")), edit(list, (t) => (t[2][0] = "Glue _x005F_x000D_")), edit(list, (t) => { t[1][0] = "Rope\r\n10 m"; t[2][0] = "Glue _x000D_"; })));

test("columns that both sides added under the same title are one column, unless a row says two things", async () => {
  const note = (notes: (string | undefined)[]) => list.map((row, r) => [row[0], row[1], row[2], notes[r]]);
  await check(list, note(["Notes", "thin"]), note(["Notes", _, _, "white"]), note(["Notes", "thin", _, "white"]));
  await check(list, note(["Notes", "thin"]), note(["Notes", "thick"]), list.map((row, r) => [row[0], row[1], row[2], ...(["Notes", "thick"].slice(r, r + 1)), ...(["Notes", "thin"].slice(r, r + 1))]));
});

test("words in bold and reading guides go with their text, whatever the prefix that each file gives to its elements", async () => {
  const bold = '<r><rPr><b/></rPr><t>strong</t></r><r><t xml:space="preserve"> rope</t></r>', guide = '<t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh>';
  const [o, x] = [await workbook(list), await workbook(edit(list, (t) => (t[3][1] = 8)))];
  const entries = readZip(await workbook(edit(list, (t) => (t[1][0] = "Here")))), sheet = new TextDecoder().decode(await unpack(entries.get("sheet.xml")!));
  for (const inside of [bold, guide])
    for (const prefix of ["", "x:"]) {
      const plain = sheet.replace("<t>Here</t>", inside), own = prefix ? plain.replace(/<(\/?)(?=\w)/g, `<$1${prefix}`).replace("xmlns=", "xmlns:x=") : plain;
      entries.set("sheet.xml", await pack("sheet.xml", new TextEncoder().encode(own)));
      const y = writeZip(entries.values());
      for (const [a, b] of [[x, y], [y, x]]) {
        const { bytes } = await writeMerge(await mergeWorkbooks({ name: "base", bytes: o }, { name: "a", bytes: a }, { name: "b", bytes: b }));
        const merged = new TextDecoder().decode(await unpack(readZip(bytes).get("sheet.xml")!));
        assert.ok(merged.replaceAll(a === y ? prefix : "", "").includes(`<is>${inside}</is>`), merged);
      }
    }
});
