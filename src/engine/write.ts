/**
 * Turns a merge into a workbook. The file of A carries the result: its parts are edited where the merge
 * changes something and copied, still compressed, where it does not. What only B has is brought over.
 */
import { Calculation, type TableShape } from "./calculate.ts";
import { A, B, type Merge, NOBODY, O, type SheetMerge } from "./merge.ts";
import { PackageDraft } from "./package.ts";
import { type Notice, routeOf } from "./plan.ts";
import { address } from "./refs.ts";
import { renumberExternals, Result, type ResultSheet } from "./result.ts";
import { StyleWriter } from "./styles.ts";
import { transplant } from "./transplant.ts";
import type { Workbook } from "./workbook.ts";
import { Strings } from "./write-cells.ts";
import type { PartsTarget } from "./write-parts.ts";
import { writeSheet } from "./write-sheet.ts";
import { attribute, canonical, child, childrenOf, Edits, escapeAttribute, parse, prefixed } from "./xml.ts";

export interface Written {
  bytes: Uint8Array;
  /** Parts of the package, compared with those of A. */
  kept: string[];
  changed: string[];
  added: string[];
  removed: string[];
  notices: Notice[];
  /** Formulas whose value was computed here, and formulas left for the spreadsheet to compute. */
  computed: number;
  unknown: number;
}

const WORKBOOK = [
  "fileVersion", "fileSharing", "workbookPr", "workbookProtection", "bookViews", "sheets", "functionGroups", "externalReferences",
  "definedNames", "calcPr", "oleSize", "customWorkbookViews", "pivotCaches", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst",
];
const same = (x: Uint8Array, y: Uint8Array) => x.length === y.length && x.every((byte, i) => byte === y[i]);

export function calculate(merge: Merge, result = new Result(merge)): Calculation {
  const { plan, context } = merge;
  const sheetOf = (s: SheetMerge) => result.sheets.find((r) => r.merge === s)!;
  const names = plan.names.map((n) => ({ name: n.name, sheet: n.sheet && sheetOf(n.sheet), text: n.text }));
  const tables = [...plan.sheets].flatMap(([s, p]) => p.tables.map((t): TableShape => {
    const sheet = sheetOf(s);
    const columns = t.columns.map(({ element }, i) => {
      const k = t.header ? result.find(sheet, t.range.r1, t.range.c1 + i) : -1;
      return k >= 0 && sheet.content[k] > 0 ? String(context.values.data[sheet.content[k]]) : (attribute(element, "name") ?? "");
    });
    return { name: t.name, sheet, range: t.range, columns, header: t.header, totals: t.totals };
  }));
  return new Calculation(result, names, tables);
}

export async function writeMerge(merge: Merge, result = new Result(merge), calculation = calculate(merge, result)): Promise<Written> {
  const [base, book, other] = merge.books;
  const whole = (w: Workbook): Written => ({ bytes: w.original, kept: [...w.package.entries.keys()], changed: [], added: [], removed: [], notices: [], computed: 0, unknown: 0 });
  // One side did not move: the other one is the answer, to the byte.
  if (!merge.choices.size && (same(other.original, base.original) || same(other.original, book.original))) return whole(book);
  if (!merge.choices.size && same(book.original, base.original)) return whole(other);

  const draft = new PackageDraft(book.package), strings = new Strings(merge, book), styles = new StyleWriter(merge.context.formats, book.styles);
  const { plan } = merge, notices = [...plan.notices];
  const tableIds = new Set(book.sheets.flatMap((s) => s.tables.map((t) => Number(attribute(t.root, "id")))));
  const externals = linkWorkbooks(merge, draft, result);

  const paths = new Map<ResultSheet, { path: string; id: string | undefined }>();
  let formulasMoved = false;
  for (const sheet of result.sheets) {
    const s = sheet.merge, foreign = !s.sheets[A] || merge.homeOf(s, A) !== A, version = foreign ? B : A, own = s.sheets[version]!;
    let { path } = own, id: string | undefined;
    if (foreign) {
      const type = own.hasCells ? "worksheet" : own.path.includes("chartsheet") ? "chartsheet" : "dialogsheet";
      path = draft.freePath(`xl/${type}s/sheet1.xml`);
      draft.add(path, own.bytes, other.package.contentType(own.path));
      id = draft.relate(book.path, type, path);
    }
    paths.set(sheet, { path, id });
    const target = { merge, result, calculation, draft, styles, sheet, plan: plan.sheets.get(s)!, notices, path, version, foreign, tableIds, strings } as const;
    const written = await writeSheet(target);
    if (written.bytes) draft.set(path, written.bytes);
    formulasMoved ||= written.formulasMoved;
    noticeCovered(result, sheet, notices, target.plan.merges.changed);
    if (!foreign) movePivots(target);
  }
  noticeLeftBehind(merge, notices);

  for (const s of book.sheets) {
    if (result.sheets.some((r) => r.merge.sheets[A] === s)) continue;
    formulasMoved ||= s.grid.formulas.length > 0;
    draft.unrelate(book.path, prefixed(s.element, "id")!);
  }
  // The order of calculation lists cells by address. A spreadsheet that does not find it makes a new one.
  const chain = book.package.relations(book.path).find((r) => r.type === "calcChain");
  if (chain && formulasMoved) draft.unrelate(book.path, chain.id);

  const stale = calculation.computed + calculation.unknown > 0;
  const edited = writeBook(merge, result, paths, externals, formulasMoved || stale, notices);
  if (edited) draft.set(book.path, edited);
  carryOpaque(merge, draft, notices);
  const formats = styles.result();
  if (formats) {
    if (book.stylesPath) draft.set(book.stylesPath, formats);
    else draft.add("xl/styles.xml", formats, "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml");
    if (!book.stylesPath) draft.relate(book.path, "styles", "xl/styles.xml");
  }
  if (book.shared && strings.touched) {
    const edits = new Edits(book.shared.bytes);
    strings.write(edits);
    draft.set(book.shared.path, edits.apply());
  }
  draft.sweep();
  const { bytes, changed, added, removed } = await draft.finish();
  const gone = new Set([...changed, ...removed]);
  return { bytes, changed, added, removed, kept: [...book.package.entries.keys()].filter((name) => !gone.has(name)), notices, computed: calculation.computed, unknown: calculation.unknown };
}

/** Writes the list of sheets, the names and the request to calculate again. */
function writeBook(merge: Merge, result: Result, paths: Map<ResultSheet, { path: string; id: string | undefined }>, externals: string[], stale: boolean, notices: Notice[]): Uint8Array | undefined {
  const [base, book, other] = merge.books, { root, bytes } = book, edits = new Edits(bytes);
  const p = root.name.slice(0, root.name.length - root.local.length);
  const put = (name: string, markup: string) => {
    const element = child(root, name);
    if (element) edits.replace(element.from, element.to, markup);
    else if (markup) edits.insert(root.children.find((e) => WORKBOOK.indexOf(e.local) > WORKBOOK.indexOf(name))?.from ?? root.close, markup);
  };

  // Sheets. The first one that can be seen is shown if the choice of A is gone.
  const list = child(root, "sheets")!;
  const state = (s: SheetMerge) => {
    const [o, a, b] = s.sheets.map((x) => x?.state);
    return !o || !a || !b ? (a ?? b ?? "visible") : a === b || b === o ? a : a === o ? b : "visible";
  };
  const states = result.sheets.map((r) => state(r.merge));
  if (!states.includes("visible")) states[0] = "visible";
  const ids = new Set(book.sheets.map((s) => s.id));
  const inPlace = result.sheets.length === book.sheets.length && result.sheets.every((r, i) => r.merge.sheets[A] === book.sheets[i]);
  const entry = (r: ResultSheet, i: number): string => {
    const { id } = paths.get(r)!;
    if (id === undefined) {
      const { element } = r.merge.sheets[A]!, own = inPlace ? edits : new Edits(bytes);
      own.set(element, "name", r.merge.name);
      if (states[i] !== r.merge.sheets[A]!.state) own.set(element, "state", states[i] === "visible" ? undefined : states[i]);
      return inPlace ? "" : own.markup(element);
    }
    let number = r.merge.sheets[B]!.id;
    while (ids.has(number)) number++;
    ids.add(number);
    const r1 = root.attributes.find((a) => a.name.startsWith("xmlns:") && a.value.endsWith("/officeDocument/2006/relationships"))?.name.slice(6) ?? "r";
    return `<${p}sheet name="${escapeAttribute(r.merge.name)}" sheetId="${number}"${states[i] === "visible" ? "" : ` state="${states[i]}"`} ${r1}:id="${id}"/>`;
  };
  const entries = result.sheets.map(entry);
  if (!inPlace) {
    edits.replace(list.open, list.close, entries.join(""));
    for (const view of childrenOf(child(root, "bookViews"), "workbookView")) {
      const active = book.sheets[Number(attribute(view, "activeTab") ?? 0)];
      const now = result.sheets.findIndex((r) => r.merge.sheets[A] === active);
      edits.set(view, "activeTab", String(now >= 0 && states[now] === "visible" ? now : states.indexOf("visible")));
      edits.set(view, "firstSheet", undefined);
    }
  }

  // Names.
  const { names } = merge.plan, before = book.names;
  const place = (s: SheetMerge | undefined) => (s ? result.sheets.findIndex((r) => r.merge === s) : -1);
  const textOfName = (n: (typeof names)[number]) => (n.version === B ? renumberExternals(n.text, result.externals) : n.text);
  const unchanged = names.length === before.length && names.every((n, i) => n.source === before[i] && textOfName(n) === n.source.text && place(n.sheet) === n.source.sheet);
  if (!unchanged)
    put("definedNames", names.length ? `<${p}definedNames>${names.map((n) => {
      const from = merge.books[n.version], own = new Edits(from.bytes), at = place(n.sheet);
      own.set(n.source.element, "localSheetId", at < 0 ? undefined : String(at));
      if (textOfName(n) !== n.source.text) own.setText(n.source.element, textOfName(n));
      return transplant(own.markup(n.source.element), from.root, root);
    }).join("")}</${p}definedNames>` : "");

  // Settings of the workbook.
  const settings = [base, book, other].map((w) => {
    const element = child(w.root, "workbookProtection");
    return element ? canonical(w.bytes, element) : "";
  });
  if (settings[B] !== settings[O] && settings[B] !== settings[A]) {
    if (settings[A] !== settings[O]) notices.push({ code: "kept-a", about: "workbookProtection" });
    else {
      const element = child(other.root, "workbookProtection");
      put("workbookProtection", element ? transplant(new Edits(other.bytes).markup(element), other.root, root) : "");
    }
  }
  if (externals.length) {
    const element = child(root, "externalReferences"), markup = externals.map((id) => `<${p}externalReference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${id}"/>`).join("");
    if (element) edits.append(element, markup);
    else put("externalReferences", `<${p}externalReferences>${markup}</${p}externalReferences>`);
  }
  if (stale) {
    const element = child(root, "calcPr");
    if (element) edits.set(element, "fullCalcOnLoad", "1");
    else put("calcPr", `<${p}calcPr fullCalcOnLoad="1"/>`);
  }
  return edits.empty ? undefined : edits.apply();
}

/** Formulas of B may read other workbooks, that the file of A numbers differently or does not know. Returns the new relations. */
function linkWorkbooks(merge: Merge, draft: PackageDraft, result: Result): string[] {
  const [, book, other] = merge.books;
  const list = (w: Workbook) => childrenOf(child(w.root, "externalReferences"), "externalReference").map((e) => {
    const relation = w.package.relations(w.path).find((r) => r.id === prefixed(e, "id"));
    const file = relation && w.package.relations(relation.target)[0]?.target;
    return { path: relation?.target, file };
  });
  const mine = list(book), theirs = list(other), added: string[] = [];
  let count = mine.length;
  for (const [i, { path, file }] of theirs.entries()) {
    let at = mine.findIndex((x) => x.file === file);
    if (at < 0 && path) {
      const to = draft.freePath("xl/externalLinks/externalLink1.xml"), { package: pack } = other;
      draft.copy(to, pack.entries.get(pack.spelling(path))!, pack.contentType(path));
      for (const r of pack.relations(path)) if (r.external) draft.relate(to, r.fullType, r.target, true, r.id);
      added.push(draft.relate(book.path, "externalLink", to));
      at = count++;
    }
    if (at !== i) result.externals.set(i + 1, at + 1);
  }
  return added;
}

/** Pivot tables of A keep their place and their source when rows move. */
function movePivots(target: PartsTarget) {
  const { merge, draft, sheet } = target, book = merge.books[A], own = sheet.merge.sheets[A]!, route = routeOf(merge, sheet.merge, A)!;
  for (const r of own.relations) {
    if (r.type !== "pivotTable" || r.external || !book.package.has(r.target)) continue;
    const bytes = book.package.part(r.target), edits = new Edits(bytes), location = child(parse(bytes), "location");
    const moved = location && route.transport.text(route, route.formulas.add(attribute(location, "ref") ?? ""));
    if (location && moved && !moved.includes("#")) edits.set(location, "ref", moved);
    if (!edits.empty) draft.set(r.target, edits.apply());
    for (const cache of book.package.relations(r.target)) {
      if (cache.type !== "pivotCacheDefinition" || cache.external) continue;
      const data = draft.current(cache.target), source = child(child(parse(data), "cacheSource") ?? parse(data), "worksheetSource");
      const name = source && attribute(source, "sheet"), ref = source && attribute(source, "ref");
      const from = name ? route.transport.route(name) : undefined;
      if (!source || !from?.to || !ref) continue;
      const change = new Edits(data), after = route.transport.text(from, route.formulas.add(ref));
      if (data !== book.package.part(cache.target)) continue;
      change.set(source, "sheet", from.to);
      if (!after.includes("#")) change.set(source, "ref", after);
      if (!change.empty) draft.set(cache.target, change.apply());
    }
  }
}

/** Parts taken whole: the theme and the macros. */
function carryOpaque(merge: Merge, draft: PackageDraft, notices: Notice[]) {
  for (const type of ["theme", "vbaProject"]) {
    const [o, a, b] = merge.books.map((w) => {
      const r = w.package.relations(w.path).find((x) => x.type === type && !x.external);
      return r && w.package.entries.get(w.package.spelling(r.target));
    });
    const print = (e: typeof o) => (e ? `${e.crc}:${e.size}` : "");
    if (print(b) === print(o) || print(b) === print(a)) continue;
    if (print(a) !== print(o) || !a || !b) notices.push({ code: a ? "kept-a" : "not-carried", about: type });
    else draft.copy(a.name, b);
  }
}

/** Cells that a merged area of one side hides although the other side filled them. */
function noticeCovered(result: Result, sheet: ResultSheet, notices: Notice[], changed: boolean) {
  for (const r of result.merge.plan.sheets.get(sheet.merge)!.merges.list)
    for (let row = r.r1; row <= Math.min(r.r2, sheet.rows); row++)
      for (let k = sheet.start[row]; k < sheet.start[row + 1]; k++) {
        const column = sheet.column[k];
        if (column < r.c1 || column > r.c2 || (row === r.r1 && column === r.c1) || !sheet.content[k]) continue;
        if (changed || sheet.who[k] !== NOBODY) notices.push({ code: "covered", about: address(row, column), sheet: sheet.merge.number, place: address(r.r1, r.c1) });
      }
}

const UNKNOWN = new Set(["pivotTable", "slicer", "timeline", "queryTable", "ctrlProp", "oleObject", "control"]);
/** Kinds of parts that B changed and that this program does not merge. */
function noticeLeftBehind(merge: Merge, notices: Notice[]) {
  for (const s of merge.result) {
    const print = (v: number) => {
      const pack = merge.books[merge.homeOf(s, v)].package;
      return (s.sheets[v]?.relations ?? []).filter((r) => UNKNOWN.has(r.type) && pack.has(r.target)).map((r) => {
        const bytes = /\.xml$/i.test(r.target) ? pack.part(r.target) : undefined;
        return [r.type, bytes ? canonical(bytes, parse(bytes)) : String(pack.entries.get(pack.spelling(r.target))!.crc)] as const;
      });
    };
    const before = new Set([...print(O), ...print(A)].map(([, state]) => state));
    for (const type of new Set(print(B).filter(([, state]) => !before.has(state)).map(([t]) => t))) notices.push({ code: "not-carried", about: type, sheet: s.number });
  }
}
