/** Workbooks small enough to be read in a test. */
import { address } from "../../src/engine/refs.ts";
import { pack, writeZip } from "../../src/engine/zip.ts";

export type Table = (string | number | undefined)[][];
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", PACKAGE = "http://schemas.openxmlformats.org/package/2006", OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const type = (name: string) => `application/vnd.openxmlformats-officedocument.spreadsheetml.${name}+xml`;

/**
 * The smallest workbook that holds these cells. Texts that start with "=" are formulas. The first `named`
 * rows, if any, are a table called T, whose columns are numbered from left to right.
 */
export async function workbook(rows: Table, named = 0): Promise<Uint8Array> {
  const cell = (v: string | number | undefined, r: number, c: number) => {
    const at = address(r + 1, c + 1);
    if (v === undefined) return "";
    if (typeof v === "number") return `<c r="${at}"><v>${v}</v></c>`;
    return v.startsWith("=") ? `<c r="${at}"><f>${v.slice(1)}</f></c>` : `<c r="${at}" t="inlineStr"><is><t>${v}</t></is></c>`;
  };
  const titles = rows[0].filter((title) => title !== undefined), area = `A1:${address(named, titles.length)}`;
  const parts: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="${type("worksheet")}"/><Override PartName="/book.xml" ContentType="${type("sheet.main")}"/>${named ? `<Override PartName="/table.xml" ContentType="${type("table")}"/>` : ""}</Types>`,
    "_rels/.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/officeDocument" Target="book.xml"/></Relationships>`,
    "book.xml": `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets><sheet name="Sheet" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "_rels/book.xml.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/worksheet" Target="sheet.xml"/></Relationships>`,
    "sheet.xml": `<worksheet xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("")}</sheetData>${named ? '<tableParts count="1"><tablePart r:id="r1"/></tableParts>' : ""}</worksheet>`,
  };
  if (named) {
    parts["_rels/sheet.xml.rels"] = `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/table" Target="table.xml"/></Relationships>`;
    parts["table.xml"] = `<table xmlns="${MAIN}" id="1" name="T" displayName="T" ref="${area}"><autoFilter ref="${area}"/><tableColumns count="${titles.length}">${titles.map((title, i) => `<tableColumn id="${i + 1}" name="${title}"/>`).join("")}</tableColumns></table>`;
  }
  return writeZip(await Promise.all(Object.entries(parts).map(([name, text]) => pack(name, new TextEncoder().encode(text)))));
}
