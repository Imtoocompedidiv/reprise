/** Writes one sheet of the result: its cells, then everything around them. */
import type { Cover } from "./areas.ts";
import type { Calculation } from "./calculate.ts";
import { offsetFormula } from "./grid.ts";
import { A, B } from "./merge.ts";
import { linkTarget, type Piece, routeOf } from "./plan.ts";
import { type Range, writeRange } from "./refs.ts";
import { rewrite } from "./rewrite.ts";
import { relationAttribute, transplant } from "./transplant.ts";
import { prefixOf, type Strings, writeColumns, writeData } from "./write-cells.ts";
import { type PartsTarget, writeDrawing, writeNotes, writeTables } from "./write-parts.ts";
import { attribute, childrenOf, concat, Edits, type Element, encode, escapeAttribute, prefixed } from "./xml.ts";

/** Order that the schema gives to the elements of a sheet. */
const ORDER = [
  "sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios",
  "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations",
  "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches",
  "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls",
  "webPublishItems", "tableParts", "extLst",
];

export interface SheetWriter extends PartsTarget {
  calculation: Calculation;
  strings: Strings;
}

/** Returns the part, undefined when it stays as it is, and whether the set of cells with a formula changed. */
export async function writeSheet(target: SheetWriter): Promise<{ bytes: Uint8Array | undefined; formulasMoved: boolean }> {
  const { merge, draft, sheet, plan, version, foreign, path, notices } = target, s = sheet.merge;
  const own = s.sheets[version]!, { bytes, root, elements } = own;
  const route = routeOf(merge, s, version)!, p = prefixOf(root);
  const edits = new Edits(bytes), done = new Set<string>();
  const get = (name: string) => elements.find((e) => e.local === name);
  /** Replaces an element or adds it at its place in the schema. Empty markup removes it. */
  const put = (name: string, markup: string) => {
    done.add(name);
    const [first, ...rest] = elements.filter((e) => e.local === name);
    if (first) {
      edits.replace(first.from, first.to, markup);
      rest.forEach((e) => edits.remove(e));
    } else if (markup) edits.insert(elements.find((e) => ORDER.indexOf(e.local) > ORDER.indexOf(name))?.from ?? root.close, markup);
  };
  const putList = (name: string, items: string[], counted = true) =>
    put(name, items.length ? `<${p}${name}${counted ? ` count="${items.length}"` : ""}>${items.join("")}</${p}${name}>` : "");
  const related = (id: string) => relationAttribute(root, id);

  const data = writeData(target);
  done.add("sheetData").add("dimension");
  if (data) {
    const { name, from, open, close, to } = own.data;
    if (to === open) edits.replace(from, to, concat([encode(`<${name}>`), data.bytes, encode(`</${name}>`)]));
    else edits.replace(open, close, data.bytes);
    if (get("dimension")) edits.set(get("dimension")!, "ref", usedRange(target));
  }
  const columns = writeColumns(target);
  if (columns !== undefined) put("cols", columns);

  // Lists that B may have changed. In a sheet that comes from another workbook they point to tables of that
  // workbook, so they are written again too.
  if (plan.merges.changed) putList("mergeCells", plan.merges.list.map((m) => `<${p}mergeCell ref="${writeRange(m)}"/>`));
  if (plan.validations.changed) putList("dataValidations", plan.validations.list.map((c) => writePiece(target, c, root)));
  if (plan.formats.changed || (foreign && plan.formats.list.length)) put("conditionalFormatting", writeFormats(target, plan.formats.list, root, p));
  if (plan.links.changed || (foreign && plan.links.list.length)) {
    if (!foreign) for (const e of childrenOf(get("hyperlinks"), "hyperlink")) if (prefixed(e, "id")) draft.unrelate(path, prefixed(e, "id")!);
    putList("hyperlinks", writeLinks(target, p, related), false);
  }

  for (const [name, element] of plan.settings) {
    const theirs = s.sheets[B]!, moved = new Edits(theirs.bytes);
    let markup = "";
    if (element && rewrite(moved, element, routeOf(merge, s, B)!)) {
      // The settings of the printer stay with the workbook they came with.
      for (const a of element.attributes) if (a.name.endsWith(":id")) moved.set(element, a.name, undefined);
      if (name === "sheetViews") selectLike(get(name), moved, element);
      markup = transplant(moved.markup(element), theirs.root, root);
    }
    if (!name.startsWith("ext:")) {
      put(name, markup);
      continue;
    }
    done.add(name);
    const list = get("extLst"), mine = list?.children.find((x) => `ext:${attribute(x, "uri")}` === name);
    if (mine) edits.replace(mine.from, mine.to, markup);
    else if (list) edits.append(list, markup);
    else if (markup) put("extLst", `<${p}extLst>${markup}</${p}extLst>`);
  }

  // Parts of their own.
  const drawing = await writeDrawing(target), boxes = writeNotes(target), tables = writeTables(target);
  if (drawing || foreign) put("drawing", drawing ? `<${p}drawing${related(drawing)}/>` : "");
  if (boxes || foreign) put("legacyDrawing", boxes ? `<${p}legacyDrawing${related(boxes)}/>` : "");
  if (tables.changed || foreign) putList("tableParts", tables.relations.map((id) => `<${p}tablePart${related(id)}/>`));

  // Everything else belongs to the carrier and follows its cells.
  for (const e of elements) {
    if (done.has(e.local)) continue;
    if (foreign && e.local === "pageSetup") {
      for (const a of e.attributes) if (a.name.endsWith(":id")) edits.set(e, a.name, undefined);
    } else if (foreign && e.local === "sheetViews") {
      // Two sheets selected together would both receive what is typed in one.
      selectLike(undefined, edits, e);
      rewrite(edits, e, route);
    } else if (foreign && /\b\w+:(id|embed)="/.test(new TextDecoder().decode(bytes.subarray(e.from, e.to)))) {
      edits.remove(e);
      notices.push({ code: "not-carried", about: e.local, sheet: s.number });
    } else if (e.local === "extLst") {
      const kept = e.children.filter((x) => !done.has(`ext:${attribute(x, "uri")}`));
      kept.filter((x) => !rewrite(edits, x, route)).forEach((x) => edits.remove(x));
    } else if (!rewrite(edits, e, route)) edits.remove(e);
  }
  return { bytes: edits.empty && !foreign ? undefined : edits.apply(), formulasMoved: !!data?.formulasMoved };
}

/** The sheet selected in the result is the one that was in A, whoever set the panes. */
function selectLike(mine: Element | undefined, edits: Edits, views: Element) {
  const selected = mine?.children.map((v) => attribute(v, "tabSelected")).find(Boolean);
  for (const view of views.children) edits.set(view, "tabSelected", selected);
}

/** Markup of a rule, for the cells that it covers in the result. */
function writePiece({ merge, styles, sheet }: SheetWriter, { item, ranges }: Cover<Piece>, root: Element, priority?: number): string {
  const from = sheet.merge.sheets[item.version]!, edits = new Edits(from.bytes), { element } = item;
  if (attribute(element, "sqref") !== undefined) edits.set(element, "sqref", ranges.map(writeRange).join(" "));
  if (priority) edits.set(element, "priority", String(priority));
  const dxf = attribute(element, "dxfId"), home = merge.books[merge.homeOf(sheet.merge, item.version)];
  if (dxf !== undefined && home !== merge.books[A]) edits.set(element, "dxfId", String(styles.differential(home.styles, Number(dxf))));
  element.children.filter((c) => /^formula\d?$/.test(c.local)).forEach((c, i) => edits.setText(c, offsetFormula(item.formulas[i], ranges[0].r1 - 1, ranges[0].c1 - 1)));
  return transplant(edits.markup(element), from.root, root);
}
/** Conditional formats, numbered again: a rule added by B takes the rank it had among the others. */
function writeFormats(target: SheetWriter, list: Cover<Piece>[], root: Element, p: string): string {
  const added = (c: Cover<Piece>) => (c.item.version === B && !target.foreign ? 0 : 1);
  const sorted = [...list].sort((x, y) => x.item.priority - y.item.priority || added(x) - added(y));
  let markup = "", open = "";
  sorted.forEach((c, i) => {
    const sqref = c.ranges.map(writeRange).join(" "), pivot = attribute(c.item.holder, "pivot");
    const start = `<${p}conditionalFormatting${pivot ? ` pivot="${pivot}"` : ""} sqref="${sqref}">`;
    if (start !== open) markup += (open && `</${p}conditionalFormatting>`) + start;
    open = start;
    markup += writePiece(target, c, root, i + 1);
  });
  return open && `${markup}</${p}conditionalFormatting>`;
}
function writeLinks({ draft, path, plan, sheet }: SheetWriter, p: string, related: (id: string) => string): string[] {
  const ids = new Map<string, string>();
  return plan.links.list.flatMap(({ item, ranges }) => {
    const { element, formulas, version } = item, target = linkTarget(sheet.merge.sheets[version]!, element);
    if (target && !ids.has(target)) ids.set(target, draft.relate(path, "hyperlink", target, true));
    const words = ["tooltip", "display"].map((name) => [name, attribute(element, name)] as const).filter(([, v]) => v !== undefined);
    const rest = [...(formulas[0] ? [["location", formulas[0]] as const] : []), ...words].map(([name, v]) => ` ${name}="${escapeAttribute(v!)}"`).join("");
    return ranges.map((r) => `<${p}hyperlink ref="${writeRange(r)}"${target ? related(ids.get(target)!) : ""}${rest}/>`);
  });
}

function usedRange({ sheet }: SheetWriter): string {
  const range: Range = { r1: 0, r2: 0, c1: Infinity, c2: 1 };
  for (let row = 1; row <= sheet.rows; row++)
    for (let k = sheet.start[row]; k < sheet.start[row + 1]; k++) {
      range.r1 ||= row;
      range.r2 = row;
      range.c1 = Math.min(range.c1, sheet.column[k]);
      range.c2 = Math.max(range.c2, sheet.column[k]);
    }
  return range.r1 ? writeRange(range) : "A1";
}
