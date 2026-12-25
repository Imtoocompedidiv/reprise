/**
 * Formulas. Each one is split into a template, shared by every formula of the same shape, and the list
 * of the references that fill it. "D8*E8" and "D9*E9" have one template, hence one syntax tree, and two
 * short lists of numbers. Moving rows only changes the lists.
 */
import { columnName, columnNumber } from "./refs.ts";

export const CELL = 1, AREA = 2, COLUMNS = 3, ROWS = 4, DEAD = 5, TABLE = 6, NAMED = 7;
/** Numbers stored per reference: kind, "$" bits, sheet, second sheet or text, r1, c1, r2, c2. */
export const STRIDE = 8;
export const ABS_R1 = 1, ABS_C1 = 2, ABS_R2 = 4, ABS_C2 = 8;

export interface Reference {
  kind: number;
  abs: number;
  /** Sheet as written, without quotes. Name of the table for a structured reference. */
  sheet?: string;
  /** Last sheet of a 3-D reference, columns of a structured one, or a name that belongs to a sheet. */
  extra?: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  /** Span in the text of the formula, and end of its sheet prefix. */
  from: number;
  body: number;
  to: number;
}

const WORD = "[\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\?]*";
const PREFIX = `(?:'((?:[^']|'')+)'|((?:\\[\\d+\\])?(?:${WORD})?(?::${WORD})?))!`;
const COL = "(\\$?)([A-Z]{1,3})", ROW = "(\\$?)([1-9]\\d{0,6})";
const AFTER = "(?![\\p{L}\\p{N}_.(\\[])";
const prefix = new RegExp(PREFIX, "uy");
const cell = new RegExp(`${COL}${ROW}(?::${COL}${ROW})?${AFTER}`, "uy");
const columns = new RegExp(`${COL}:${COL}${AFTER}`, "uy");
const rows = new RegExp(`${ROW}:${ROW}${AFTER}`, "uy");
const word = new RegExp(WORD, "uy");
const string = /"(?:[^"]|"")*"/y;
const number = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const error = /#(?:REF!|N\/A|DIV\/0!|NAME\?|NULL!|NUM!|VALUE!|SPILL!|CALC!|FIELD!|BLOCKED!|CONNECT!|GETTING_DATA|UNKNOWN!)/y;
const operator = /<>|<=|>=|[-+*/^&=<>%@#:]/y;

function at(regexp: RegExp, text: string, from: number) {
  regexp.lastIndex = from;
  return regexp.exec(text);
}
/** End of a bracketed text that starts at `from`; "'" escapes the next character. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "'") i++;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i + 1;
  }
  return text.length;
}

const dollar = (sign: string | undefined, bit: number) => (sign ? bit : 0);

export const SEPARATOR = "\u001f";
/**
 * Reads a formula into tokens. The first character of a token is its type: s reference, f function,
 * n name, 0 number, " string, e error, b boolean, x reference to another workbook, { array, or the
 * operator or punctuation itself. Text that is not a formula of a known form becomes a "?" token.
 */
export function lex(text: string): { tokens: string[]; references: Reference[] } {
  const tokens: string[] = [], references: Reference[] = [];
  const refer = (part: Partial<Reference> & { kind: number; from: number; body: number; to: number }) => {
    references.push({ abs: 0, r1: 0, c1: 0, r2: 0, c2: 0, ...part });
    tokens.push("s");
  };
  let i = 0;
  let m: RegExpExecArray | null;
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\n" || c === "\r" || c === "\t") {
      let next = i + 1;
      while (next < text.length && " \n\r\t".includes(text[next])) next++;
      // Between two references a space is the intersection operator.
      const last = tokens.at(-1);
      if (last && (last === "s" || last === ")" || last[0] === "n") && next < text.length && /[\p{L}$'(_]/u.test(text[next])) tokens.push(" ");
      i = next;
      continue;
    }
    if (c === '"' && (m = at(string, text, i))) {
      tokens.push(m[0]);
      i += m[0].length;
      continue;
    }
    if (c === "{") {
      let end = i;
      let quoted = false;
      while (end < text.length && (quoted || text[end] !== "}")) if (text[end++] === '"') quoted = !quoted;
      tokens.push(text.slice(i, end + 1));
      i = end + 1;
      continue;
    }
    if ("(),;".includes(c)) {
      tokens.push(c);
      i++;
      continue;
    }
    let body = i, sheet: string | undefined, extra: string | undefined;
    if ((c === "'" || c === "[" || /[\p{L}_\\]/u.test(c)) && (m = at(prefix, text, i)) && m[0].length > 1) {
      body = i + m[0].length;
      const name = m[1] !== undefined ? m[1].replaceAll("''", "'") : m[2];
      if (name.includes("[")) {
        // Another workbook. Its rows are not ours to move, so the reference stays as it is.
        const end = (at(cell, text, body) ?? at(columns, text, body) ?? at(rows, text, body) ?? at(word, text, body) ?? at(error, text, body))?.[0].length ?? 0;
        tokens.push("x" + text.slice(i, body + end));
        i = body + end;
        continue;
      }
      const colon = name.indexOf(":");
      sheet = colon < 0 ? name : name.slice(0, colon);
      extra = colon < 0 ? undefined : name.slice(colon + 1);
    }
    if ((m = at(cell, text, body))) {
      const single = m[6] === undefined;
      const abs = dollar(m[3], ABS_R1) | dollar(m[1], ABS_C1) | dollar(m[7], ABS_R2) | dollar(m[5], ABS_C2);
      const r1 = Number(m[4]), c1 = columnNumber(m[2]);
      refer({
        kind: single ? CELL : AREA, abs, sheet, extra, r1, c1,
        r2: single ? r1 : Number(m[8]), c2: single ? c1 : columnNumber(m[6]), from: i, body, to: body + m[0].length,
      });
      i = body + m[0].length;
      continue;
    }
    if ((m = at(columns, text, body))) {
      refer({
        kind: COLUMNS, abs: dollar(m[1], ABS_C1) | dollar(m[3], ABS_C2), sheet, extra, r1: 0, c1: columnNumber(m[2]),
        r2: 0, c2: columnNumber(m[4]), from: i, body, to: body + m[0].length,
      });
      i = body + m[0].length;
      continue;
    }
    if ((m = at(rows, text, body))) {
      refer({
        kind: ROWS, abs: dollar(m[1], ABS_R1) | dollar(m[3], ABS_R2), sheet, extra, r1: Number(m[2]), c1: 0,
        r2: Number(m[4]), c2: 0, from: i, body, to: body + m[0].length,
      });
      i = body + m[0].length;
      continue;
    }
    if (text[body] === "#" && (m = at(error, text, body))) {
      if (m[0] === "#REF!") refer({ kind: DEAD, sheet, from: i, body, to: body + 5 });
      else tokens.push("e" + m[0]);
      i = body + m[0].length;
      continue;
    }
    if ((m = at(word, text, body))) {
      const end = body + m[0].length;
      if (text[end] === "(") {
        tokens.push("f" + m[0].toUpperCase());
        i = end + 1;
      } else if (text[end] === "[") {
        const stop = closing(text, end);
        refer({ kind: TABLE, sheet: m[0], extra: text.slice(end, stop), from: i, body, to: stop });
        i = stop;
      } else if (sheet !== undefined) {
        refer({ kind: NAMED, sheet, extra: m[0], from: i, body, to: end });
        i = end;
      } else {
        tokens.push(/^(TRUE|FALSE)$/i.test(m[0]) ? "b" + m[0].toUpperCase() : "n" + m[0]);
        i = end;
      }
      continue;
    }
    if ((m = at(number, text, i))) {
      tokens.push("0" + m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = at(operator, text, i))) {
      tokens.push(m[0]);
      i += m[0].length;
      continue;
    }
    tokens.push("?" + text.slice(i));
    break;
  }
  return { tokens, references };
}

export type Tree =
  | { is: "number"; value: number }
  | { is: "text"; value: string }
  | { is: "boolean"; value: boolean }
  | { is: "error"; value: string }
  | { is: "reference"; slot: number }
  | { is: "name"; value: string }
  | { is: "array"; rows: Tree[][] }
  | { is: "call"; name: string; args: Tree[] }
  | { is: "binary"; operator: string; left: Tree; right: Tree }
  | { is: "prefix" | "postfix"; operator: string; of: Tree }
  | { is: "missing" }
  | { is: "unknown" };

/** Binding strength, weakest first. A minus sign binds tighter than "^": in a sheet, -2^2 is 4. */
const STRENGTH: Record<string, number> = {
  "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5, " ": 8, ":": 9,
};

export function parseTokens(tokens: string[]): Tree {
  let i = 0, slot = 0;
  const operand = (): Tree => {
    const token = tokens[i++];
    if (token === undefined) return { is: "missing" };
    switch (token[0]) {
      case "s": return { is: "reference", slot: slot++ };
      case "0": return { is: "number", value: Number(token.slice(1)) };
      case '"': return { is: "text", value: token.slice(1, -1).replaceAll('""', '"') };
      case "b": return { is: "boolean", value: token === "bTRUE" };
      case "e": return { is: "error", value: token.slice(1) };
      case "n": return { is: "name", value: token.slice(1) };
      case "{": return arrayConstant(token);
      case "+": case "-": case "@": return { is: "prefix", operator: token, of: expression(6) };
      case "(": {
        const inside = expression(0);
        // A union of references, as in SUM((A1:A3,C1:C3)).
        let union = inside;
        while (tokens[i] === ",") {
          i++;
          union = { is: "binary", operator: ",", left: union, right: expression(0) };
        }
        if (tokens[i] === ")") i++;
        return union;
      }
      case "f": {
        const args: Tree[] = [];
        if (tokens[i] === ")") i++;
        else
          for (;;) {
            args.push(tokens[i] === "," || tokens[i] === ")" ? { is: "missing" } : expression(0));
            const next = tokens[i++];
            if (next !== ",") break;
          }
        return { is: "call", name: token.slice(1).replace(/^_XLFN\.(_XLWS\.)?/, ""), args };
      }
    }
    return { is: "unknown" };
  };
  const expression = (least: number): Tree => {
    let left = operand();
    for (;;) {
      const token = tokens[i];
      if (token === "%" || token === "#") {
        i++;
        left = { is: "postfix", operator: token, of: left };
        continue;
      }
      const strength = STRENGTH[token];
      if (!strength || strength <= least) return left;
      i++;
      left = { is: "binary", operator: token, left, right: expression(strength) };
    }
  };
  const tree = expression(0);
  return i < tokens.length ? { is: "unknown" } : tree;
}
function arrayConstant(text: string): Tree {
  const parsed = lex(text.slice(1, -1)).tokens;
  const rows: Tree[][] = [[]];
  let sign = 1;
  for (const token of parsed) {
    if (token === ",") continue;
    if (token === ";") rows.push([]);
    else if (token === "-") sign = -1;
    else {
      const tree = parseTokens([token]);
      rows.at(-1)!.push(tree.is === "number" ? { is: "number", value: sign * tree.value } : tree);
      sign = 1;
    }
  }
  return { is: "array", rows };
}

const plainName = /^[\p{L}_][\p{L}\p{N}_.]*$/u;
/** Writes a sheet name the way a formula needs it. */
export function quoteSheet(name: string): string {
  const looksLikeCell = /^([A-Z]{1,3}\d+|R\d*C\d*|R\d*|C\d*|TRUE|FALSE)$/i.test(name);
  return plainName.test(name) && !looksLikeCell ? name : `'${name.replaceAll("'", "''")}'`;
}

/** Text of a reference, without its sheet. */
export function writeReference(kind: number, abs: number, r1: number, c1: number, r2: number, c2: number): string {
  const row = (r: number, bit: number) => (abs & bit ? "$" : "") + r;
  const column = (c: number, bit: number) => (abs & bit ? "$" : "") + columnName(c);
  switch (kind) {
    case CELL: return column(c1, ABS_C1) + row(r1, ABS_R1);
    case AREA: return `${column(c1, ABS_C1)}${row(r1, ABS_R1)}:${column(c2, ABS_C2)}${row(r2, ABS_R2)}`;
    case COLUMNS: return `${column(c1, ABS_C1)}:${column(c2, ABS_C2)}`;
    case ROWS: return `${row(r1, ABS_R1)}:${row(r2, ABS_R2)}`;
    default: return "#REF!";
  }
}

/** Every formula seen in the workbooks of one merge, each distinct text once. */
export class Formulas {
  readonly texts: string[] = [];
  readonly #ids = new Map<string, number>();
  readonly #template: number[] = [];
  readonly #start: number[] = [];
  readonly #templates = new Map<string, number>();
  readonly #keys: string[] = [];
  readonly #trees: (Tree | undefined)[] = [];
  #pool = new Int32Array(4096);
  #used = 0;
  /** Names of sheets and tables, column lists of tables: the text behind the numbers in the pool. */
  readonly words: string[] = [""];
  readonly #wordIds = new Map<string, number>([["", 0]]);

  word(text: string | undefined): number {
    if (text === undefined) return 0;
    let id = this.#wordIds.get(text);
    if (id === undefined) {
      this.#wordIds.set(text, (id = this.words.length));
      this.words.push(text);
    }
    return id;
  }

  add(text: string): number {
    const known = this.#ids.get(text);
    if (known !== undefined) return known;
    const { tokens, references } = lex(text);
    const key = tokens.join(SEPARATOR);
    let template = this.#templates.get(key);
    if (template === undefined) {
      this.#templates.set(key, (template = this.#keys.length));
      this.#keys.push(key);
    }
    const id = this.texts.length;
    this.texts.push(text);
    this.#ids.set(text, id);
    this.#template.push(template);
    this.#start.push(this.#used);
    if (this.#used + references.length * STRIDE > this.#pool.length) {
      const pool = new Int32Array(Math.max(this.#pool.length * 2, this.#used + references.length * STRIDE));
      pool.set(this.#pool);
      this.#pool = pool;
    }
    for (const r of references) {
      this.#pool.set([r.kind, r.abs, this.word(r.sheet), this.word(r.extra), r.r1, r.c1, r.r2, r.c2], this.#used);
      this.#used += STRIDE;
    }
    return id;
  }
  template(id: number): number {
    return this.#template[id];
  }
  /** The references of a formula, STRIDE numbers for each. */
  slots(id: number): Int32Array {
    const from = this.#start[id];
    const to = id + 1 < this.#start.length ? this.#start[id + 1] : this.#used;
    return this.#pool.subarray(from, to);
  }
  tree(id: number): Tree {
    const template = this.#template[id];
    return (this.#trees[template] ??= parseTokens(this.#keys[template].split(SEPARATOR)));
  }
  /** Number of distinct shapes, for the curious. */
  get shapes() {
    return this.#keys.length;
  }
}
