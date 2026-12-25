/** Reads a workbook into the shape the merge works on. The bytes of every part stay at hand. */
import { WorkbookError } from "./errors.ts";
import { Formulas } from "./formula.ts";
import { type Grid, readGrid, readText } from "./grid.ts";
import { Package, type Relation } from "./package.ts";
import { Formats, Stylesheet } from "./styles.ts";
import { Ints, Values } from "./values.ts";
import { attribute, child, childrenOf, type Element, flag, indexOf, parse, parseElement, prefixed, decodeString, readTag, startsWith, textOf } from "./xml.ts";

/** What the workbooks of one merge share, so that equal things have equal numbers. */
export class Context {
  readonly values = new Values();
  readonly formulas = new Formulas();
  readonly formats = new Formats();
}

export interface Sheet {
  name: string;
  id: number;
  index: number;
  state: string;
  path: string;
  element: Element;
  relations: Relation[];
  /** Chart sheets and dialogs have no cells. */
  hasCells: boolean;
  bytes: Uint8Array;
  root: Element;
  /** Top-level elements of the part, <sheetData> included but not read as a tree. */
  elements: Element[];
  data: Element;
  grid: Grid;
  tables: Table[];
}
export interface Table {
  path: string;
  relation: string;
  root: Element;
  bytes: Uint8Array;
  name: string;
  range: string;
  columns: { name: string; id: string; element: Element }[];
}
export interface DefinedName {
  name: string;
  /** Sheet it belongs to, or -1 for the whole workbook. */
  sheet: number;
  text: string;
  element: Element;
}
export interface SharedStrings {
  path: string;
  bytes: Uint8Array;
  root: Element;
  from: Int32Array;
  to: Int32Array;
  content: Int32Array;
}
export interface Workbook {
  name: string;
  original: Uint8Array;
  package: Package;
  path: string;
  bytes: Uint8Array;
  root: Element;
  sheets: Sheet[];
  names: DefinedName[];
  shared: SharedStrings | undefined;
  styles: Stylesheet;
  stylesPath: string | undefined;
  date1904: boolean;
}

const EMPTY_GRID = (): Grid => ({
  rows: 0, used: 0, width: 0, extent: 0, start: new Int32Array(2), column: new Int32Array(0), style: new Int32Array(0), content: new Int32Array(0),
  from: new Int32Array(0), to: new Int32Array(0), formulas: [], rowFrom: new Int32Array(2), rowTo: new Int32Array(2), rowElements: new Map(),
});

function readShared(path: string, bytes: Uint8Array, context: Context): SharedStrings {
  const root = readRoot(bytes);
  const from = new Ints(), to = new Ints(), content = new Ints();
  let at = root.open;
  if (root.to < 0)
    for (;;) {
      at = bytes.indexOf(60, at);
      if (at < 0) throw new WorkbookError("xml", path);
      if (bytes[at + 1] === 47) break;
      const item = parseElement(bytes, at);
      if (item.local === "si") {
        from.push(item.from);
        to.push(item.to);
        content.push(readText(bytes, item, context.values));
      }
      at = item.to;
    }
  root.close = root.to < 0 ? at : root.close;
  return { path, bytes, root, from: from.done(), to: to.done(), content: content.done() };
}

/** Reads the start tag of the root of a part. */
function readRoot(bytes: Uint8Array): Element {
  let at = bytes.indexOf(60);
  while (at >= 0 && (bytes[at + 1] === 63 || bytes[at + 1] === 33)) {
    if (bytes[at + 1] === 33 && bytes[at + 2] !== 45) throw new WorkbookError("xml", "document type declarations are refused");
    at = bytes.indexOf(60, indexOf(bytes, bytes[at + 1] === 63 ? "?>" : "-->", at));
  }
  if (at < 0) throw new WorkbookError("xml", "empty part");
  return readTag(bytes, at);
}

function readSheet(bytes: Uint8Array, shared: Int32Array, context: Context) {
  const root = readRoot(bytes);
  const elements: Element[] = [];
  let data: Element | undefined, grid = EMPTY_GRID();
  let at = root.open;
  while (root.to < 0) {
    at = bytes.indexOf(60, at);
    if (at < 0) throw new WorkbookError("xml", "unterminated sheet");
    if (bytes[at + 1] === 47) {
      root.close = at;
      root.to = bytes.indexOf(62, at) + 1;
      break;
    }
    if (bytes[at + 1] === 33 || bytes[at + 1] === 63) {
      at = bytes.indexOf(62, at) + 1;
      continue;
    }
    const tag = readTag(bytes, at);
    if (tag.local === "sheetData" && !data) {
      if (tag.to < 0) {
        // Looked for from the end, where little separates it from the last byte.
        let end = bytes.lastIndexOf(60);
        while (end > tag.open && !startsWith(bytes, end, `</${tag.name}`)) end = bytes.lastIndexOf(60, end - 1);
        if (end < tag.open) throw new WorkbookError("xml", "unterminated sheet");
        tag.close = end;
        tag.to = bytes.indexOf(62, end) + 1;
        grid = readGrid(bytes, tag.open, end, shared, context.values, context.formulas);
      }
      data = tag;
      elements.push(tag);
      at = tag.to;
    } else {
      const element = parseElement(bytes, at);
      elements.push(element);
      at = element.to;
    }
  }
  return { root, elements, data, grid };
}

export async function readWorkbook(original: Uint8Array, name: string, context: Context): Promise<Workbook> {
  const pack = await Package.open(original);
  const main = pack.relations("").find((r) => r.type === "officeDocument");
  if (!main) throw new WorkbookError("structure", "_rels/.rels");
  if (main.target.endsWith(".bin")) throw new WorkbookError("binary");
  const path = main.target, bytes = pack.part(path), root = parse(bytes);
  if (root.local !== "workbook") throw new WorkbookError("structure", path);
  const relations = pack.relations(path);
  const find = (type: string) => relations.find((r) => r.type === type && !r.external && pack.has(r.target));

  const sharedPart = find("sharedStrings");
  const shared = sharedPart && readShared(sharedPart.target, pack.part(sharedPart.target), context);
  const stylesPart = find("styles");
  const styles = new Stylesheet(context.formats, stylesPart && pack.part(stylesPart.target));

  const sheets = childrenOf(child(root, "sheets"), "sheet").map((element, index): Sheet => {
    const relation = relations.find((r) => r.id === prefixed(element, "id"));
    if (!relation || !pack.has(relation.target)) throw new WorkbookError("structure", `sheet ${attribute(element, "name")}`);
    const part = pack.part(relation.target);
    const hasCells = relation.type === "worksheet";
    const read = readSheet(part, shared?.content ?? new Int32Array(0), context);
    if (hasCells && !read.data) throw new WorkbookError("structure", `${relation.target}: sheetData`);
    const own = pack.relations(relation.target);
    const tables = own.filter((r) => r.type === "table" && pack.has(r.target)).map((r): Table => {
      const tableBytes = pack.part(r.target), table = parse(tableBytes);
      return {
        path: r.target, relation: r.id, root: table, bytes: tableBytes, name: attribute(table, "displayName") ?? attribute(table, "name") ?? "",
        range: attribute(table, "ref") ?? "",
        columns: childrenOf(child(table, "tableColumns"), "tableColumn").map((c) => ({ name: decodeString(attribute(c, "name") ?? ""), id: attribute(c, "id") ?? "", element: c })),
      };
    });
    return {
      name: attribute(element, "name") ?? "", id: Number(attribute(element, "sheetId")), index, state: attribute(element, "state") ?? "visible",
      path: relation.target, element, relations: own, hasCells, bytes: part, root: read.root, elements: read.elements,
      data: read.data ?? read.root, grid: read.grid, tables,
    };
  });
  if (!sheets.length) throw new WorkbookError("structure", "no sheet");

  const names = childrenOf(child(root, "definedNames"), "definedName").map((element): DefinedName => ({
    name: attribute(element, "name") ?? "", sheet: Number(attribute(element, "localSheetId") ?? -1), text: textOf(bytes, element), element,
  }));
  const properties = child(root, "workbookPr");
  return {
    name, original, package: pack, path, bytes, root, sheets, names, shared, styles, stylesPath: stylesPart?.target,
    date1904: !!properties && flag(properties, "date1904"),
  };
}

export const part = (sheet: Sheet, local: string) => sheet.elements.find((e) => e.local === local);
