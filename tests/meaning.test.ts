/** What counts as a change and what counts as a conflict, on tables small enough to be read. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { describeConflict } from "../src/engine/inspect.ts";
import { address } from "../src/engine/refs.ts";
import { pack, writeZip } from "../src/engine/zip.ts";
import { readPlain } from "./support/read.ts";

type Table = (string | number | undefined)[][];
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", PACKAGE = "http://schemas.openxmlformats.org/package/2006", OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const _ = undefined;

/** The smallest workbook that holds a table. Texts that start with "=" are formulas. */
async function workbook(table: Table): Promise<Uint8Array> {
  const cell = (v: string | number | undefined, r: number, c: number) => {
    const at = address(r + 1, c + 1);
    if (v === undefined) return "";
    if (typeof v === "number") return `<c r="${at}"><v>${v}</v></c>`;
    return v.startsWith("=") ? `<c r="${at}"><f>${v.slice(1)}</f></c>` : `<c r="${at}" t="inlineStr"><is><t>${v}</t></is></c>`;
  };
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/book.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/officeDocument" Target="book.xml"/></Relationships>`,
    "book.xml": `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets><sheet name="Sheet" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "_rels/book.xml.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/worksheet" Target="sheet.xml"/></Relationships>`,
    "sheet.xml": `<worksheet xmlns="${MAIN}"><sheetData>${table.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("")}</sheetData></worksheet>`,
  };
  return writeZip(await Promise.all(Object.entries(parts).map(([name, text]) => pack(name, new TextEncoder().encode(text)))));
}

/** Merges both ways round, and checks the result and the conflicts of each. */
async function check(base: Table, a: Table, b: Table, wanted: Table, conflicts: string[] = []) {
  const [o, x, y] = await Promise.all([base, a, b].map(workbook));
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
