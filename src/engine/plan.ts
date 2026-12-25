/**
 * What the result holds outside its cells: names, merged cells, validations, conditional formats, links,
 * notes, tables and the settings of each sheet. Each version is carried to the coordinates of the result,
 * then the three are compared like cells. Real disagreements become conflicts of the merge; settings that
 * both sides changed are too small to stop anyone: A's are kept, and a notice says so.
 */
import { type Cover, mergeCovers, mergeLayers, signature } from "./areas.ts";
import { offsetFormula } from "./grid.ts";
import { A, B, type Conflict, type Merge, O, type SheetMerge } from "./merge.ts";
import type { Relation } from "./package.ts";
import { AxisMap } from "./axis.ts";
import { MAX_COLUMN, MAX_ROW, overlap, type Range, readRange, writeRange } from "./refs.ts";
import { moveRange, moveRanges, moveRelative, readRanges, rewrite, type Route } from "./rewrite.ts";
import { stretchTogether, Transport, writeSlots } from "./transport.ts";
import type { DefinedName, Sheet, Table, Workbook } from "./workbook.ts";
import { attribute, canonical, child, childrenOf, Edits, type Element, parse, prefixed, textOf } from "./xml.ts";

export interface PlannedName {
  name: string;
  sheet: SheetMerge | undefined;
  /** Formula in the coordinates of the result. */
  text: string;
  version: number;
  source: DefinedName;
}
export interface PlannedTable {
  name: string;
  range: Range;
  header: boolean;
  totals: boolean;
  /** One entry per column, with the version whose description is used. */
  columns: { item: number; version: number; element: Element }[];
  version: number;
  source: Table;
}
/** An element of a sheet with the version it comes from and its formulas, written for cell A1. */
export interface Piece {
  version: number;
  element: Element;
  /** Element that lists the cells: the one above for a conditional format. */
  holder: Element;
  formulas: string[];
  priority: number;
}
export interface Note {
  row: number;
  column: number;
  author: string;
  text: string;
  version: number;
  element: Element;
}
/** A list as it is in the result, and whether it differs from the one of A once moved. */
export interface Planned<T> {
  list: T[];
  changed: boolean;
}
export interface SheetPlan {
  merges: Planned<Range>;
  validations: Planned<Cover<Piece>>;
  formats: Planned<Cover<Piece>>;
  links: Planned<Cover<Piece>>;
  notes: Planned<Note>;
  tables: PlannedTable[];
  /** Settings to take from B, by name. The element is undefined when B removed it. */
  settings: Map<string, Element | undefined>;
}
export interface Notice {
  code: "kept-a" | "not-carried" | "covered" | "thread";
  /** What it is about: the name of an element or of a part. */
  about: string;
  sheet?: number;
  place?: string;
}

export interface Plan {
  names: PlannedName[];
  sheets: Map<SheetMerge, SheetPlan>;
  notices: Notice[];
}

/** Settings of a sheet that are taken whole, in the order of the schema. */
export const SETTINGS = [
  "sheetPr", "sheetViews", "sheetFormatPr", "sheetProtection", "protectedRanges", "autoFilter", "sortState", "phoneticPr", "printOptions",
  "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks",
];

export function routeOf(merge: Merge, s: SheetMerge, v: number): Route | undefined {
  const sheet = s.sheets[v], home = merge.homeOf(s, v);
  if (!sheet) return undefined;
  const transport = merge.transports[home], route = transport.route(sheet.name);
  return route && { ...route, transport, formulas: merge.context.formulas };
}

/** The way from the base to a side, in the coordinates of that side. */
export function routeAcross(merge: Merge, s: SheetMerge, v: 1 | 2): Route | undefined {
  const transport = merge.across[v - 1], route = s.sheets[O] && transport.route(s.sheets[O].name);
  return route && { ...route, transport, formulas: merge.context.formulas };
}
/** A way that leads nowhere else: what is read through it stays where it is. */
export const stay = (merge: Merge, name: string): Route => ({
  from: name, to: name, rows: AxisMap.same(MAX_ROW), columns: AxisMap.same(MAX_COLUMN), transport: new Transport(merge.context.formulas, []), formulas: merge.context.formulas,
});

export function makePlan(merge: Merge, known: Map<string, Conflict>): Plan {
  const notices: Notice[] = [];
  /** Registers a conflict the first time it is met, and tells what was chosen. */
  const ask = (s: SheetMerge | undefined, label: string, key: string, texts: [string, string, string], range?: Range) => {
    const id = `feature:${label}:${s ? `${s.number}:` : ""}${key}`;
    if (!known.has(id)) {
      const conflict: Conflict = {
        id, kind: "feature", sheet: s?.number ?? -1, label, texts, rows: range ? [s!.rows.order[range.r1 - 1]].filter(Boolean) : [], columns: range ? [s!.columns.order[range.c1 - 1]].filter(Boolean) : [],
      };
      known.set(id, conflict);
      merge.conflicts.push(conflict);
    }
    const choice = merge.choices.get(id);
    return choice === "a" || choice === "b" ? choice : "o";
  };
  const place = (s: SheetMerge, r: Range) => `${s.rows.order[r.r1 - 1] ?? `+${r.r1}`}:${s.columns.order[r.c1 - 1] ?? `+${r.c1}`}`;

  const sheets = new Map<SheetMerge, SheetPlan>();
  for (const s of merge.result) sheets.set(s, planSheet(s));
  return { names: planNames(), sheets, notices };

  function planSheet(s: SheetMerge): SheetPlan {
    const routes = [O, A, B].map((v) => routeOf(merge, s, v));
    /** With one version only, its list is the answer. */
    const alone = !s.sheets[A] || !s.sheets[B];
    /**
     * Reads a list in the three versions. A side is compared with the base in its own coordinates: rows that
     * it does not have, and that a conflict keeps in the result, say nothing about what it changed.
     */
    const read = (what: (sheet: Sheet, route: Route, v: number) => Cover<Piece>[]) => {
      const [o, a, b] = [O, A, B].map((v) => (s.sheets[v] && routes[v] ? what(s.sheets[v]!, routes[v]!, merge.homeOf(s, v)) : []));
      const side = (v: 1 | 2, own: Cover<Piece>[]) => {
        const sheet = s.sheets[v], across = routeAcross(merge, s, v);
        if (!sheet || !across || across.to === undefined) return own;
        const same = signature(what(s.sheets[O]!, across, O)) === signature(what(sheet, stay(merge, sheet.name), merge.homeOf(s, v)));
        return same ? o : [...own, ...inMissing(s, v, o)];
      };
      return [o, side(A, a), side(B, b)] as const;
    };

    // Merged cells.
    const mergesOf = (v: number, route: Route | undefined) => {
      const sheet = s.sheets[v], list = sheet?.elements.find((e) => e.local === "mergeCells");
      return !route ? [] : childrenOf(list, "mergeCell").map((m) => {
        const range = readRange(attribute(m, "ref") ?? ""), after = range && moveRange(route, range);
        return after && (after.r1 !== after.r2 || after.c1 !== after.c2) ? writeRange(after) : "";
      });
    };
    const mo = mergesOf(O, routes[O]);
    const sideMerges = (v: 1 | 2) => {
      const across = routeAcross(merge, s, v), own = s.sheets[v] ? mergesOf(v, stay(merge, "")) : [], here = mergesOf(v, routes[v]);
      if (!across || across.to === undefined) return here;
      const before = mergesOf(O, across);
      return [...here.filter((_, i) => !before.includes(own[i])), ...mo.filter((_, i) => !before[i] || own.includes(before[i]))].filter(Boolean);
    };
    const ma = sideMerges(A), mb = sideMerges(B);
    let merges = alone ? [...ma, ...mb] : [...ma.filter((m) => mb.includes(m) || !mo.includes(m)), ...mb.filter((m) => !ma.includes(m) && !mo.includes(m))];
    const ranges = merges.map((m) => readRange(m)!);
    const lost = new Set<number>();
    // Two merged areas cannot share a cell, and a file where they do is refused by Excel.
    ranges.forEach((x, i) => ranges.forEach((y, j) => {
      if (j <= i || !overlap(x, y)) return;
      const first = ma.includes(merges[i]) ? i : j, second = first === i ? j : i;
      const choice = ask(s, "merge", place(s, x), ["", merges[first], merges[second]], x);
      if (choice !== "a") lost.add(first);
      if (choice !== "b") lost.add(second);
    }));
    merges = merges.filter((_, i) => !lost.has(i));
    const carried = mergesOf(A, routes[A]).filter(Boolean);

    const validations = read((sheet, route, v) => pieces(sheet, route, v, sheet.elements.filter((e) => e.local === "dataValidations").flatMap((e) => childrenOf(e, "dataValidation").map((d) => [d, d]))));
    const formats = read((sheet, route, v) => pieces(sheet, route, v, sheet.elements.filter((e) => e.local === "conditionalFormatting").flatMap((e) => childrenOf(e, "cfRule").map((r) => [r, e]))));
    const links = read((sheet, route, v) => linkPieces(sheet, route, v));
    const clash = (label: string) => ({ range, o, a, b }: { range: Range; o?: Cover<Piece>; a?: Cover<Piece>; b?: Cover<Piece> }) => {
      const say = (c: Cover<Piece> | undefined) => (c ? describe(s, c.item) : "");
      const choice = ask(s, label, place(s, range), [say(o), say(a), say(b)], range);
      return choice === "a" ? a : choice === "b" ? b : o;
    };

    // Notes.
    const [no, na, nb] = [O, A, B].map((v) => {
      const sheet = s.sheets[v], route = routes[v], home = merge.homeOf(s, v);
      return sheet && route ? readNotes(merge.books[home], sheet, route, home) : [];
    });
    const notes: Note[] = [];
    let notesChanged = false;
    const at = (n: Note) => `${n.row}:${n.column}`, say = (n: Note | undefined) => n?.text ?? "";
    for (const key of new Set([...na, ...nb, ...no].map(at))) {
      const x = no.find((n) => at(n) === key);
      const [y, z] = ([A, B] as const).map((v) => (v === A ? na : nb).find((n) => at(n) === key) ?? (x && isMissing(s, v, x.row, x.column) ? x : undefined));
      let kept = y;
      if (!alone && say(y) !== say(z) && say(z) !== say(x)) {
        kept = z;
        if (say(y) !== say(x)) {
          const some = (y ?? z)!, range = { r1: some.row, r2: some.row, c1: some.column, c2: some.column };
          const choice = ask(s, "note", place(s, range), [say(x), say(y), say(z)], range);
          kept = choice === "a" ? y : choice === "b" ? z : x;
        }
      } else if (alone) kept = y ?? z;
      if (kept !== y) notesChanged = true;
      if (kept) notes.push(kept);
    }

    /** `merged` is undefined when B has nothing to say. */
    const planned = ([, a, b]: readonly Cover<Piece>[][], merged: (() => Cover<Piece>[] | undefined)): Planned<Cover<Piece>> => {
      if (alone) return { list: [...a, ...b], changed: false };
      const list = merged();
      return { list: list ?? a, changed: !!list };
    };
    return {
      merges: { list: merges.map((m) => readRange(m)!), changed: !alone && [...merges].sort().join() !== carried.sort().join() },
      validations: planned(validations, () => mergeCovers(...validations, clash("validation"))),
      formats: planned(formats, () => mergeLayers(...formats)),
      links: planned(links, () => mergeCovers(...links, clash("link"))),
      notes: { list: notes, changed: notesChanged }, tables: planTables(s, routes), settings: alone ? new Map() : planSettings(s, routes),
    };
  }

  function pieces(sheet: Sheet, route: Route, version: number, list: [Element, Element][]): Cover<Piece>[] {
    const { bytes } = sheet, styles = merge.books[version].styles;
    const out = new Map<string, Cover<Piece>>();
    for (const [element, holder] of list) {
      const before = readRanges(attribute(holder, "sqref") ?? ""), ranges = moveRanges(route, before);
      if (!ranges.length) continue;
      const dxf = attribute(element, "dxfId");
      const formulas = element.children.filter((c) => /^formula\d?$/.test(c.local)).map((c) => {
        const text = moveRelative(route, textOf(bytes, c), before[0], ranges[0]);
        return offsetFormula(text, 1 - ranges[0].r1, 1 - ranges[0].c1);
      });
      const body = canonical(bytes, element, (name) => ["sqref", "priority", "dxfId", "uid"].includes(name), (c) => /^formula\d?$|^extLst$/.test(c.local));
      const key = `${body}${formulas.map((f) => `\n${f}`).join("")}\n${dxf === undefined ? "" : styles.differentials[Number(dxf)]}`;
      const same = out.get(key);
      if (same) same.ranges.push(...ranges);
      else out.set(key, { key, ranges, item: { version, element, holder, formulas, priority: Number(attribute(element, "priority") ?? 0) } });
    }
    return [...out.values()];
  }
  function linkPieces(sheet: Sheet, route: Route, version: number): Cover<Piece>[] {
    return sheet.elements.filter((e) => e.local === "hyperlinks").flatMap((e) => childrenOf(e, "hyperlink")).flatMap((h) => {
      const ranges = moveRanges(route, readRanges(attribute(h, "ref") ?? ""));
      const target = linkTarget(sheet, h), location = attribute(h, "location");
      const moved = location ? route.transport.text(route, route.formulas.add(location)) : "";
      const key = [target, moved, attribute(h, "tooltip") ?? ""].join("\n");
      return ranges.length ? [{ key, ranges, item: { version, element: h, holder: h, formulas: moved ? [moved] : [], priority: 0 } }] : [];
    });
  }

  function planTables(s: SheetMerge, routes: (Route | undefined)[]): PlannedTable[] {
    const [o, a, b] = [O, A, B].map((v) => (routes[v] ? s.sheets[v]!.tables : []));
    const out: PlannedTable[] = [];
    const { items, order } = s.columns, ofs = [items.ofO, items.ofA, items.ofB];
    for (const name of new Set([...a, ...b].map((t) => t.name.toLowerCase()))) {
      const all = [o, a, b].map((list) => list.find((t) => t.name.toLowerCase() === name));
      const [x, y, z] = all;
      // A table that one side turned back into cells is gone, unless it is not in the base.
      if (x && s.sheets[A] && s.sheets[B] && (!y || !z)) continue;
      const ro = x && routes[O] && moveRange(routes[O], readRange(x.range)!);
      const [ra, rb] = ([A, B] as const).map((v) => {
        const table = all[v], across = routeAcross(merge, s, v), still = x && across && moveRange(across, readRange(x.range)!);
        if (!table || !routes[v]) return undefined;
        return still && writeRange(still) === writeRange(readRange(table.range)!) ? ro : moveRange(routes[v]!, readRange(table.range)!);
      });
      const base = ro ?? ra ?? rb, mine = ra ?? base, theirs = rb ?? base;
      if (!base || !mine || !theirs) continue;
      const edge = (side: "r1" | "r2" | "c1" | "c2", pick: (p: number, q: number) => number) =>
        mine[side] === theirs[side] || (ro && theirs[side] === ro[side]) ? mine[side] : ro && mine[side] === ro[side] ? theirs[side] : pick(mine[side], theirs[side]);
      const range = { r1: edge("r1", Math.min), r2: edge("r2", Math.max), c1: edge("c1", Math.min), c2: edge("c2", Math.max) };
      const version = y ? A : B, source = (y ?? z)!;
      const columns: PlannedTable["columns"] = [];
      for (let c = range.c1; c <= range.c2; c++) {
        const item = order[c - 1];
        const found = [A, B, O].flatMap((v) => {
          const table = all[v], from = table && readRange(table.range);
          if (!from) return [];
          for (let i = 0; i < table.columns.length; i++) if (ofs[v][from.c1 + i] === item) return [{ item, version: v, element: table.columns[i].element }];
          return [];
        });
        if (found.length) columns.push(found[0]);
      }
      if (columns.length !== range.c2 - range.c1 + 1 || out.some((t) => overlap(t.range, range))) {
        notices.push({ code: "not-carried", about: `table ${source.name}`, sheet: s.number });
        continue;
      }
      const totals = [y, z].some((t) => t && Number(attribute(t.root, "totalsRowCount") ?? 0) > 0);
      out.push({ name: source.name, range, header: attribute(source.root, "headerRowCount") !== "0", totals, columns, version, source });
    }
    return out;
  }

  /** Compares the settings of the sheet, each taken whole. */
  function planSettings(s: SheetMerge, routes: (Route | undefined)[]): Map<string, Element | undefined> {
    const taken = new Map<string, Element | undefined>();
    if (!s.sheets[O]) return taken;
    const statesOf = (v: number, route: Route | undefined) => {
      const map = new Map<string, { text: string; element: Element }>();
      if (!route) return map;
      const { bytes, elements } = s.sheets[v]!;
      for (const e of elements) {
        if (SETTINGS.includes(e.local)) map.set(e.local, { text: movedCanonical(bytes, e, route), element: e });
        else if (e.local === "extLst") for (const x of e.children) map.set(`ext:${attribute(x, "uri")}`, { text: movedCanonical(bytes, x, route), element: x });
      }
      return map;
    };
    const states = [O, A, B].map((v) => statesOf(v, routes[v]));
    /** Settings that a side changed, seen from that side. */
    const changed = ([A, B] as const).map((v) => {
      const before = statesOf(O, routeAcross(merge, s, v)), now = statesOf(v, stay(merge, s.sheets[v]!.name));
      return new Set([...before.keys(), ...now.keys()].filter((name) => (before.get(name)?.text ?? "") !== (now.get(name)?.text ?? "")));
    });
    for (const name of new Set(states.flatMap((m) => [...m.keys()]))) {
      if (!changed[1].has(name) || (states[A].get(name)?.text ?? "") === (states[B].get(name)?.text ?? "")) continue;
      // What an extension holds may point to parts that only its own workbook has.
      const element = states[B].get(name)?.element;
      if (changed[0].has(name)) notices.push({ code: "kept-a", about: name, sheet: s.number });
      else if (name.startsWith("ext:") && element && /r:(id|embed)=/.test(new TextDecoder().decode(s.sheets[B]!.bytes.subarray(element.from, element.to)))) notices.push({ code: "not-carried", about: name, sheet: s.number });
      else taken.set(name, element);
    }
    return taken;
  }

  function planNames(): PlannedName[] {
    const { formulas } = merge.context;
    type Found = { source: DefinedName; id: number; slots: Int32Array; text: string };
    const lists = merge.books.map((book, v) => {
      const map = new Map<string, Found>();
      for (const source of book.names) {
        const s = source.sheet < 0 ? undefined : merge.sheets.find((x) => x.sheets[v] === book.sheets[source.sheet]);
        if (source.sheet >= 0 && !s?.present) continue;
        const id = formulas.add(source.text), transport = merge.transports[v], own = s && transport.route(s.sheets[v]!.name);
        const slots = transport.slots(own, id).slice();
        map.set(`${s?.number ?? -1}:${source.name.toLowerCase()}`, { source, id, slots, text: writeSlots(formulas, id, slots) });
      }
      return map;
    });
    const out: PlannedName[] = [];
    for (const key of new Set([...lists[A].keys(), ...lists[B].keys()])) {
      const [x, y, z] = lists.map((l) => l.get(key));
      const s = merge.sheets[Number(key.slice(0, key.indexOf(":")))];
      // A sheet that one side removed keeps the names it had.
      const gone = (v: number) => s && merge.homeOf(s, v) !== v;
      // As for formulas: a side that has what the base becomes there has changed nothing.
      const said = (v: 1 | 2, own: Found | undefined): string => {
        if (gone(v)) return x?.text ?? "";
        const across = merge.across[v - 1], route = s?.sheets[O] && across.route(s.sheets[O].name);
        return own && x && across.explains(route, x.id, own.id, true) ? x.text : (own?.text ?? "");
      };
      const [p, q, r] = [x?.text ?? "", said(A, y), said(B, z)];
      let found: Found | undefined, version = A, text: string | undefined;
      if (q === r || r === p) [found, version, text] = y ? [y, A, q] : [undefined, A, undefined];
      else if (q === p) [found, version] = [z, B];
      else {
        const together = x && y && z && formulas.template(x.id) === formulas.template(y.id) && formulas.template(y.id) === formulas.template(z.id) ? stretchTogether(x.slots, y.slots, z.slots) : undefined;
        if (together) [found, text] = [y, writeSlots(formulas, y!.id, together)];
        else {
          const label = s ? `${s.name}!${(y ?? z)!.source.name}` : (y ?? z)!.source.name;
          const choice = ask(undefined, "name", key, [p, q, r].map((t) => (t ? `${label} = ${t}` : "")) as [string, string, string]);
          [found, version] = choice === "a" ? [y, A] : choice === "b" ? [z, B] : x ? [x, O] : (q < r ? [y, A] : [z, B]);
        }
      }
      if (gone(A) && !found) [found, version] = z ? [z, B] : [x, O];
      if (found) out.push({ name: found.source.name, sheet: s, text: text ?? found.text, version, source: found.source });
    }
    return out;
  }
}

/** Whether a side lacks a row or a column of the base that a conflict keeps in the result. */
function isMissing(s: SheetMerge, v: 1 | 2, row: number, column: number): boolean {
  const lacks = ({ items, order }: SheetMerge["rows"], place: number) => {
    const item = order[place - 1];
    return !!items.o[item] && !(v === A ? items.a : items.b)[item];
  };
  return lacks(s.rows, row) || lacks(s.columns, column);
}
/** What the base says of the rows and columns that a side lacks. */
function inMissing(s: SheetMerge, v: 1 | 2, covers: Cover<Piece>[]): Cover<Piece>[] {
  const strips: Range[] = [];
  s.rows.order.forEach((_, i) => isMissing(s, v, i + 1, 0) && strips.push({ r1: i + 1, r2: i + 1, c1: 1, c2: MAX_COLUMN }));
  s.columns.order.forEach((_, i) => isMissing(s, v, 0, i + 1) && strips.push({ r1: 1, r2: MAX_ROW, c1: i + 1, c2: i + 1 }));
  return covers.flatMap((c) => {
    const ranges = c.ranges.flatMap((r) => strips.filter((t) => overlap(r, t)).map((t) => ({
      r1: Math.max(r.r1, t.r1), r2: Math.min(r.r2, t.r2), c1: Math.max(r.c1, t.c1), c2: Math.min(r.c2, t.c2),
    })));
    return ranges.length ? [{ ...c, ranges }] : [];
  });
}

/** Where each person was looking: it changes at every visit and says nothing about the workbook. */
const GLANCES = new Set(["tabSelected", "topLeftCell", "activePane", "zoomScale", "zoomScaleNormal", "zoomScalePageLayoutView", "zoomScaleSheetLayoutView"]);
function movedCanonical(bytes: Uint8Array, element: Element, route: Route): string {
  const edits = new Edits(bytes);
  if (!rewrite(edits, element, route)) return "";
  const moved = edits.empty ? bytes.subarray(element.from, element.to) : edits.apply(element.from, element.to);
  return canonical(moved, parse(moved), (name) => name === "r:id" || name.endsWith(":id") || name === "uid" || GLANCES.has(name), (e) => e.local === "selection");
}

export function linkTarget(sheet: Sheet, link: Element): string {
  const id = prefixed(link, "id");
  return (id && sheet.relations.find((r) => r.id === id)?.target) || "";
}

/** Says in a few words what a rule or a link does, for the person who has to choose. */
function describe(s: SheetMerge, { version, element, formulas }: Piece): string {
  if (element.local === "hyperlink") return linkTarget(s.sheets[version]!, element) || formulas[0] || "";
  const type = attribute(element, "type"), compares = !["list", "custom", "none", undefined].includes(type);
  return [type, compares && (attribute(element, "operator") ?? "between"), formulas.join(" / ")].filter(Boolean).join(" ");
}

const relation = (sheet: Sheet, type: string): Relation | undefined => sheet.relations.find((r) => r.type === type && !r.external);
export function notesPart(book: Workbook, sheet: Sheet): { path: string; bytes: Uint8Array; root: Element } | undefined {
  const found = relation(sheet, "comments");
  if (!found || !book.package.has(found.target)) return undefined;
  const bytes = book.package.part(found.target);
  return { path: found.target, bytes, root: parse(bytes) };
}
function readNotes(book: Workbook, sheet: Sheet, route: Route, version: number): Note[] {
  const part = notesPart(book, sheet);
  if (!part) return [];
  const authors = childrenOf(child(part.root, "authors"), "author").map((e) => textOf(part.bytes, e));
  return childrenOf(child(part.root, "commentList"), "comment").flatMap((element) => {
    const cell = readRange(attribute(element, "ref") ?? "");
    const row = cell ? route.rows.at(cell.r1) : 0, column = cell ? route.columns.at(cell.c1) : 0;
    if (!row || !column) return [];
    const text = child(element, "text");
    const words = !text ? "" : [...text.children].map((c) => (c.local === "t" ? textOf(part.bytes, c) : childrenOf(c, "t").map((t) => textOf(part.bytes, t)).join(""))).join("");
    return [{ row, column, author: authors[Number(attribute(element, "authorId") ?? 0)] ?? "", text: words, version, element }];
  });
}
