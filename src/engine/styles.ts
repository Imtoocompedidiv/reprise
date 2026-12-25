/**
 * Cell formats. In a file a format is an index into tables that every program rebuilds as it likes, so
 * an index means nothing outside its workbook. Here a format is what it describes, in seven facets that
 * can change independently: one side may put a cell in bold while the other gives it a border.
 */
import { attribute, canonical, child, childrenOf, decode, Edits, type Element, escapeAttribute, parse } from "./xml.ts";

export const NUMBER_FORMAT = 0, FONT = 1, FILL = 2, BORDER = 3, ALIGNMENT = 4, PROTECTION = 5, NAMED_STYLE = 6;
export const FACETS = 7;

/** Codes of the formats that files name by number only, in their English form. */
const BUILT_IN: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: '"$"#,##0_);\\("$"#,##0\\)', 6: '"$"#,##0_);[Red]\\("$"#,##0\\)',
  7: '"$"#,##0.00_);\\("$"#,##0.00\\)', 8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)', 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?",
  13: "# ??/??", 14: "m/d/yyyy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm",
  21: "h:mm:ss", 22: "m/d/yyyy h:mm", 37: "#,##0_);(#,##0)", 38: "#,##0_);[Red](#,##0)", 39: "#,##0.00_);(#,##0.00)",
  40: "#,##0.00_);[Red](#,##0.00)", 41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)', 42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', 44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
};

interface Facet {
  /** Markup that states it, from the first workbook where it was seen. The code itself for a number format. */
  markup: string;
  id?: number;
}

/** Formats seen in the workbooks of one merge. */
export class Formats {
  readonly #facetIds = new Map<string, number>();
  readonly #facets: Facet[] = [];
  readonly #ids = new Map<string, number>();
  readonly #list: number[][] = [];
  readonly #differential = new Map<string, number>();

  facet(kind: number, key: string, markup: string, id?: number): number {
    const full = `${kind}${key}`;
    let n = this.#facetIds.get(full);
    if (n === undefined) {
      this.#facetIds.set(full, (n = this.#facets.length));
      this.#facets.push({ markup, id });
    }
    return n;
  }
  add(facets: number[]): number {
    const key = facets.join();
    let id = this.#ids.get(key);
    if (id === undefined) {
      this.#ids.set(key, (id = this.#list.length));
      this.#list.push(facets);
    }
    return id;
  }
  facets(id: number): number[] {
    return this.#list[id];
  }
  markup(facet: number): Facet {
    return this.#facets[facet];
  }
  code(id: number): string {
    return this.#facets[this.#list[id][NUMBER_FORMAT]].markup;
  }
  /** Numbers the formats that conditions apply, by their markup. */
  differential(key: string): number {
    let id = this.#differential.get(key);
    if (id === undefined) this.#differential.set(key, (id = this.#differential.size));
    return id;
  }
}

function colour(element: Element | undefined): string {
  if (!element) return "";
  const get = (name: string) => attribute(element, name);
  const tint = Number(get("tint") ?? 0);
  const base = get("rgb") ? `rgb${get("rgb")!.toUpperCase().slice(-6)}` : get("theme") ? `theme${get("theme")}` : get("indexed") && get("indexed") !== "64" ? `indexed${get("indexed")}` : "";
  return tint ? `${base}${tint.toFixed(4)}` : base;
}
const isOn = (element: Element) => !["0", "false", "none"].includes(attribute(element, "val") ?? "1");

/** Keys that are equal when the formats look the same, whatever the program that wrote them. */
export function fontKey(font: Element): string {
  const parts: string[] = [];
  for (const c of font.children) {
    if (["family", "charset", "scheme", "extLst"].includes(c.local)) continue;
    if (c.local === "color") parts.push(`color${colour(c)}`);
    else if (c.local === "u") parts.push(isOn(c) ? `u${attribute(c, "val") ?? "single"}` : "");
    else if (["b", "i", "strike", "outline", "shadow", "condense", "extend"].includes(c.local)) parts.push(isOn(c) ? c.local : "");
    else parts.push(`${c.local}${attribute(c, "val") ?? ""}`);
  }
  return parts.filter(Boolean).sort().join("|");
}
function fillKey(bytes: Uint8Array, fill: Element): string {
  const pattern = child(fill, "patternFill");
  if (!pattern) return fill.children.length ? canonical(bytes, fill) : "none";
  const type = attribute(pattern, "patternType") ?? "none";
  if (type === "none") return "none";
  const front = colour(child(pattern, "fgColor"));
  return type === "solid" ? `solid${front}` : `${type}${front}/${colour(child(pattern, "bgColor"))}`;
}
function borderKey(border: Element): string {
  const parts = border.children.flatMap((side) => {
    const style = attribute(side, "style");
    const name = side.local === "start" ? "left" : side.local === "end" ? "right" : side.local;
    return !style || style === "none" ? [] : [`${name}:${style}:${colour(child(side, "color"))}`];
  });
  for (const name of ["diagonalUp", "diagonalDown"]) if (["1", "true"].includes(attribute(border, name) ?? "")) parts.push(name);
  return parts.sort().join("|");
}
const DEFAULTS: Record<string, string[]> = {
  horizontal: ["general"], vertical: ["bottom"], locked: ["1", "true"],
};
function attributesKey(element: Element | undefined): string {
  return (element?.attributes ?? [])
    .filter((a) => !(DEFAULTS[a.name] ?? ["0", "false", ""]).includes(a.value))
    .map((a) => `${a.name}=${a.value === "true" ? "1" : a.value === "false" ? "0" : a.value}`)
    .sort().join("|");
}

const markupOf = (bytes: Uint8Array, element: Element) => decode(bytes, element.from, element.to);
function withoutExtensions(bytes: Uint8Array, element: Element): string {
  const extension = child(element, "extLst");
  return extension ? decode(bytes, element.from, extension.from) + decode(bytes, extension.to, element.to) : markupOf(bytes, element);
}

const EMPTY_SHEET =
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>';

/** The formats of a workbook, as read. */
export class Stylesheet {
  readonly bytes: Uint8Array;
  readonly root: Element;
  /** Number in Formats of each entry of cellXfs. */
  readonly formats: Int32Array;
  /** Number in Formats of each differential format. */
  readonly differentials: number[];
  /** Facet of each font, fill and border, in the order of the file. */
  readonly tables: number[][] = [];
  /** Identifiers of the number formats that the workbook defines. */
  readonly codes = new Map<string, number>();
  /** Named style of each entry of cellStyleXfs. */
  readonly names: string[] = [];

  constructor(known: Formats, bytes?: Uint8Array) {
    this.bytes = bytes ?? new TextEncoder().encode(EMPTY_SHEET);
    this.root = parse(this.bytes);
    const get = (name: string) => child(this.root, name);
    const codes = new Map<number, string>();
    for (const f of childrenOf(get("numFmts"), "numFmt")) codes.set(Number(attribute(f, "numFmtId")), attribute(f, "formatCode") ?? "General");
    for (const [id, code] of codes) this.codes.set(code, id);

    const table = (kind: number, name: string, item: string, key: (e: Element) => string) => {
      this.tables[kind] = childrenOf(get(name), item).map((e) => known.facet(kind, key(e), withoutExtensions(this.bytes, e)));
    };
    table(FONT, "fonts", "font", fontKey);
    table(FILL, "fills", "fill", (e) => fillKey(this.bytes, e));
    table(BORDER, "borders", "border", borderKey);
    const parents = childrenOf(get("cellStyleXfs"), "xf").length;
    for (let i = 0; i < parents; i++) this.names.push("Normal");
    for (const s of childrenOf(get("cellStyles"), "cellStyle")) {
      const index = Number(attribute(s, "xfId"));
      // Built-in styles are translated by some programs, their number is not.
      if (index < parents) this.names[index] = attribute(s, "builtinId") === "0" ? "Normal" : (attribute(s, "name") ?? "Normal");
    }

    const cells = childrenOf(get("cellXfs"), "xf");
    this.formats = Int32Array.from(cells, (xf) => {
      const number = Number(attribute(xf, "numFmtId") ?? 0);
      const code = codes.get(number) ?? BUILT_IN[number] ?? "General";
      const alignment = child(xf, "alignment"), protection = child(xf, "protection");
      const pick = (kind: number, name: string) => this.tables[kind][Number(attribute(xf, name) ?? 0)] ?? known.facet(kind, "", "");
      const named = this.names[Number(attribute(xf, "xfId") ?? 0)] ?? "Normal";
      return known.add([
        known.facet(NUMBER_FORMAT, code, code, codes.has(number) ? undefined : number),
        pick(FONT, "fontId"), pick(FILL, "fillId"), pick(BORDER, "borderId"),
        known.facet(ALIGNMENT, attributesKey(alignment), alignment ? withoutExtensions(this.bytes, alignment) : ""),
        known.facet(PROTECTION, attributesKey(protection), protection ? withoutExtensions(this.bytes, protection) : ""),
        known.facet(NAMED_STYLE, named, named),
      ]);
    });
    // Some programs write no format at all.
    if (!cells.length) this.formats = Int32Array.of(known.add(Array.from({ length: FACETS }, (_, kind) => known.facet(kind, kind === NUMBER_FORMAT ? "General" : kind === NAMED_STYLE ? "Normal" : "", kind === NUMBER_FORMAT ? "General" : kind === NAMED_STYLE ? "Normal" : ""))));
    this.differentials = childrenOf(get("dxfs"), "dxf").map((d) => known.differential(canonical(this.bytes, d)));
  }
  /** Format of an index found in a cell. */
  format(index: number): number {
    return this.formats[index] ?? this.formats[0];
  }
}

const TABLES = ["numFmts", "fonts", "fills", "borders", "cellStyleXfs", "cellXfs", "cellStyles", "dxfs", "tableStyles", "colors", "extLst"];
/** A stylesheet that receives the formats it lacks. */
export class StyleWriter {
  readonly #known: Formats;
  readonly #sheet: Stylesheet;
  readonly #indexes = new Map<number, number>();
  readonly #facets: number[][];
  readonly #codes: Map<string, number>;
  readonly #differentials: number[];
  /** Markup to add to each table. */
  readonly #added = new Map<string, string[]>();

  constructor(known: Formats, sheet: Stylesheet) {
    this.#known = known;
    this.#sheet = sheet;
    this.#facets = sheet.tables.map((list) => [...list]);
    this.#codes = new Map(sheet.codes);
    this.#differentials = [...sheet.differentials];
    sheet.formats.forEach((format, i) => {
      if (!this.#indexes.has(format)) this.#indexes.set(format, i);
    });
  }
  #add(table: string, markup: string) {
    const list = this.#added.get(table);
    if (list) list.push(markup);
    else this.#added.set(table, [markup]);
  }

  /** Index of a format in the stylesheet. */
  index(format: number): number {
    let index = this.#indexes.get(format);
    if (index !== undefined) return index;
    const facets = this.#known.facets(format), markup = (kind: number) => this.#known.markup(facets[kind]).markup;
    const place = (kind: number, table: string) => {
      const list = this.#facets[kind], found = list.indexOf(facets[kind]);
      if (found >= 0 || !markup(kind)) return Math.max(0, found);
      this.#add(table, markup(kind));
      return list.push(facets[kind]) - 1;
    };
    const font = place(FONT, "fonts"), fill = place(FILL, "fills"), border = place(BORDER, "borders");
    const number = this.#known.markup(facets[NUMBER_FORMAT]);
    let code = number.id ?? this.#codes.get(number.markup);
    if (code === undefined) {
      code = Math.max(163, ...this.#codes.values()) + 1;
      this.#codes.set(number.markup, code);
      this.#add("numFmts", `<numFmt numFmtId="${code}" formatCode="${escapeAttribute(number.markup)}"/>`);
    }
    const parent = Math.max(0, this.#sheet.names.indexOf(markup(NAMED_STYLE)));
    const applied = Object.entries({ NumberFormat: code, Font: font, Fill: fill, Border: border, Alignment: markup(ALIGNMENT), Protection: markup(PROTECTION) });
    const inner = markup(ALIGNMENT) + markup(PROTECTION);
    this.#add("cellXfs", `<xf numFmtId="${code}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="${parent}"${applied.map(([name, on]) => (on ? ` apply${name}="1"` : "")).join("")}${inner ? `>${inner}</xf>` : "/>"}`);
    index = this.#sheet.formats.length + this.#added.get("cellXfs")!.length - 1;
    this.#indexes.set(format, index);
    return index;
  }

  /** Index of a differential format of another stylesheet. */
  differential(from: Stylesheet, index: number): number {
    const wanted = from.differentials[index];
    if (wanted === undefined) return 0;
    const found = this.#differentials.indexOf(wanted);
    if (found >= 0) return found;
    this.#add("dxfs", withoutExtensions(from.bytes, childrenOf(child(from.root, "dxfs"), "dxf")[index]));
    return this.#differentials.push(wanted) - 1;
  }

  /** The part with its additions, or undefined if nothing was added. */
  result(): Uint8Array | undefined {
    const { bytes, root } = this.#sheet, edits = new Edits(bytes);
    for (const name of TABLES) {
      const items = this.#added.get(name), element = child(root, name);
      if (!items) continue;
      if (element) {
        edits.append(element, items.join(""));
        edits.set(element, "count", String(element.children.length + items.length));
      } else {
        // The schema fixes the order of the tables.
        const next = root.children.find((c) => TABLES.indexOf(c.local) > TABLES.indexOf(name));
        edits.insert(next?.from ?? root.close, `<${name} count="${items.length}">${items.join("")}</${name}>`);
      }
    }
    return edits.empty ? undefined : edits.apply();
  }
}
