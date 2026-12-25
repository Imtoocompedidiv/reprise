/** Reads a produced file into plain values, for comparisons with a model. */
import { Context, readWorkbook } from "../../src/engine/workbook.ts";
import { attribute, childrenOf, textOf } from "../../src/engine/xml.ts";
import { address, readRange, writeRange } from "../../src/engine/refs.ts";
import { writeContent, writeRef, type Model } from "./model.ts";

export interface Plain {
  sheets: { name: string; cells: Record<string, string | number | boolean>; looks: Record<string, string>; heights: Record<number, number>; areas: string[] }[];
  names: Record<string, string>;
}
const sorted = <T>(entries: [string, T][]) => Object.fromEntries(entries.sort(([x], [y]) => (x < y ? -1 : 1))) as Record<string, T>;

export async function readPlain(bytes: Uint8Array): Promise<Plain> {
  const context = new Context(), book = await readWorkbook(bytes, "", context);
  return {
    names: sorted(book.names.map((n) => [n.name, n.text])),
    sheets: book.sheets.map((s) => {
      const cells: [string, string | number | boolean][] = [], looks: [string, string][] = [];
      const { grid } = s;
      for (let r = 1; r <= grid.rows; r++)
        for (let k = grid.start[r]; k < grid.start[r + 1]; k++) {
          const c = grid.content[k], key = address(r, grid.column[k]);
          if (c > 0) cells.push([key, context.values.data[c]!]);
          else if (c < 0) cells.push([key, `=${context.formulas.texts[grid.formulas[-c - 1].id]}`]);
          const [code, font, fill, border] = context.formats.facets(book.styles.format(grid.style[k])).map((f) => context.formats.markup(f).markup);
          const look = [/<b\/>/.test(font), /rgb="FF(\w+)"/.exec(fill)?.[1], code === "General" ? undefined : code, /thin/.test(border)];
          if (look.some(Boolean)) looks.push([key, JSON.stringify(look)]);
        }
      const heights: [string, number][] = [...grid.rowElements].flatMap(([r, e]) => (attribute(e, "customHeight") ? [[String(r), Number(attribute(e, "ht"))]] : []));
      const list = (local: string, item: string, name: string) => s.elements.filter((e) => e.local === local).flatMap((e) => (item === local ? [e] : childrenOf(e, item))).flatMap((e) => {
        const inner = e.children.find((c) => c.local === "cfRule") ?? e, formula = inner.children.find((c) => /^formula/.test(c.local));
        return (attribute(e, name) ?? "").split(" ").map((ref) => `${item} ${writeRange(readRange(ref)!)} ${formula ? textOf(s.bytes, formula) : ""}`);
      });
      const areas = [...list("mergeCells", "mergeCell", "ref"), ...list("dataValidations", "dataValidation", "sqref"), ...list("conditionalFormatting", "conditionalFormatting", "sqref")].sort();
      return { name: s.name, cells: sorted(cells), looks: sorted(looks), heights: sorted(heights), areas };
    }),
  };
}
/** The same view of a model, computed without the engine. */
export function plainOf(m: Model): Plain {
  const kinds = { merge: "mergeCell", validation: "dataValidation", format: "conditionalFormatting" };
  return {
    names: sorted(m.names.map((n) => [n.name, writeRef(m, undefined, { ...n.ref, absolute: true })])),
    sheets: m.sheets.map((s) => {
      const place = (key: string) => {
        const [r, c] = key.split(":").map(Number), [y, x] = [s.rows.indexOf(r) + 1, s.columns.indexOf(c) + 1];
        return y && x ? address(y, x) : undefined;
      };
      const live = <T, U>(map: Map<string, T>, value: (v: T) => U) => sorted([...map].flatMap(([key, v]): [string, U][] => (place(key) ? [[place(key)!, value(v)]] : [])));
      return {
        name: s.name, cells: live(s.cells, (c) => writeContent(m, s, c)), looks: live(s.looks, (l) => JSON.stringify([!!l.bold, l.fill, l.code, !!l.border])),
        heights: sorted([...s.heights].flatMap(([r, h]): [string, number][] => (s.rows.includes(r) ? [[String(s.rows.indexOf(r) + 1), h]] : []))),
        areas: s.areas.map((a) => `${kinds[a.kind]} ${writeRef(m, s, { sheet: s.id, row: a.first[0], column: a.first[1], toRow: a.last[0], toColumn: a.last[1] })} ${a.kind === "merge" ? "" : a.text}`).sort(),
      };
    }),
  };
}
