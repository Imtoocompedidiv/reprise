/**
 * A workbook described without addresses. Rows, columns and sheets have identities, and formulas point to
 * identities, so an edit made on one side can be made again on the result of the edits of the other side.
 * That gives the right merge without merging anything. Written to a file, it is what the engine must find.
 */
import { offsetFormula } from "../../src/engine/grid.ts";
import { columnName } from "../../src/engine/refs.ts";
import { pack, writeZip } from "../../src/engine/zip.ts";

export interface Ref {
  sheet: number;
  row: number;
  column: number;
  /** Last cell of a range. */
  toRow?: number;
  toColumn?: number;
  absolute?: boolean;
}
export type Content = string | number | boolean | { formula: (string | Ref)[] };
export interface Look {
  bold?: boolean;
  fill?: string;
  code?: string;
  border?: boolean;
}
/** Something that covers cells: a validation, a conditional format, a merged area. */
export interface Area {
  kind: "validation" | "format" | "merge";
  first: [row: number, column: number];
  last: [row: number, column: number];
  text: string;
}
export interface ModelSheet {
  id: number;
  name: string;
  rows: number[];
  columns: number[];
  cells: Map<string, Content>;
  looks: Map<string, Look>;
  heights: Map<number, number>;
  areas: Area[];
}
export interface Model {
  sheets: ModelSheet[];
  names: { name: string; ref: Ref }[];
}
export const at = (row: number, column: number) => `${row}:${column}`;

export function copy(m: Model): Model {
  return {
    names: m.names.map((n) => ({ name: n.name, ref: { ...n.ref } })),
    sheets: m.sheets.map((s) => ({
      ...s, rows: [...s.rows], columns: [...s.columns], looks: new Map([...s.looks].map(([k, v]) => [k, { ...v }])), heights: new Map(s.heights),
      cells: new Map([...s.cells].map(([k, v]) => [k, typeof v === "object" ? { formula: v.formula.map((p) => (typeof p === "string" ? p : { ...p })) } : v])),
      areas: s.areas.map((a) => ({ ...a, first: [...a.first], last: [...a.last] })),
    })),
  };
}
export function* references(m: Model): Generator<Ref> {
  for (const n of m.names) yield n.ref;
  for (const s of m.sheets) for (const c of s.cells.values()) if (typeof c === "object") for (const p of c.formula) if (typeof p !== "string") yield p;
}

/** Removes rows. Ranges that ended on them fall back on their neighbours inside the range, as in a spreadsheet. */
export function removeRows(m: Model, s: ModelSheet, gone: number[]) {
  const inside = (row: number, limit: number, step: number) => {
    let i = s.rows.indexOf(row);
    const end = s.rows.indexOf(limit);
    while (gone.includes(s.rows[i]) && i !== end) i += step;
    return s.rows[i];
  };
  for (const r of references(m)) {
    if (r.sheet !== s.id || r.toRow === undefined) continue;
    [r.row, r.toRow] = [inside(r.row, r.toRow, 1), inside(r.toRow, r.row, -1)];
  }
  for (const a of s.areas) [a.first[0], a.last[0]] = [inside(a.first[0], a.last[0], 1), inside(a.last[0], a.first[0], -1)];
  s.areas = s.areas.filter((a) => !gone.includes(a.first[0]));
  s.rows = s.rows.filter((r) => !gone.includes(r));
}
export function insertAfter(list: number[], after: number, items: number[]) {
  list.splice(list.indexOf(after) + 1, 0, ...items);
}
export function moveAfter(list: number[], items: number[], after: number) {
  for (const i of items) list.splice(list.indexOf(i), 1);
  insertAfter(list, after, items);
}

// Writing ----------------------------------------------------------------------------------------------

const quote = (name: string) => (/^[A-Za-z_][\w.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) ? name : `'${name.replaceAll("'", "''")}'`);
export function writeRef(m: Model, home: ModelSheet | undefined, r: Ref): string {
  const s = m.sheets.find((x) => x.id === r.sheet);
  if (!s) return "#REF!";
  const cell = (row: number, column: number) => {
    const [y, x] = [s.rows.indexOf(row), s.columns.indexOf(column)], d = r.absolute ? "$" : "";
    return y < 0 || x < 0 ? undefined : `${d}${columnName(x + 1)}${d}${y + 1}`;
  };
  const first = cell(r.row, r.column), last = r.toRow === undefined ? undefined : cell(r.toRow, r.toColumn!);
  const text = first && (r.toRow === undefined ? first : last && `${first}:${last}`);
  return text ? `${s === home ? "" : `${quote(s.name)}!`}${text}` : "#REF!";
}
export const writeContent = (m: Model, s: ModelSheet, c: Content): string | number | boolean =>
  typeof c === "object" ? `=${c.formula.map((p) => (typeof p === "string" ? p : writeRef(m, s, p))).join("")}` : c;

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RELATION = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export interface Dialect {
  /** Texts in the cells instead of a shared table. */
  inline?: boolean;
  /** Formulas copied downwards written as shared formulas. */
  shared?: boolean;
  /** Order of the formats in the table of styles, so that equal formats have other numbers in other files. */
  shuffle?: number;
}
/** Finds formulas that are copies of the one above, and writes them the way Excel does. */
function shareFormulas(m: Model, s: ModelSheet): Map<string, string> {
  const out = new Map<string, string>();
  let si = 0;
  s.columns.forEach((column, x) => {
    const text = (y: number) => {
      const c = s.cells.get(at(s.rows[y], column));
      return typeof c === "object" ? String(writeContent(m, s, c)).slice(1) : undefined;
    };
    for (let y = 0; y < s.rows.length; ) {
      const first = text(y), from = y++;
      if (first === undefined) continue;
      while (y < s.rows.length && text(y) === offsetFormula(first, y - from, 0)) y++;
      if (y - from < 2) continue;
      for (let k = from; k < y; k++) out.set(at(s.rows[k], column), k === from ? `<f t="shared" ref="${columnName(x + 1)}${from + 1}:${columnName(x + 1)}${y}" si="${si}">${escape(first)}</f>` : `<f t="shared" si="${si}"/>`);
      si++;
    }
  });
  return out;
}
/** Writes a model as an .xlsx file. */
export async function writeModel(m: Model, dialect: Dialect = {}): Promise<Uint8Array> {
  const texts = new Map<string, number>(), looks = new Map<string, number>([["{}", 0]]), list: Look[] = [{}];
  if (dialect.shuffle) {
    // Unused formats in front move every number.
    for (let i = 0; i < dialect.shuffle; i++) looks.set(`unused ${i}`, list.push({ code: `0.${"0".repeat(i + 1)}` }) - 1);
  }
  const styleOf = (look: Look | undefined) => {
    const key = JSON.stringify([look?.bold, look?.fill, look?.code, look?.border]);
    if (!look || !Object.values(look).some(Boolean)) return 0;
    if (!looks.has(key)) looks.set(key, list.push(look) - 1);
    return looks.get(key)!;
  };
  const parts = new Map<string, string>();
  m.sheets.forEach((s, index) => {
    let rows = "";
    const shared = dialect.shared ? shareFormulas(m, s) : new Map<string, string>();
    s.rows.forEach((row, y) => {
      let cells = "";
      s.columns.forEach((column, x) => {
        const c = s.cells.get(at(row, column)), style = styleOf(s.looks.get(at(row, column)));
        if (c === undefined && !style) return;
        const address = `${columnName(x + 1)}${y + 1}`, start = `<c r="${address}"${style ? ` s="${style}"` : ""}`;
        if (c === undefined) cells += `${start}/>`;
        else if (typeof c === "object") cells += `${start}>${shared.get(at(row, column)) ?? `<f>${escape(String(writeContent(m, s, c)).slice(1))}</f>`}</c>`;
        else if (typeof c === "number") cells += `${start}><v>${c}</v></c>`;
        else if (typeof c === "boolean") cells += `${start} t="b"><v>${c ? 1 : 0}</v></c>`;
        else if (dialect.inline) cells += `${start} t="inlineStr"><is><t xml:space="preserve">${escape(c)}</t></is></c>`;
        else {
          if (!texts.has(c)) texts.set(c, texts.size);
          cells += `${start} t="s"><v>${texts.get(c)}</v></c>`;
        }
      });
      const height = s.heights.get(row);
      if (cells || height) rows += `<row r="${y + 1}"${height ? ` ht="${height}" customHeight="1"` : ""}>${cells}</row>`;
    });
    const areas = (kind: Area["kind"]) => s.areas.filter((a) => a.kind === kind).map((a) => [a, writeRef(m, s, { sheet: s.id, row: a.first[0], column: a.first[1], toRow: a.last[0], toColumn: a.last[1] })] as const);
    const merges = areas("merge").map(([, ref]) => `<mergeCell ref="${ref}"/>`), validations = areas("validation").map(([a, ref]) => `<dataValidation type="list" allowBlank="1" sqref="${ref}"><formula1>${escape(a.text)}</formula1></dataValidation>`);
    const formats = areas("format").map(([a, ref], i) => `<conditionalFormatting sqref="${ref}"><cfRule type="cellIs" dxfId="0" priority="${i + 1}" operator="greaterThan"><formula>${escape(a.text)}</formula></cfRule></conditionalFormatting>`);
    parts.set(`xl/worksheets/sheet${index + 1}.xml`, `${HEAD}<worksheet ${NS}><sheetData>${rows}</sheetData>` +
      (merges.length ? `<mergeCells count="${merges.length}">${merges.join("")}</mergeCells>` : "") + formats.join("") +
      (validations.length ? `<dataValidations count="${validations.length}">${validations.join("")}</dataValidations>` : "") + "</worksheet>");
  });
  const names = m.names.map((n) => `<definedName name="${n.name}">${escape(writeRef(m, undefined, { ...n.ref, absolute: true }))}</definedName>`).join("");
  parts.set("xl/workbook.xml", `${HEAD}<workbook ${NS} xmlns:r="${RELATION}"><sheets>${m.sheets.map((s, i) => `<sheet name="${escape(s.name)}" sheetId="${s.id}" r:id="rId${i + 1}"/>`).join("")}</sheets>${names ? `<definedNames>${names}</definedNames>` : ""}</workbook>`);
  const codes = list.map((l, i) => (l.code ? `<numFmt numFmtId="${164 + i}" formatCode="${escape(l.code)}"/>` : "")).filter(Boolean);
  parts.set("xl/styles.xml", `${HEAD}<styleSheet ${NS}>${codes.length ? `<numFmts count="${codes.length}">${codes.join("")}</numFmts>` : ""}` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    `<fills count="${2 + list.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${list.map((l) => (l.fill ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${l.fill}"/></patternFill></fill>` : "<fill><patternFill/></fill>")).join("")}</fills>` +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${list.length}">${list.map((l, i) => `<xf numFmtId="${l.code ? 164 + i : 0}" fontId="${l.bold ? 1 : 0}" fillId="${l.fill ? 2 + i : 0}" borderId="${l.border ? 1 : 0}" xfId="0"/>`).join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font></dxf></dxfs></styleSheet>');
  if (texts.size) parts.set("xl/sharedStrings.xml", `${HEAD}<sst ${NS} count="${texts.size}" uniqueCount="${texts.size}">${[...texts.keys()].map((t) => `<si><t xml:space="preserve">${escape(t)}</t></si>`).join("")}</sst>`);
  const relations = [...m.sheets.map((_, i) => ["worksheet", `worksheets/sheet${i + 1}.xml`]), ["styles", "styles.xml"], ...(texts.size ? [["sharedStrings", "sharedStrings.xml"]] : [])];
  parts.set("xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relations.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${RELATION}/${type}" Target="${target}"/>`).join("")}</Relationships>`);
  parts.set("_rels/.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATION}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  const types = [["/xl/workbook.xml", "sheet.main+xml"], ...m.sheets.map((_, i) => [`/xl/worksheets/sheet${i + 1}.xml`, "worksheet+xml"]), ["/xl/styles.xml", "styles+xml"], ...(texts.size ? [["/xl/sharedStrings.xml", "sharedStrings+xml"]] : [])];
  parts.set("[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types.map(([name, t]) => `<Override PartName="${name}" ContentType="${type}${t}"/>`).join("")}</Types>`);
  const entries = [];
  for (const [name, text] of [...parts].reverse()) entries.push(await pack(name, new TextEncoder().encode(text)));
  return writeZip(entries);
}
