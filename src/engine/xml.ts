/**
 * XML read as bytes, with the position of everything. A part is never serialised again from a tree:
 * edits replace spans of the original bytes, and whatever they do not name stays as it was written.
 */
import { WorkbookError } from "./errors.ts";

export interface Attribute {
  name: string;
  value: string;
  /** Start of the name. */
  start: number;
  /** Span of the raw value, between the quotes. */
  from: number;
  to: number;
}
export interface Element {
  name: string;
  /** Name without its namespace prefix. */
  local: string;
  attributes: Attribute[];
  children: Element[];
  from: number;
  /** End of the start tag, after its ">". */
  open: number;
  /** Start of the end tag, or the end of the element when it is self-closing. */
  close: number;
  to: number;
}

const LT = 60, GT = 62, SLASH = 47, BANG = 33, QUESTION = 63, EQUALS = 61;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
export const encode = (text: string) => encoder.encode(text);
export function concat(list: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(list.reduce((n, bytes) => n + bytes.length, 0));
  let at = 0;
  for (const bytes of list) {
    all.set(bytes, at);
    at += bytes.length;
  }
  return all;
}

const invalid = (detail: string) => new WorkbookError("xml", detail);

/** Decodes a span. Most spans are short ASCII, for which a TextDecoder call costs more than the loop. */
export function decode(bytes: Uint8Array, from: number, to: number): string {
  if (to - from < 48) {
    let text = "";
    for (let i = from; i < to; i++) {
      const byte = bytes[i];
      if (byte > 127) return decodeUtf8(bytes, from, to);
      text += String.fromCharCode(byte);
    }
    return text;
  }
  return decodeUtf8(bytes, from, to);
}
function decodeUtf8(bytes: Uint8Array, from: number, to: number): string {
  try {
    return utf8.decode(bytes.subarray(from, to));
  } catch {
    throw invalid("text is not UTF-8");
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function unescape(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
    if (name[0] !== "#") return NAMED[name] ?? whole;
    const code = name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
export const escapeText = (text: string) =>
  text.replace(/[&<>\r]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&#13;"));
/** Texts of cells write what XML cannot hold as _x000D_, and an underscore that would be read so as _x005F_. */
export const decodeString = (text: string) => (text.includes("_x") ? text.replace(/_x([\da-fA-F]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16))) : text);
export const encodeString = (text: string) =>
  text.replace(/_(?=x[\da-fA-F]{4}_)/g, "_x005F_").replace(/[^\t\n\x20-\ufffd]|\p{Surrogate}/gu, (c) => (c > "\uffff" ? c : `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`));
export const escapeAttribute = (text: string) =>
  text.replace(/[&<>"\n\r\t]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : `&#${c.charCodeAt(0)};`);

const isSpace = (byte: number) => byte === 32 || byte === 10 || byte === 13 || byte === 9;

export function startsWith(bytes: Uint8Array, at: number, needle: string): boolean {
  let k = 0;
  while (k < needle.length && bytes[at + k] === needle.charCodeAt(k)) k++;
  return k === needle.length;
}
export function indexOf(bytes: Uint8Array, needle: string, from: number): number {
  const first = needle.charCodeAt(0);
  let i = bytes.indexOf(first, from);
  while (i >= 0 && !startsWith(bytes, i, needle)) i = bytes.indexOf(first, i + 1);
  return i;
}

/** Reads the start tag at `from`. The caller knows that a name follows the "<". */
export function readTag(bytes: Uint8Array, from: number): Element {
  let at = from + 1;
  while (at < bytes.length && !isSpace(bytes[at]) && bytes[at] !== GT && bytes[at] !== SLASH) at++;
  const name = decode(bytes, from + 1, at);
  if (!name) throw invalid(`unexpected "<" at byte ${from}`);
  const attributes: Attribute[] = [];
  for (;;) {
    while (isSpace(bytes[at])) at++;
    if (bytes[at] === GT || bytes[at] === SLASH) break;
    const start = at;
    while (at < bytes.length && bytes[at] !== EQUALS && !isSpace(bytes[at]) && bytes[at] !== GT) at++;
    const attribute = decode(bytes, start, at);
    while (isSpace(bytes[at])) at++;
    if (bytes[at] !== EQUALS) throw invalid(`attribute without a value at byte ${start}`);
    at++;
    while (isSpace(bytes[at])) at++;
    const quote = bytes[at];
    if (quote !== 34 && quote !== 39) throw invalid(`attribute without quotes at byte ${start}`);
    const end = bytes.indexOf(quote, at + 1);
    if (end < 0) throw invalid("unterminated attribute");
    attributes.push({ name: attribute, value: unescape(decode(bytes, at + 1, end)), start, from: at + 1, to: end });
    at = end + 1;
  }
  const empty = bytes[at] === SLASH;
  if (empty) at++;
  if (bytes[at] !== GT) throw invalid(`malformed tag at byte ${from}`);
  at++;
  const colon = name.indexOf(":");
  return {
    name, local: colon < 0 ? name : name.slice(colon + 1), attributes, children: [],
    from, open: at, close: empty ? at : -1, to: empty ? at : -1,
  };
}

/** Skips a comment, a processing instruction or a CDATA section that starts at `at`. */
function skipMarkup(bytes: Uint8Array, at: number): number {
  const end = bytes[at + 1] === QUESTION ? "?>" : bytes[at + 2] === 91 /* [ */ ? "]]>" : "-->";
  if (bytes[at + 1] === BANG && bytes[at + 2] !== 45 && bytes[at + 2] !== 91) throw invalid("document type declarations are refused");
  const stop = indexOf(bytes, end, at);
  if (stop < 0) throw invalid("unterminated markup");
  return stop + end.length;
}

/** Parses the element that starts at or after `from`, and only that one. */
export function parseElement(bytes: Uint8Array, from: number): Element {
  let at = bytes.indexOf(LT, from);
  while (at >= 0 && (bytes[at + 1] === BANG || bytes[at + 1] === QUESTION)) at = bytes.indexOf(LT, skipMarkup(bytes, at));
  if (at < 0) throw invalid("no element");
  const root = readTag(bytes, at);
  if (root.to >= 0) return root;
  const stack = [root];
  at = root.open;
  while (stack.length) {
    at = bytes.indexOf(LT, at);
    if (at < 0) throw invalid(`"${stack[stack.length - 1].name}" is never closed`);
    const next = bytes[at + 1];
    if (next === SLASH) {
      const element = stack.pop()!;
      const end = bytes.indexOf(GT, at);
      if (end < 0 || decode(bytes, at + 2, end).trimEnd() !== element.name) throw invalid(`"${element.name}" is closed by another tag`);
      element.close = at;
      element.to = at = end + 1;
    } else if (next === BANG || next === QUESTION) {
      at = skipMarkup(bytes, at);
    } else {
      const element = readTag(bytes, at);
      stack[stack.length - 1].children.push(element);
      if (element.to < 0) stack.push(element);
      at = element.open;
    }
  }
  return root;
}

/** Parses a whole part. */
export function parse(bytes: Uint8Array): Element {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) throw invalid("UTF-16 is not supported");
  return parseElement(bytes, 0);
}

export function attribute(element: Element, name: string): string | undefined {
  for (const a of element.attributes) if (a.name === name) return a.value;
  return undefined;
}
/** Value of an attribute in a namespace, whatever its prefix: `relation(el, "id")` finds r:id. */
export function prefixed(element: Element, local: string): string | undefined {
  for (const a of element.attributes) if (a.name.endsWith(`:${local}`) && !a.name.startsWith("xmlns:")) return a.value;
  return undefined;
}
/** Prefix of the namespace of an element, with its colon. */
export const prefixOf = (element: Element) => element.name.slice(0, element.name.length - element.local.length);
export const flag = (element: Element, name: string, fallback = false) => {
  const value = attribute(element, name);
  return value === undefined ? fallback : value === "1" || value === "true" || value === "on";
};
export const child = (element: Element, local: string) => element.children.find((c) => c.local === local);
export const childrenOf = (element: Element | undefined, local: string) => element?.children.filter((c) => c.local === local) ?? [];
export function* descendants(element: Element, local?: string): Generator<Element> {
  for (const c of element.children) {
    if (!local || c.local === local) yield c;
    yield* descendants(c, local);
  }
}

/** Characters as the format wants them read: one kind of line end, and entities resolved. */
function characters(raw: string): string {
  return unescape(raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw);
}
/** Character data directly inside an element. */
export function textOf(bytes: Uint8Array, element: Element): string {
  const { open, close } = element;
  const markup = bytes.indexOf(LT, open);
  if (markup < 0 || markup >= close) return characters(decode(bytes, open, close));
  let text = "";
  let at = open;
  const skip = new Map(element.children.map((c) => [c.from, c.to]));
  while (at < close) {
    let next = bytes.indexOf(LT, at);
    if (next < 0 || next > close) next = close;
    text += characters(decode(bytes, at, next));
    if (next === close) break;
    const end = skip.get(next) ?? skipMarkup(bytes, next);
    if (bytes[next + 1] === BANG && bytes[next + 2] === 91) text += decode(bytes, next + 9, end - 3);
    at = end;
  }
  return text;
}

/**
 * A text that is equal for two elements that mean the same thing: prefixes, namespace declarations,
 * order of attributes, quotes, spaces between tags and revision identifiers do not count.
 */
export function canonical(
  bytes: Uint8Array, element: Element, ignore: (attribute: string, element: string) => boolean = () => false, skip: (child: Element) => boolean = () => false,
): string {
  const attributes = element.attributes
    .filter((a) => a.name !== "xmlns" && !/^(xmlns|xr\d*|x14ac):|^mc:Ignorable$/.test(a.name) && !ignore(a.name, element.local))
    .map((a) => `${a.name.slice(a.name.indexOf(":") + 1)}=${JSON.stringify(a.value)}`)
    .sort();
  const inside = element.children.length
    ? element.children.filter((c) => !skip(c)).map((c) => canonical(bytes, c, ignore, skip)).join("")
    : JSON.stringify(textOf(bytes, element));
  return `<${element.local} ${attributes.join(" ")}>${inside}</>`;
}

/** Replacements in one part, applied in one pass. */
export class Edits {
  readonly bytes: Uint8Array;
  #list: { from: number; to: number; by: string | Uint8Array }[] = [];
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  get empty() {
    return this.#list.length === 0;
  }
  replace(from: number, to: number, by: string | Uint8Array) {
    this.#list.push({ from, to, by });
  }
  insert(at: number, text: string) {
    this.replace(at, at, text);
  }
  /** Removes an element, and forgets what was asked for inside it. */
  remove(element: Element) {
    if (element.children.length) this.#list = this.#list.filter((e) => e.from < element.from || e.to > element.to);
    this.replace(element.from, element.to, "");
  }
  /** Changes an attribute, adds it, or removes it when the value is undefined. */
  set(element: Element, name: string, value: string | undefined) {
    const found = element.attributes.find((a) => a.name === name);
    if (found && value === undefined) this.replace(found.start, found.to + 1, "");
    else if (found && value !== found.value) this.replace(found.from, found.to, escapeAttribute(value!));
    else if (!found && value !== undefined) this.insert(element.from + 1 + element.name.length, ` ${name}="${escapeAttribute(value)}"`);
  }
  setText(element: Element, text: string) {
    if (element.close === element.open) this.append(element, escapeText(text));
    else this.replace(element.open, element.close, escapeText(text));
  }
  /** Adds markup as the last thing inside an element, even when it is written `<a/>`. */
  append(element: Element, markup: string) {
    if (!markup) return;
    if (this.bytes[element.open - 2] === SLASH && element.close === element.open) {
      this.replace(element.open - 2, element.open, `>${markup}</${element.name}>`);
    } else this.insert(element.close, markup);
  }
  /** The bytes from `start` to `end` with the edits that fall there, by default the whole part. */
  apply(start = 0, end = this.bytes.length): Uint8Array {
    if (this.empty) return this.bytes.subarray(start, end);
    // A stable sort keeps insertions made at the same place in the order they were asked.
    const list = this.#list
      .filter((edit) => edit.from >= start && edit.to <= end)
      .map((edit) => ({ ...edit, data: typeof edit.by === "string" ? encode(edit.by) : edit.by }))
      .sort((a, b) => a.from - b.from || a.to - b.to);
    const out = new Uint8Array(list.reduce((n, e) => n + e.data.length - (e.to - e.from), end - start));
    let read = start, write = 0;
    for (const edit of list) {
      if (edit.from < read) throw new Error(`Overlapping edits at byte ${edit.from}`);
      out.set(this.bytes.subarray(read, edit.from), write);
      write += edit.from - read;
      out.set(edit.data, write);
      write += edit.data.length;
      read = edit.to;
    }
    out.set(this.bytes.subarray(read, end), write);
    return out;
  }
  /** An element as it reads after the edits. */
  markup(element: Element): string {
    return new TextDecoder().decode(this.apply(element.from, element.to));
  }
}
