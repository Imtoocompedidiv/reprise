/**
 * The spreadsheet functions that the calculation knows. A function that is missing here, or a use of it
 * whose result depends on the program or on its language, throws Unsupported: the cell is then left for
 * the spreadsheet to compute, and nothing is invented.
 */
export class Unsupported extends Error {}
export class CellError {
  readonly code: string;
  constructor(code: string) {
    this.code = code;
  }
}
export type Scalar = number | string | boolean | undefined | CellError;
/** A block of cells or of values, read row by row. */
export interface Block {
  rows: number;
  columns: number;
  at(row: number, column: number): Scalar;
  /** Place of the first cell, for ROW and COLUMN. */
  row?: number;
  column?: number;
}
export type Value = Scalar | Block;

const DIV0 = new CellError("#DIV/0!"), VALUE = new CellError("#VALUE!"), NA = new CellError("#N/A"), NUM = new CellError("#NUM!"), REF = new CellError("#REF!");
export const errors = { DIV0, VALUE, NA, NUM, REF };

export const isBlock = (v: Value): v is Block => typeof v === "object" && !(v instanceof CellError);
const unsupported = (): never => {
  throw new Unsupported();
};
/** Errors travel as exceptions inside a formula. */
export class Raised extends Error {
  readonly error: CellError;
  constructor(error: CellError) {
    super();
    this.error = error;
  }
}
const raise = (error: CellError): never => {
  throw new Raised(error);
};

export function scalar(v: Value): Scalar {
  if (!isBlock(v)) return v;
  return v.rows === 1 && v.columns === 1 ? v.at(0, 0) : unsupported();
}
export function toNumber(v: Value): number {
  const x = scalar(v);
  if (typeof x === "number") return x;
  if (x === undefined) return 0;
  if (typeof x === "boolean") return x ? 1 : 0;
  if (x instanceof CellError) return raise(x);
  if (/^\s*[+-]?\d+\s*$/.test(x)) return Number(x);
  // "1,5", "1/2" or "12 %" are numbers or not depending on the language of the program.
  return /\d/.test(x) ? unsupported() : raise(VALUE);
}
/** Writes a number the way the General format does. */
export function general(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  if (Math.abs(n) >= 1e15 || Math.abs(n) < 1e-4) return unsupported();
  return String(Number(n.toPrecision(15)));
}
export function toText(v: Value): string {
  const x = scalar(v);
  if (typeof x === "string") return x;
  if (x === undefined) return "";
  if (typeof x === "boolean") return x ? "TRUE" : "FALSE";
  if (x instanceof CellError) return raise(x);
  // The decimal separator belongs to the program that displays it.
  return Number.isInteger(x) ? general(x) : unsupported();
}
export function toBoolean(v: Value): boolean {
  const x = scalar(v);
  if (typeof x === "boolean") return x;
  if (typeof x === "number") return x !== 0;
  if (x === undefined) return false;
  if (x instanceof CellError) return raise(x);
  return /^true$/i.test(x) ? true : /^false$/i.test(x) ? false : raise(VALUE);
}

const rank = (x: Scalar) => (typeof x === "number" ? 0 : typeof x === "string" ? 1 : 2);
/** Order of two values: numbers, then texts whatever their case, then booleans. */
export function compare(x: Scalar, y: Scalar): number {
  if (x instanceof CellError) return raise(x);
  if (y instanceof CellError) return raise(y);
  x ??= typeof y === "string" ? "" : typeof y === "boolean" ? false : 0;
  y ??= typeof x === "string" ? "" : typeof x === "boolean" ? false : 0;
  if (rank(x) !== rank(y)) return rank(x) - rank(y);
  if (typeof x === "string") {
    const a = x.toLowerCase(), b = (y as string).toLowerCase();
    if (a === b) return 0;
    // The order of accents and signs is that of a language, unless both texts are plain.
    if (/[^a-z0-9 ]/.test(a + b)) return unsupported();
    return a < b ? -1 : 1;
  }
  return Number(x) - Number(y);
}

export function* cells(v: Value): Generator<Scalar> {
  if (!isBlock(v)) yield v;
  else for (let r = 0; r < v.rows; r++) for (let c = 0; c < v.columns; c++) yield v.at(r, c);
}
/** Numbers of a list of arguments: in a block, texts and booleans are skipped; given directly, they count. */
function numbers(args: Value[]): number[] {
  const out: number[] = [];
  for (const arg of args) {
    if (!isBlock(arg)) out.push(toNumber(arg));
    else
      for (const x of cells(arg)) {
        if (typeof x === "number") out.push(x);
        else if (x instanceof CellError) raise(x);
      }
  }
  return out;
}
const sum = (list: number[]) => list.reduce((n, x) => n + x, 0);

/** Reads a criterion of SUMIF or COUNTIF: a value, or a text such as ">=10" or "wall*". */
function criterion(v: Value): (x: Scalar) => boolean {
  const c = scalar(v);
  if (c instanceof CellError) return unsupported();
  if (typeof c !== "string") return (x) => (c === undefined ? x === 0 : x === c);
  const [, operator, rest] = /^(<>|<=|>=|=|<|>)?([^]*)$/.exec(c)!;
  const isNumber = /^[+-]?\d+(\.\d+)?$/.test(rest);
  if (!isNumber && /\d/.test(rest) && /^[\d\s.,/:%+-]+$/.test(rest)) return unsupported();
  if (rest === "") return operator === "<>" ? (x) => x !== undefined : operator === "=" ? (x) => x === undefined : unsupported();
  const wanted: Scalar = isNumber ? Number(rest) : rest;
  if (operator && operator !== "=" && operator !== "<>") {
    return (x) => {
      if (typeof x !== typeof wanted) return false;
      const d = compare(x, wanted);
      return operator === "<" ? d < 0 : operator === ">" ? d > 0 : operator === "<=" ? d <= 0 : d >= 0;
    };
  }
  let test: (x: Scalar) => boolean;
  if (typeof wanted === "number") test = (x) => x === wanted || (typeof x === "string" && x.trim() !== "" && Number(x) === wanted);
  else {
    const pattern = new RegExp(`^${wanted.replace(/~([*?~])|([*?])|[.+^${}()|[\]\\]/g, (whole, escaped, wild) => (escaped ? `\\${escaped}` : wild === "*" ? "[^]*" : wild === "?" ? "[^]" : `\\${whole}`))}$`, "i");
    test = (x) => typeof x === "string" && pattern.test(x);
  }
  return operator === "<>" ? (x) => !test(x) : test;
}
/** Cells of `target` whose neighbours satisfy every pair of range and criterion. */
function selected(target: Block, pairs: Value[]): Scalar[] {
  const tests = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const range = pairs[i];
    if (!isBlock(range) || range.rows !== target.rows || range.columns !== target.columns) return raise(VALUE);
    tests.push({ range, test: criterion(pairs[i + 1]) });
  }
  const out: Scalar[] = [];
  for (let r = 0; r < target.rows; r++)
    for (let c = 0; c < target.columns; c++) if (tests.every(({ range, test }) => test(range.at(r, c)))) out.push(target.at(r, c));
  return out;
}
const block = (v: Value): Block => (isBlock(v) ? v : { rows: 1, columns: 1, at: () => v });
const onlyNumbers = (list: Scalar[]) => list.filter((x) => (x instanceof CellError ? raise(x) : typeof x === "number")) as number[];

/** Rounds half away from zero on the decimal reading of the number, as a person would. */
function round(x: number, digits: number, how: "half" | "up" | "down"): number {
  if (!x || !Number.isFinite(x)) return x;
  const power = 10 ** Math.abs(digits), scaled = digits >= 0 ? Math.abs(x) * power : Math.abs(x) / power;
  if (scaled >= 1e15) return x;
  const read = Number(scaled.toPrecision(15));
  const whole = how === "half" ? Math.floor(read + 0.5) : how === "up" ? Math.ceil(read) : Math.floor(read);
  return Math.sign(x) * (digits >= 0 ? whole / power : whole * power);
}

const DAY = 86400000;
/** Serial number of a date, with the 29 February 1900 that never existed. */
export function serial(year: number, month: number, day: number): number {
  const n = Date.UTC(year, month - 1, day) / DAY + 25569;
  return n < 61 ? n - 1 : n;
}
export function dateOf(n: number): Date {
  return new Date((Math.floor(n) - 25569 + (n < 60 ? 1 : 0)) * DAY);
}

function find(value: Scalar, list: Scalar[], mode: number): number {
  if (value instanceof CellError) return raise(value);
  if (mode === 0) {
    if (typeof value === "string" && /[*?~]/.test(value)) {
      const test = criterion(value);
      return list.findIndex(test);
    }
    return list.findIndex((x) => !(x instanceof CellError) && x !== undefined && rank(x) === rank(value) && compare(x, value) === 0);
  }
  let best = -1;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x === undefined || x instanceof CellError || rank(x) !== rank(value)) continue;
    const d = compare(x, value);
    if (mode > 0 ? d <= 0 : d >= 0) best = i;
    else return best;
  }
  return best;
}
const line = (b: Block, i: number, vertical: boolean) => Array.from({ length: vertical ? b.rows : b.columns }, (_, k) => (vertical ? b.at(k, i) : b.at(i, k)));
function lookup(args: Value[], vertical: boolean): Scalar {
  const table = block(args[1]), index = Math.trunc(toNumber(args[2]));
  if (index < 1) return raise(VALUE);
  if (index > (vertical ? table.columns : table.rows)) return raise(REF);
  const at = find(scalar(args[0]), line(table, 0, vertical), args[3] === undefined || toBoolean(args[3]) ? 1 : 0);
  if (at < 0) return raise(NA);
  return vertical ? table.at(at, index - 1) : table.at(index - 1, at);
}

function aggregate(code: number, args: Value[]): Scalar {
  const names = [, "AVERAGE", "COUNT", "COUNTA", "MAX", "MIN", "PRODUCT", , , "SUM"] as const;
  const name = names[code];
  return name ? (FUNCTIONS[name](args) as Scalar) : unsupported();
}

const divide = (x: number, y: number) => (y === 0 ? raise(DIV0) : x / y);
export const FUNCTIONS: Record<string, (args: Value[]) => Value> = {
  SUM: (a) => sum(numbers(a)),
  PRODUCT: (a) => numbers(a).reduce((n, x) => n * x, 1),
  AVERAGE: (a) => {
    const list = numbers(a);
    return divide(sum(list), list.length);
  },
  MIN: (a) => {
    const list = numbers(a);
    return list.length ? list.reduce((n, x) => Math.min(n, x)) : 0;
  },
  MAX: (a) => {
    const list = numbers(a);
    return list.length ? list.reduce((n, x) => Math.max(n, x)) : 0;
  },
  MEDIAN: (a) => {
    const list = numbers(a).sort((x, y) => x - y), half = list.length >> 1;
    return !list.length ? raise(NUM) : list.length % 2 ? list[half] : (list[half - 1] + list[half]) / 2;
  },
  LARGE: ([list, k]) => numbers([list]).sort((x, y) => y - x)[Math.ceil(toNumber(k)) - 1] ?? raise(NUM),
  SMALL: ([list, k]) => numbers([list]).sort((x, y) => x - y)[Math.ceil(toNumber(k)) - 1] ?? raise(NUM),
  COUNT: (a) => a.reduce((n: number, v) => n + (isBlock(v) ? [...cells(v)].filter((x) => typeof x === "number").length : typeof v === "string" ? unsupported() : v instanceof CellError ? 0 : 1), 0),
  COUNTA: (a) => a.reduce((n: number, v) => n + (isBlock(v) ? [...cells(v)].filter((x) => x !== undefined).length : 1), 0),
  COUNTBLANK: ([v]) => [...cells(v)].filter((x) => x === undefined || x === "").length,
  SUBTOTAL: ([code, ...rest]) => aggregate(toNumber(code), rest),
  SUMPRODUCT: (a) => {
    const blocks = a.map(block), [first] = blocks;
    if (blocks.some((b) => b.rows !== first.rows || b.columns !== first.columns)) return raise(VALUE);
    let total = 0;
    for (let r = 0; r < first.rows; r++)
      for (let c = 0; c < first.columns; c++) {
        let product = 1;
        for (const b of blocks) {
          const x = b.at(r, c);
          if (x instanceof CellError) raise(x);
          product *= typeof x === "number" ? x : 0;
        }
        total += product;
      }
    return total;
  },
  SUMIF: ([range, test, target]) => {
    const where = block(range), what = target === undefined ? where : block(target);
    // The block to add starts where it is told to and takes the shape of the block tested.
    if (what.rows !== where.rows || what.columns !== where.columns) return unsupported();
    return sum(onlyNumbers(selected(what, [where, test])));
  },
  SUMIFS: ([target, ...pairs]) => sum(onlyNumbers(selected(block(target), pairs))),
  COUNTIF: ([range, test]) => selected(block(range), [block(range), test]).length,
  COUNTIFS: (pairs) => selected(block(pairs[0]), pairs).length,
  AVERAGEIF: ([range, test, target]) => {
    const list = onlyNumbers(selected(target === undefined ? block(range) : block(target), [block(range), test]));
    return divide(sum(list), list.length);
  },
  AVERAGEIFS: ([target, ...pairs]) => {
    const list = onlyNumbers(selected(block(target), pairs));
    return divide(sum(list), list.length);
  },

  ROUND: ([x, n]) => round(toNumber(x), Math.trunc(toNumber(n)), "half"),
  ROUNDUP: ([x, n]) => round(toNumber(x), Math.trunc(toNumber(n)), "up"),
  ROUNDDOWN: ([x, n]) => round(toNumber(x), Math.trunc(toNumber(n)), "down"),
  TRUNC: ([x, n]) => round(toNumber(x), n === undefined ? 0 : Math.trunc(toNumber(n)), "down"),
  INT: ([x]) => Math.floor(toNumber(x)),
  ABS: ([x]) => Math.abs(toNumber(x)),
  SIGN: ([x]) => Math.sign(toNumber(x)),
  SQRT: ([x]) => (toNumber(x) < 0 ? raise(NUM) : Math.sqrt(toNumber(x))),
  POWER: ([x, y]) => power(toNumber(x), toNumber(y)),
  MOD: ([x, y]) => {
    const n = toNumber(x), d = toNumber(y);
    return d === 0 ? raise(DIV0) : n - d * Math.floor(n / d);
  },

  AND: (a) => logical(a).every(Boolean),
  OR: (a) => logical(a).some(Boolean),
  XOR: (a) => logical(a).filter(Boolean).length % 2 === 1,
  NOT: ([x]) => !toBoolean(x),
  ISBLANK: ([x]) => scalar(x) === undefined,
  ISNUMBER: ([x]) => typeof scalar(x) === "number",
  ISTEXT: ([x]) => typeof scalar(x) === "string",
  ISLOGICAL: ([x]) => typeof scalar(x) === "boolean",
  NA: () => raise(NA),

  LEFT: ([x, n]) => toText(x).slice(0, n === undefined ? 1 : count(n)),
  RIGHT: ([x, n]) => {
    const text = toText(x), size = n === undefined ? 1 : count(n);
    return size ? text.slice(-size) : "";
  },
  MID: ([x, from, n]) => (toNumber(from) < 1 ? raise(VALUE) : toText(x).slice(Math.trunc(toNumber(from)) - 1, Math.trunc(toNumber(from)) - 1 + count(n))),
  LEN: ([x]) => toText(x).length,
  UPPER: ([x]) => toText(x).toUpperCase(),
  LOWER: ([x]) => toText(x).toLowerCase(),
  TRIM: ([x]) => toText(x).replace(/ +/g, " ").replace(/^ | $/g, ""),
  REPT: ([x, n]) => toText(x).repeat(count(n)),
  EXACT: ([x, y]) => toText(x) === toText(y),
  CONCATENATE: (a) => a.map(toText).join(""),
  CONCAT: (a) => a.flatMap((v) => [...cells(v)]).map(toText).join(""),
  TEXTJOIN: ([by, skip, ...a]) => {
    const list = a.flatMap((v) => [...cells(v)]).map(toText);
    return (toBoolean(skip) ? list.filter(Boolean) : list).join(toText(by));
  },

  ROW: ([v]) => (v !== undefined && isBlock(v) && v.row ? v.row : unsupported()),
  COLUMN: ([v]) => (v !== undefined && isBlock(v) && v.column ? v.column : unsupported()),
  ROWS: ([v]) => block(v).rows,
  COLUMNS: ([v]) => block(v).columns,
  INDEX: ([v, r, c]) => {
    const b = block(v);
    let row = r === undefined ? 0 : Math.trunc(toNumber(r)), column = c === undefined ? 0 : Math.trunc(toNumber(c));
    if (c === undefined && b.rows === 1) [row, column] = [1, row];
    if (b.rows === 1 && !row) row = 1;
    if (b.columns === 1 && !column) column = 1;
    if (row < 0 || column < 0) return raise(VALUE);
    if (row > b.rows || column > b.columns) return raise(REF);
    if (!row || !column) return unsupported();
    return b.at(row - 1, column - 1);
  },
  MATCH: ([x, v, mode]) => {
    const b = block(v);
    if (b.rows > 1 && b.columns > 1) return raise(NA);
    const at = find(scalar(x), line(b, 0, b.columns === 1), mode === undefined ? 1 : Math.sign(toNumber(mode)));
    return at < 0 ? raise(NA) : at + 1;
  },
  VLOOKUP: (a) => lookup(a, true),
  HLOOKUP: (a) => lookup(a, false),

  DATE: ([y, m, d]) => {
    const year = Math.trunc(toNumber(y));
    if (year < 1904 || year > 9999) return unsupported();
    return serial(year, Math.trunc(toNumber(m)), Math.trunc(toNumber(d)));
  },
  YEAR: ([x]) => dateOf(positive(x)).getUTCFullYear(),
  MONTH: ([x]) => dateOf(positive(x)).getUTCMonth() + 1,
  DAY: ([x]) => dateOf(positive(x)).getUTCDate(),
};
const count = (v: Value) => {
  const n = Math.trunc(toNumber(v));
  return n < 0 ? raise(VALUE) : n;
};
const positive = (v: Value) => {
  const n = toNumber(v);
  // Before March 1900 programs do not agree on dates.
  return n < 61 ? unsupported() : n;
};
function logical(args: Value[]): boolean[] {
  const out: boolean[] = [];
  for (const arg of args) {
    if (!isBlock(arg)) out.push(toBoolean(arg));
    else
      for (const x of cells(arg)) {
        if (x instanceof CellError) raise(x);
        else if (typeof x === "number" || typeof x === "boolean") out.push(Boolean(x));
      }
  }
  return out.length ? out : raise(VALUE);
}
export function power(x: number, y: number): number {
  if (x === 0 && y === 0) return raise(NUM);
  if (x === 0 && y < 0) return raise(DIV0);
  const z = x ** y;
  return Number.isFinite(z) ? z : raise(NUM);
}
