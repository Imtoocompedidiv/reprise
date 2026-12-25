/** Cell addresses. Rows and columns are numbered from 1; 0 means "nowhere". */
export const MAX_ROW = 1048576;
export const MAX_COLUMN = 16384;

const NAMES: string[] = [""];
export function columnName(column: number): string {
  while (NAMES.length <= column) {
    let n = NAMES.length, name = "";
    while (n) {
      name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
      n = Math.floor((n - 1) / 26);
    }
    NAMES.push(name);
  }
  return NAMES[column];
}
export function columnNumber(name: string): number {
  let n = 0;
  for (let i = 0; i < name.length; i++) n = n * 26 + (name.charCodeAt(i) & 31);
  return n;
}
export const address = (row: number, column: number) => columnName(column) + row;

export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}
/** Reads "B2", "B2:D9", "B:D" or "2:9", with or without "$". */
export function readRange(text: string): Range | undefined {
  const m = /^\$?([A-Za-z]{1,3})?\$?(\d{1,7})?(?::\$?([A-Za-z]{1,3})?\$?(\d{1,7})?)?$/.exec(text);
  if (!m || (!m[1] && !m[2])) return undefined;
  const single = !text.includes(":");
  if (single && !(m[1] && m[2])) return undefined;
  const c1 = m[1] ? columnNumber(m[1]) : 1, r1 = m[2] ? Number(m[2]) : 1;
  const c2 = single ? c1 : m[3] ? columnNumber(m[3]) : MAX_COLUMN, r2 = single ? r1 : m[4] ? Number(m[4]) : MAX_ROW;
  if (r1 < 1 || r2 > MAX_ROW || c2 > MAX_COLUMN) return undefined;
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}
export function writeRange({ r1, c1, r2, c2 }: Range): string {
  if (r1 === 1 && r2 === MAX_ROW) return `${columnName(c1)}:${columnName(c2)}`;
  if (c1 === 1 && c2 === MAX_COLUMN) return `${r1}:${r2}`;
  return r1 === r2 && c1 === c2 ? address(r1, c1) : `${address(r1, c1)}:${address(r2, c2)}`;
}
/** The same for the parts of a file, where a whole row is written from its first cell to its last. */
export const writeArea = ({ r1, c1, r2, c2 }: Range) => (r1 === r2 && c1 === c2 ? address(r1, c1) : `${address(r1, c1)}:${address(r2, c2)}`);
export const overlap = (a: Range, b: Range) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
export const inside = (row: number, column: number, a: Range) => row >= a.r1 && row <= a.r2 && column >= a.c1 && column <= a.c2;
