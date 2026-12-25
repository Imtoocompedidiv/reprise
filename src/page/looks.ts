/** What a format looks like: classes for the grid, and the format itself when it is the question. Works in the thread of the engine. */
import type { Workbook } from "../engine/workbook.ts";
import { ALIGNMENT, FILL, FONT, type Formats } from "../engine/styles.ts";
import { attribute, child, encode, type Element, flag, parse } from "../engine/xml.ts";
import type { CellView, Dress } from "./protocol.ts";

export interface Look {
  classes: string;
  align: CellView["align"] | undefined;
}

/** Colours of a theme, in the order that formats number them: the first four are swapped in the file. */
const THEME = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];

function themeOf(book: Workbook): string[] {
  const path = book.package.relations(book.path).find((r) => r.type === "theme")?.target;
  const elements = path && book.package.has(path) ? child(parse(book.package.part(path)), "themeElements") : undefined, scheme = elements && child(elements, "clrScheme");
  return THEME.map((name) => {
    const colour = scheme && child(scheme, name)?.children[0];
    return (colour && (attribute(colour, "lastClr") ?? attribute(colour, "val"))) ?? "";
  });
}
/** Mixes a colour with white, or with black when the tint is negative. */
function tinted(hex: string, tint: number): string {
  const channels = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `#${channels.map((c) => Math.round(tint < 0 ? c * (1 + tint) : c + (255 - c) * tint).toString(16).padStart(2, "0")).join("")}`;
}

export class Looks {
  readonly #formats: Formats;
  readonly #themes: string[][];
  readonly #known = new Map<number, Look>();

  constructor(formats: Formats, books: Workbook[]) {
    this.#formats = formats;
    this.#themes = books.map(themeOf);
  }
  #element(format: number, facet: number): Element | undefined {
    const { markup } = this.#formats.markup(this.#formats.facets(format)[facet]);
    return markup.startsWith("<") ? parse(encode(markup)) : undefined;
  }

  /** For the grid, where colours are left out: there they say who changed what. */
  look(format: number): Look {
    let look = this.#known.get(format);
    if (look) return look;
    const font = this.#element(format, FONT), alignment = this.#element(format, ALIGNMENT), pattern = this.#element(format, FILL)?.children[0];
    const has = (name: string) => {
      const e = font && child(font, name);
      return !!e && !["0", "false", "none"].includes(attribute(e, "val") ?? "1");
    };
    const classes = (["b", "i", "u", "strike"] as const).flatMap((name) => (has(name) ? [{ b: "bold", i: "italic", u: "underline", strike: "strike" }[name]] : []));
    if (this.#size(font) >= 14) classes.push("large");
    if (pattern && !["none", undefined].includes(attribute(pattern, "patternType")) && !/^(FF)?FFFFFF$/i.test(attribute(child(pattern, "fgColor") ?? pattern, "rgb") ?? "")) classes.push("filled");
    if (alignment && flag(alignment, "wrapText")) classes.push("wrap");
    const horizontal = alignment && attribute(alignment, "horizontal");
    const align = horizontal === "left" || horizontal === "right" || horizontal === "center" ? horizontal : horizontal === "centerContinuous" ? "center" : undefined;
    this.#known.set(format, (look = { classes: classes.join(" "), align }));
    return look;
  }
  #size(font: Element | undefined): number {
    const size = font && child(font, "sz");
    return Number((size && attribute(size, "val")) ?? 11);
  }

  /** The format as the workbook of a version shows it. */
  dress(format: number, version: number): Dress {
    const font = this.#element(format, FONT), pattern = this.#element(format, FILL)?.children[0];
    return {
      classes: this.look(format).classes.replace(/filled|wrap|large/g, "").trim(), size: Math.min(20, Math.max(12, this.#size(font) * 1.35)),
      ink: this.#colour(font && child(font, "color"), version), fill: pattern && attribute(pattern, "patternType") === "solid" ? this.#colour(child(pattern, "fgColor"), version) : undefined,
    };
  }
  /** Undefined for the numbered colours of old files, whose table is not read. */
  #colour(element: Element | undefined, version: number): string | undefined {
    if (!element) return undefined;
    const theme = attribute(element, "theme"), hex = theme === undefined ? attribute(element, "rgb")?.slice(-6) : this.#themes[version][Number(theme)];
    return hex && /^[\da-f]{6}$/i.test(hex) ? tinted(hex, Number(attribute(element, "tint") ?? 0)) : undefined;
  }
}
