/**
 * Parts that hang from a sheet: drawings with their charts and pictures, notes, tables. Those of the
 * carrier are edited in place; those of the other side are copied, with everything they need.
 */
import { A, B, type Merge, O } from "./merge.ts";
import type { PackageDraft, Relation } from "./package.ts";
import { type Note, type Notice, notesPart, type PlannedTable, routeAcross, routeOf, type SheetPlan, stay } from "./plan.ts";
import { address, readRange, writeArea } from "./refs.ts";
import type { Result, ResultSheet } from "./result.ts";
import { moveCell, rewrite, type Route } from "./rewrite.ts";
import type { StyleWriter } from "./styles.ts";
import { transplant } from "./transplant.ts";
import { attribute, canonical, child, childrenOf, decode, descendants, Edits, type Element, encode, escapeText, parse, prefixed, textOf } from "./xml.ts";

export interface PartsTarget {
  merge: Merge;
  result: Result;
  draft: PackageDraft;
  styles: StyleWriter;
  sheet: ResultSheet;
  plan: SheetPlan;
  notices: Notice[];
  /** Path of the sheet in the package being written. */
  path: string;
  version: 1 | 2;
  foreign: boolean;
  /** Identifiers and names of tables already given in the package. */
  tableIds: Set<number>;
}

const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Rewrites the formulas of a chart: its series read cells that may have moved. */
function moveChart(bytes: Uint8Array, route: Route): Uint8Array {
  const edits = new Edits(bytes);
  for (const f of descendants(parse(bytes), "f")) {
    if (f.children.length) continue;
    const text = textOf(bytes, f), moved = route.transport.text(route, route.formulas.add(text));
    if (moved !== text) edits.setText(f, moved);
  }
  return edits.apply();
}
/** Moves the end of a link that leads to a place in the workbook. */
function moveLink(target: string, route: Route): string {
  if (!target.startsWith("#")) return target;
  const moved = route.transport.text(route, route.formulas.add(target.slice(1)));
  return moved.includes("#REF!") ? target : `#${moved}`;
}
/** Moves the corners of the objects of a drawing. Rows and columns are counted from 0 there. */
function moveAnchors(edits: Edits, root: Element, route: Route) {
  for (const anchor of root.children)
    for (const corner of anchor.children) {
      if (corner.local !== "from" && corner.local !== "to") continue;
      const row = child(corner, "row"), column = child(corner, "col");
      if (!row || !column) continue;
      const r = Number(textOf(edits.bytes, row)) + 1, c = Number(textOf(edits.bytes, column)) + 1;
      const moved = readRange(moveCell(route, address(r, c)))!;
      if (moved.r1 !== r) edits.setText(row, String(moved.r1 - 1));
      if (moved.c1 !== c) edits.setText(column, String(moved.c1 - 1));
    }
}

const COPIED = new Set(["image", "chart", "chartUserShapes", "chartStyle", "chartColorStyle", "chartEx", "diagramData", "diagramLayout", "diagramQuickStyle", "diagramColors", "diagramDrawing", "themeOverride", "hdphoto", "package", "printerSettings"]);
/** Copies a part of another workbook and the parts it points to. Returns its new path. */
export async function graft({ merge, draft }: PartsTarget, version: number, path: string, route: Route, done = new Map<string, string>()): Promise<string> {
  const known = done.get(path);
  if (known) return known;
  const pack = merge.books[version].package;
  const to = draft.freePath(/\d*\.[^.]*$/.test(path) ? path : `${path}.bin`), type = pack.contentType(path);
  done.set(path, to);
  if (/chart/i.test(type) && path.endsWith(".xml")) draft.add(to, moveChart(pack.part(path), route), type);
  else draft.copy(to, pack.entries.get(pack.spelling(path))!, type);
  for (const r of pack.relations(path)) {
    if (r.external) draft.relate(to, r.fullType, moveLink(r.target, route), true, r.id);
    else if (COPIED.has(r.type) && pack.has(r.target)) draft.relate(to, r.fullType, await graft({ merge, draft } as PartsTarget, version, r.target, route, done), false, r.id);
  }
  return to;
}

// Drawings ---------------------------------------------------------------------------------------------

interface Shape {
  element: Element;
  name: string;
  /** Equal for two objects that look the same and are at the same place, once moved. */
  state: string;
}
const linksOf = (shape: Element) => [...descendants(shape)].flatMap((e) => e.attributes.filter((a) => a.name.startsWith("r:")).map((a) => a.value));
function readShapes({ merge, sheet }: PartsTarget, v: number, route: Route | undefined): { path: string; bytes: Uint8Array; root: Element; shapes: Shape[]; route: Route } | undefined {
  const s = sheet.merge, own = s.sheets[v];
  const relation = own?.relations.find((r) => r.type === "drawing" && !r.external);
  if (!own || !route || !relation) return undefined;
  const { package: pack } = merge.books[merge.homeOf(s, v)];
  const bytes = pack.part(relation.target), edits = new Edits(bytes);
  moveAnchors(edits, parse(bytes), route);
  const moved = edits.apply(), relations = pack.relations(relation.target);
  const digest = (id: string) => {
    const r = relations.find((x) => x.id === id);
    if (!r || r.external || !pack.has(r.target)) return r ? moveLink(r.target, route) : "";
    if (r.type === "chart") {
      // The values that a chart keeps are those of its cells, which are merged on their own.
      const chart = moveChart(pack.part(r.target), route), bare = new Edits(chart);
      for (const e of descendants(parse(chart))) if (/Cache$/.test(e.local)) bare.remove(e);
      const shape = bare.apply();
      return canonical(shape, parse(shape));
    }
    const { crc, size } = pack.entries.get(pack.spelling(r.target))!;
    return `${crc}:${size}`;
  };
  const before = parse(bytes).children, after = parse(moved).children;
  const shapes = after.flatMap((element, i): Shape[] => {
    const properties = [...descendants(element, "cNvPr")][0];
    if (!properties) return [];
    const links = linksOf(element).map(digest);
    const state = canonical(moved, element, (name) => name.startsWith("r:")) + links.join("\n");
    return [{ element: before[i], name: `${attribute(properties, "id")}:${attribute(properties, "name")}`, state }];
  });
  return { path: relation.target, bytes, root: parse(bytes), shapes, route };
}

/** Merges the drawings of a sheet, object by object. Returns the relation to add to the sheet, if any. */
export async function writeDrawing(target: PartsTarget): Promise<string | undefined> {
  const { merge, draft, sheet, version, foreign, notices, path } = target, s = sheet.merge;
  if (foreign) {
    const own = readShapes(target, version, routeOf(merge, s, version));
    if (!own) return undefined;
    const to = await graft(target, version, own.path, own.route);
    const edits = new Edits(own.bytes);
    moveAnchors(edits, own.root, own.route);
    draft.add(to, edits.apply(), merge.books[version].package.contentType(own.path));
    return draft.relate(path, "drawing", to);
  }
  const [o, a, b] = [O, A, B].map((v) => readShapes(target, v, routeOf(merge, s, v)));
  if (!a && !b) return undefined;
  const find = (list: typeof o, name: string) => list?.shapes.find((x) => x.name === name);
  /** Objects that a side changed: compared with the base as it would look in the coordinates of that side. */
  const changedBy = (v: 1 | 2) => {
    const before = readShapes(target, O, routeAcross(merge, s, v)), now = readShapes(target, v, stay(merge, s.sheets[v]?.name ?? ""));
    return (name: string) => find(before, name)?.state !== find(now, name)?.state;
  };
  const byA = changedBy(A), byB = changedBy(B);
  const edits = a && new Edits(a.bytes);
  if (a) {
    moveAnchors(edits!, a.root, a.route);
    // The charts of A read cells that B may have moved.
    for (const r of merge.books[A].package.relations(a.path)) {
      const link = moveLink(r.target, a.route);
      if (link !== r.target) {
        draft.unrelate(a.path, r.id);
        draft.relate(a.path, r.fullType, link, true, r.id);
      }
      if (r.type !== "chart" || r.external) continue;
      const before = draft.current(r.target), after = moveChart(before, a.route);
      if (after.length !== before.length || after.some((x, i) => x !== before[i])) draft.set(r.target, after);
    }
  }
  const both = s.sheets[O] && s.sheets[B];
  const wanted: Shape[] = [];
  if (both || !s.sheets[O])
    for (const name of new Set([...(o?.shapes ?? []), ...(b?.shapes ?? [])].map((x) => x.name))) {
      const [x, y, z] = [find(o, name), find(a, name), find(b, name)];
      if (!byB(name) || z?.state === y?.state) continue;
      if (byA(name) && !(z && !x)) {
        notices.push({ code: "kept-a", about: `drawing ${name.slice(name.indexOf(":") + 1)}`, sheet: s.number });
        continue;
      }
      // Both sides may have given the same number to two new objects: both stay.
      if (y && x) {
        edits!.remove(y.element);
        for (const id of linksOf(y.element)) if (!a!.shapes.some((other) => other !== y && linksOf(other.element).includes(id))) draft.unrelate(a!.path, id);
      }
      if (z) wanted.push(z);
    }
  if (!wanted.length) {
    if (edits && !edits.empty) draft.set(a!.path, edits.apply());
    return undefined;
  }
  const { package: pack } = merge.books[B];
  const home = a?.path ?? draft.freePath("xl/drawings/drawing1.xml");
  let id = Math.max(0, ...(a ? [...descendants(a.root, "cNvPr")].map((e) => Number(attribute(e, "id"))) : [])), markup = "";
  const done = new Map<string, string>();
  for (const shape of wanted) {
    const own = new Edits(b!.bytes);
    moveAnchors(own, { ...b!.root, children: [shape.element] }, b!.route);
    for (const e of [...descendants(shape.element)]) {
      if (e.local === "cNvPr") own.set(e, "id", String(++id));
      for (const link of e.attributes) {
        if (!link.name.startsWith("r:")) continue;
        const r = pack.relations(b!.path).find((x) => x.id === link.value);
        if (!r) continue;
        own.replace(link.from, link.to, r.external ? draft.relate(home, r.fullType, moveLink(r.target, b!.route), true) : draft.relate(home, r.fullType, await graft(target, B, r.target, b!.route, done)));
      }
    }
    markup += transplant(own.markup(shape.element), b!.root, a?.root ?? b!.root);
  }
  if (a) {
    edits!.append(a.root, markup);
    draft.set(a.path, edits!.apply());
    return undefined;
  }
  draft.add(home, encode(header + decode(b!.bytes, b!.root.from, b!.root.open).replace(/\/>$/, ">") + markup + `</${b!.root.name}>`), pack.contentType(b!.path));
  return draft.relate(path, "drawing", home);
}

// Notes ------------------------------------------------------------------------------------------------

/** Programs choose their own prefixes for VML. */
const SHAPE = /<((?:\w+:)?)shape\b[^]*?<\/\1shape>/g;
const cellOf = (shape: string) => {
  const row = /<(?:\w+:)?Row>\s*(\d+)/.exec(shape), column = /<(?:\w+:)?Column>\s*(\d+)/.exec(shape);
  return row && column ? { row: Number(row[1]) + 1, column: Number(column[1]) + 1 } : undefined;
};
function placeShape(shape: string, row: number, column: number): string {
  const from = cellOf(shape)!;
  if (from.row === row && from.column === column) return shape;
  return shape
    .replace(/(<(?:\w+:)?Row>)[^<]*/, `$1${row - 1}`)
    .replace(/(<(?:\w+:)?Column>)[^<]*/, `$1${column - 1}`)
    .replace(/(<(?:\w+:)?Anchor>)([^<]*)/, (_, tag, list: string) => {
      const n = list.split(",").map(Number);
      for (const i of [0, 4]) n[i] = Math.max(0, n[i] + column - from.column);
      for (const i of [2, 6]) n[i] = Math.max(0, n[i] + row - from.row);
      return tag + n.join(", ");
    });
}
const VML_NAMES = 'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"';
const newShape = (row: number, column: number, n: number) =>
  `<v:shape ${VML_NAMES} id="_x0000_s${n}" type="#_x0000_t202" style="position:absolute;margin-left:80pt;margin-top:2pt;width:140pt;height:70pt;z-index:${n};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto">` +
  `<v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox>` +
  `<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${column}, 15, ${Math.max(0, row - 2)}, 10, ${column + 2}, 31, ${row + 3}, 9</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${row - 1}</x:Row><x:Column>${column - 1}</x:Column></x:ClientData></v:shape>`;
const VML =
  `<xml ${VML_NAMES}><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout>` +
  '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype></xml>';

/** Writes the notes of a sheet. Returns the relation to the drawing of their boxes when it is new. */
export function writeNotes(target: PartsTarget): string | undefined {
  const { merge, draft, sheet, plan, version, foreign, path, notices } = target, s = sheet.merge;
  const book = merge.books[version], own = s.sheets[version]!, route = routeOf(merge, s, version)!;
  const mine = notesPart(book, own);
  const boxes = own.relations.find((r) => r.type === "vmlDrawing" && book.package.has(r.target) && r.id === prefixed(own.elements.find((e) => e.local === "legacyDrawing") ?? own.root, "id"));
  const threads = own.relations.filter((r) => r.type === "threadedComment" && !r.external);
  if (!foreign) for (const r of threads) moveThreads(target, r, route);
  if (!mine && !plan.notes.list.length) {
    if (foreign && boxes) notices.push({ code: "not-carried", about: "controls", sheet: s.number });
    return undefined;
  }
  if ([A, B].some((v) => (foreign || v === B) && s.sheets[v]?.relations.some((r) => r.type === "threadedComment")) && (foreign || plan.notes.changed)) notices.push({ code: "thread", about: "threadedComment", sheet: s.number });

  // The list of notes.
  const bytes = mine?.bytes ?? encode(`${header}<comments xmlns="${spreadsheet}"><authors/><commentList/></comments>`);
  const root = mine?.root ?? parse(bytes), edits = new Edits(bytes);
  const authors = child(root, "authors")!, list = child(root, "commentList")!;
  const names = childrenOf(authors, "author").map((e) => textOf(bytes, e)), known = names.length;
  const kept = new Map(plan.notes.list.filter((n) => n.version === version).map((n) => [n.element.from, n]));
  const taken = new Set<Note>(), drop = new Set<string>();
  const move = new Map<string, Note>();
  for (const element of childrenOf(list, "comment")) {
    const note = kept.get(element.from), cell = readRange(attribute(element, "ref") ?? "")!;
    if (!note) {
      edits.remove(element);
      drop.add(`${cell.r1}:${cell.c1}`);
      continue;
    }
    taken.add(note);
    move.set(`${cell.r1}:${cell.c1}`, note);
    edits.set(element, "ref", address(note.row, note.column));
  }
  const added = plan.notes.list.filter((n) => !taken.has(n));
  let markup = "";
  for (const note of added) {
    let author = names.indexOf(note.author);
    if (author < 0) author = names.push(note.author) - 1;
    const from = notesPart(merge.books[note.version], s.sheets[note.version]!)!, text = child(note.element, "text");
    const inner = text ? transplant(decode(from.bytes, text.from, text.to), from.root, root) : "<text/>";
    markup += `<comment ref="${address(note.row, note.column)}" authorId="${author}">${inner}</comment>`;
  }
  if (names.length > known) edits.append(authors, names.slice(known).map((n) => `<author>${escapeText(n)}</author>`).join(""));
  if (markup) edits.append(list, markup);

  // Their boxes, in a dialect of XML that is not always well formed, hence read as text.
  const before = boxes ? new TextDecoder().decode(book.package.part(boxes.target)) : VML;
  let after = before.replace(SHAPE, (shape) => {
    const cell = /ObjectType="Note"/.test(shape) ? cellOf(shape) : undefined;
    if (!cell) return foreign ? "" : shape;
    const key = `${cell.row}:${cell.column}`, note = move.get(key);
    return note ? placeShape(shape, note.row, note.column) : drop.has(key) ? "" : shape;
  });
  if (added.length) {
    let n = Math.max(1024, ...[...after.matchAll(/_x0000_s(\d+)/g)].map((m) => Number(m[1])));
    after = after.replace(/<\/xml>\s*$/, `${added.map((note) => newShape(note.row, note.column, ++n)).join("")}</xml>`);
  }

  if (mine && !foreign) {
    if (!edits.empty) draft.set(mine.path, edits.apply());
    if (boxes && after !== before) draft.set(boxes.target, encode(after));
    // Some files have notes without boxes: they get some with the first note that is added.
    if (boxes || !added.length) return undefined;
  } else {
    const to = draft.freePath("xl/comments1.xml");
    draft.add(to, edits.apply(), "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml");
    draft.relate(path, "comments", to);
  }
  if (boxes && !foreign) {
    draft.set(boxes.target, encode(after));
    return undefined;
  }
  const to = draft.freePath("xl/drawings/vmlDrawing1.vml");
  draft.add(to, encode(after), "application/vnd.openxmlformats-officedocument.vmlDrawing");
  return draft.relate(path, "vmlDrawing", to);
}
function moveThreads({ draft }: PartsTarget, relation: Relation, route: Route) {
  if (!draft.original.has(relation.target)) return;
  const bytes = draft.original.part(relation.target), edits = new Edits(bytes);
  for (const c of childrenOf(parse(bytes), "threadedComment")) {
    const cell = readRange(attribute(c, "ref") ?? "");
    if (!cell) continue;
    const row = route.rows.at(cell.r1), column = route.columns.at(cell.c1);
    if (row && column) edits.set(c, "ref", address(row, column));
    else edits.remove(c);
  }
  if (!edits.empty) draft.set(relation.target, edits.apply());
}

// Tables -----------------------------------------------------------------------------------------------

/** Writes the tables of a sheet and returns the relations of all of them. */
export function writeTables(target: PartsTarget): { relations: string[]; changed: boolean } {
  const { merge, draft, sheet, plan, styles, version, foreign, path, tableIds } = target, s = sheet.merge;
  const own = s.sheets[version]!, relations: string[] = [];
  let changed = false;
  for (const table of plan.tables) {
    const inPlace = table.version === version && !foreign;
    const from = merge.books[table.version], source = table.source;
    const edits = new Edits(source.bytes);
    editTable(target, table, edits);
    if (inPlace) {
      if (!edits.empty) draft.set(source.path, edits.apply());
      relations.push(source.relation);
      continue;
    }
    let id = Number(attribute(source.root, "id"));
    while (tableIds.has(id)) id++;
    tableIds.add(id);
    edits.set(source.root, "id", String(id));
    // The part of the columns may have been written again already, with the numbers of its own workbook.
    const written = edits.apply(), root = parse(written), styled = new Edits(written);
    for (const e of [root, ...descendants(root)])
      for (const a of e.attributes) if (/dxfId$/i.test(a.name)) styled.set(e, a.name, String(styles.differential(from.styles, Number(a.value))));
    const to = draft.freePath("xl/tables/table1.xml");
    draft.add(to, styled.apply(), "application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml");
    relations.push(draft.relate(path, "table", to));
    changed = true;
  }
  if (!foreign)
    for (const table of own.tables) {
      if (plan.tables.some((t) => t.source === table)) continue;
      draft.remove(table.path);
      draft.unrelate(path, table.relation);
      changed = true;
    }
  return { relations, changed };
}
function editTable({ merge, result, sheet }: PartsTarget, table: PlannedTable, edits: Edits) {
  const { source, range, columns } = table, { root, bytes } = source, s = sheet.merge;
  const route = routeOf(merge, s, table.version)!;
  edits.set(root, "ref", writeArea(range));
  for (const e of root.children) {
    const filtered = e.local === "autoFilter" ? { ...range, r2: range.r2 - (table.totals ? 1 : 0) } : undefined;
    if ((filtered || e.local === "sortState") && !rewrite(edits, e, route, filtered)) edits.remove(e);
  }
  const list = child(root, "tableColumns")!;
  // A column is called what its header says.
  const names = columns.map(({ element }, i) => {
    const k = table.header ? result.find(sheet, range.r1, range.c1 + i) : -1, id = k < 0 ? 0 : sheet.content[k];
    const text = id > 0 ? String(merge.context.values.data[id]) : "";
    return text || (attribute(element, "name") ?? `Column${i + 1}`);
  });
  const seen = new Set<string>();
  const unique = names.map((name) => {
    let free = name;
    for (let n = 2; seen.has(free.toLowerCase()); n++) free = `${name}${n}`;
    seen.add(free.toLowerCase());
    return free;
  });
  const inPlace = columns.every((c, i) => c.version === table.version && c.element === source.columns[i]?.element) && columns.length === source.columns.length;
  const describe = (e: Element, version: number, into: Edits, i: number) => {
    const from = version === table.version ? bytes : s.sheets[version]!.tables.find((t) => t.columns.some((c) => c.element === e))!.bytes;
    if (attribute(e, "name") !== undefined && attribute(e, "name")!.replace(/_x000a_|\n/gi, " ") !== unique[i].replace(/\n/g, " ")) into.set(e, "name", unique[i].replace(/\n/g, "_x000a_"));
    const way = routeOf(merge, s, version)!;
    for (const f of e.children) {
      if (!/Formula$/.test(f.local)) continue;
      const text = textOf(from, f), moved = way.transport.text(way, way.formulas.add(text));
      if (moved !== text) into.setText(f, moved);
    }
  };
  if (inPlace) columns.forEach((c, i) => describe(c.element, c.version, edits, i));
  else {
    const ids = new Set(source.columns.map((c) => Number(c.id)));
    const markup = columns.map(({ element, version }, i) => {
      const from = version === table.version ? source : s.sheets[version]!.tables.find((t) => t.columns.some((c) => c.element === element))!;
      const one = new Edits(from.bytes);
      describe(element, version, one, i);
      if (version !== table.version) {
        let id = Number(attribute(element, "id"));
        while (ids.has(id)) id++;
        ids.add(id);
        one.set(element, "id", String(id));
        for (const a of element.attributes) if (/dxfId$/i.test(a.name)) one.set(element, a.name, undefined);
      }
      return transplant(one.markup(element), from.root, root);
    });
    edits.replace(list.open, list.close, markup.join(""));
    edits.set(list, "count", String(columns.length));
  }
}
