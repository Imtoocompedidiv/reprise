/** Shows a value the way its number format asks, in the language of the page. Rare codes fall back on the plain value. */
import { dateOf } from "./functions.ts";

export interface Words {
  /** Language of the dates, as Intl names it. */
  locale: string;
  decimal: string;
  group: string;
  yes: string;
  no: string;
}

interface Section {
  condition: ((n: number) => boolean) | undefined;
  tokens: string[];
}
/** Tokens: a digit place, "," "." "%" "E+", a date letter run, "@", or a literal that starts with a quote. */
function tokenize(code: string): Section {
  const tokens: string[] = [];
  let condition: Section["condition"];
  for (let i = 0; i < code.length; ) {
    const c = code[i], rest = code.slice(i);
    let m: RegExpExecArray | null;
    if (c === '"') {
      const end = code.indexOf('"', i + 1);
      tokens.push(`"${code.slice(i + 1, end < 0 ? undefined : end)}`);
      i = end < 0 ? code.length : end + 1;
    } else if (c === "\\") {
      tokens.push(`"${code[i + 1] ?? ""}`);
      i += 2;
    } else if (c === "_" || c === "*") {
      if (c === "_") tokens.push('" ');
      i += 2;
    } else if (c === "[") {
      const inside = code.slice(i + 1, code.indexOf("]", i));
      if ((m = /^\$([^-]*)/.exec(inside))) tokens.push(`"${m[1]}`);
      else if (/^[hms]+$/i.test(inside)) tokens.push(`[${inside.toLowerCase()}`);
      else if ((m = /^(<=|>=|<>|<|>|=)(-?[\d.]+)$/.exec(inside))) {
        const [, operator, limit] = m, x = Number(limit);
        condition = (n) => ({ "<": n < x, ">": n > x, "<=": n <= x, ">=": n >= x, "=": n === x, "<>": n !== x })[operator]!;
      }
      i += inside.length + 2;
    } else if ((m = /^(AM\/PM|A\/P)/i.exec(rest))) {
      tokens.push("ampm");
      i += m[0].length;
    } else if ((m = /^General/i.exec(rest))) {
      tokens.push("general");
      i += m[0].length;
    } else if ((m = /^E[+-]/.exec(rest))) {
      tokens.push(m[0]);
      i += 2;
    } else if ((m = /^(y+|m+|d+|h+|s+)/i.exec(rest))) {
      tokens.push(m[0].toLowerCase());
      i += m[0].length;
    } else {
      tokens.push("0#?.,%@/".includes(c) ? c : `"${c}`);
      i++;
    }
  }
  return { condition, tokens };
}
const known = new Map<string, Section[]>();
function sectionsOf(code: string): Section[] {
  let list = known.get(code);
  if (!list) {
    // A semicolon separates sections unless it is quoted or escaped.
    const parts = [""];
    for (const [piece] of code.matchAll(/"[^"]*"?|\\.|\[[^\]]*\]|./gs)) {
      if (piece === ";") parts.push("");
      else parts[parts.length - 1] += piece;
    }
    known.set(code, (list = parts.map(tokenize)));
  }
  return list;
}
const isDate = (s: Section) => s.tokens.some((t) => /^\[?[ymdhs]+$/.test(t));

/** Text of a number in the General format, with as many digits as a cell of ordinary width shows. */
export function plainNumber(n: number, { decimal }: Words): string {
  const size = Math.abs(n);
  const text = size !== 0 && (size >= 1e11 || size < 1e-9) ? n.toExponential(5).replace(/\.?0+e/, "e").replace("e", "E") : String(Number(n.toPrecision(11)));
  return text.replace(".", decimal);
}
const grouped = (digits: string, separator: string) => digits.replace(/\B(?=(\d{3})+$)/g, separator);

function writeNumber(value: number, tokens: string[], words: Words): string {
  const percents = tokens.filter((t) => t === "%").length, exponent = tokens.findIndex((t) => /^E[+-]$/.test(t));
  const places = (list: string[]) => list.filter((t) => t === "0" || t === "#" || t === "?");
  const point = tokens.indexOf(".");
  const end = exponent < 0 ? tokens.length : exponent;
  const whole = tokens.slice(0, point < 0 ? end : point), fraction = point < 0 ? [] : places(tokens.slice(point, end));
  // Commas after the last digit divide by a thousand, those between digits group.
  const digitsEnd = whole.findLastIndex((t) => /^[0#?]$/.test(t)), lastDigit = tokens.slice(0, end).findLastIndex((t) => /^[0#?]$/.test(t));
  const scale = tokens.slice(lastDigit + 1, end).filter((t) => t === ",").length, grouping = whole.slice(0, digitsEnd).includes(",");
  // Excel counts with fifteen digits: 1.005 as a percentage is 100.5, not 100.49999999999999.
  let n = Number((Math.abs(value) * 100 ** percents / 1000 ** scale).toPrecision(15)), power = 0;
  if (exponent >= 0 && n) {
    const size = Math.max(1, places(whole).length), shift = (by: number) => Number((n / 10 ** by).toPrecision(15));
    power = Math.floor(Math.log10(n) / size) * size;
    // Rounding may reach the next power: 9.996 with two decimals is 1.00E+1.
    if (Number(shift(power).toFixed(fraction.length)) >= 10 ** size) power += size;
    n = shift(power);
  }
  let [integer, decimals = ""] = (n < 1e21 ? n : 0).toFixed(Math.min(fraction.length, 20)).split(".");
  // toFixed works on the binary value: 1.005 must show 1.01, as the sheet does.
  const rounded = Number(`${Math.round(Number(`${n}e${fraction.length}`))}e-${fraction.length}`);
  if (Number.isFinite(rounded) && n < 1e15) [integer, decimals = ""] = rounded.toFixed(fraction.length).split(".");
  for (let k = fraction.length - 1; k >= 0 && fraction[k] === "#" && decimals[k] === "0"; k--) decimals = decimals.slice(0, k);
  const least = places(whole).filter((t) => t === "0").length;
  integer = integer === "0" && !least ? "" : integer.padStart(least, "0");
  if (grouping) integer = grouped(integer, words.group);
  // "# ##0" puts a space of its own between the digits.
  const start = whole.findIndex((t) => /^[0#?]$/.test(t)), between = (i: number) => i > start && i < digitsEnd && whole[i][0] === '"';
  if (whole.some((_, i) => between(i))) {
    let left = integer;
    integer = "";
    for (let i = digitsEnd; i >= start; i--) {
      if (between(i)) integer = whole[i].slice(1) + integer;
      else if (i === start) integer = left + integer;
      else if (whole[i] !== ",") [left, integer] = [left.slice(0, -1), left.slice(-1) + integer];
    }
  }

  let out = "", written = false;
  tokens.forEach((t, i) => {
    if (between(i)) return;
    if (t[0] === '"') out += t.slice(1);
    else if (t === "%") out += "%";
    else if (/^[0#?]$/.test(t) && !written && (exponent < 0 || i < exponent)) {
      out += integer + (point < 0 ? "" : words.decimal + decimals);
      written = true;
    } else if (i === exponent) out += `E${power < 0 ? "-" : t === "E+" ? "+" : ""}${String(Math.abs(power)).padStart(places(tokens.slice(exponent)).length, "0")}`;
  });
  return out;
}

function writeDate(value: number, tokens: string[], words: Words, from1904: boolean): string | undefined {
  if (value < 0 || value >= 2958466) return undefined;
  const serial = value + (from1904 ? 1462 : 0), point = tokens.indexOf("."), split = point < 0 ? 0 : tokens.slice(point).filter((t) => t === "0").length;
  // Time is counted in the smallest unit shown: seconds, or tenths of them...
  const unit = 10 ** split, ticks = Math.round((serial - Math.floor(serial)) * 86400 * unit), day = Math.floor(serial) + (ticks === 86400 * unit ? 1 : 0);
  const time = Math.floor(ticks / unit) % 86400, [h, m, s] = [Math.floor(time / 3600), Math.floor(time / 60) % 60, time % 60], half = tokens.includes("ampm");
  const date = dateOf(day);
  let [y, month, d] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
  // Two days that never were: Excel counts from 0 January 1900, and believes in 29 February 1900.
  if (day === 0) [y, month, d] = [1900, 1, 0];
  if (day === 60) d = 29;
  const name = (options: Intl.DateTimeFormatOptions, at: number) => new Intl.DateTimeFormat(words.locale, { ...options, timeZone: "UTC" }).format(at).replace(/\.$/, "");
  // 1 January 2023 was a Sunday, as day 1 is for Excel.
  const weekday = (style: "long" | "short") => name({ weekday: style }, Date.UTC(2023, 0, 1 + ((day + 6) % 7))), monthName = (style: "long" | "short") => name({ month: style }, Date.UTC(2023, month - 1, 15));
  const pad = (n: number, t: string) => (t.length > 1 ? String(n).padStart(2, "0") : String(n));
  let out = "";
  tokens.forEach((t, i) => {
    if (t[0] === '"') out += t.slice(1);
    else if (t[0] === "[") out += pad(t[1] === "h" ? Math.floor(value * 24 + 1e-9) : t[1] === "m" ? Math.floor(value * 1440 + 1e-9) : Math.round(value * 86400), t.slice(1));
    else if (t[0] === "y") out += t.length > 2 ? y : pad(y % 100, "yy");
    else if (t[0] === "d") out += t.length > 3 ? weekday("long") : t.length > 2 ? weekday("short") : pad(d, t);
    else if (t[0] === "h") out += pad(half ? h % 12 || 12 : h, t);
    else if (t[0] === "s") out += pad(s, t);
    else if (t === "ampm") out += h < 12 ? "AM" : "PM";
    else if (t[0] === "m") {
      // An "m" next to hours or seconds is a minute.
      const near = (step: number) => {
        for (let k = i + step; k >= 0 && k < tokens.length; k += step) if (/^\[?[ymdhs]/.test(tokens[k])) return tokens[k].replace("[", "")[0];
        return "";
      };
      if (t.length < 3 && (near(-1) === "h" || near(1) === "s")) out += pad(m, t);
      else out += t.length > 3 ? monthName("long") : t.length > 2 ? monthName("short") : pad(month, t);
    } else if (i === point && split) out += words.decimal + String(ticks % unit).padStart(split, "0");
    else if (t === "." || t === "," || t === "/") out += t;
  });
  return out;
}

export function formatValue(value: number | string | boolean | undefined, code: string, words: Words, from1904 = false): string {
  if (value === undefined) return "";
  if (typeof value === "boolean") return value ? words.yes : words.no;
  const sections = sectionsOf(code);
  if (typeof value === "string") {
    const text = sections.length === 4 ? sections[3] : sections[0].tokens.includes("@") ? sections[0] : undefined;
    return text ? text.tokens.map((t) => (t === "@" ? value : t[0] === '"' ? t.slice(1) : "")).join("") : value;
  }
  let section = sections[0], sign = value < 0 ? "-" : "";
  if (sections.some((s) => s.condition)) section = sections.find((s) => s.condition?.(value)) ?? sections.find((s) => !s.condition) ?? sections[0];
  else if (value < 0 && sections.length > 1) [section, sign] = [sections[1], ""];
  else if (value === 0 && sections.length > 2) section = sections[2];
  const { tokens } = section;
  if (isDate(section)) return writeDate(value, tokens, words, from1904) ?? plainNumber(value, words);
  if (tokens.includes("general") || tokens.includes("@")) return sign + tokens.map((t) => (t === "general" || t === "@" ? plainNumber(Math.abs(value), words) : t[0] === '"' ? t.slice(1) : t === "%" ? "%" : "")).join("");
  // Fractions such as "# ?/?".
  if (tokens.includes("/")) return plainNumber(value, words);
  if (!tokens.some((t) => /^[0#?]$/.test(t))) return tokens.map((t) => (t[0] === '"' ? t.slice(1) : "")).join("");
  const text = writeNumber(value, tokens, words);
  return /[1-9]/.test(text) || !sign ? sign + text : text;
}
