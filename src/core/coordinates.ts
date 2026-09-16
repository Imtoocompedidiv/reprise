export function columnNumber(column: string): number {
  if (!/^[A-Z]{1,3}$/.test(column)) throw new Error(`Colonne invalide : ${column}.`);
  let n = 0;
  for (const letter of column) n = n * 26 + letter.charCodeAt(0) - 64;
  if (n > 16384) throw new Error("Colonne hors limites Excel.");
  return n;
}
export function columnName(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 16384) throw new Error("Colonne hors limites Excel.");
  let value = "";
  while (n) {
    n--;
    value = String.fromCharCode(65 + (n % 26)) + value;
    n = Math.floor(n / 26);
  }
  return value;
}
export function address(ref: string): { col: string; row: number } {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  if (!match || Number(match[2]) > 1048576) throw new Error(`Adresse Excel invalide : ${ref}.`);
  columnNumber(match[1]);
  return { col: match[1], row: Number(match[2]) };
}
export function inRange(ref: string, range: string): boolean {
  const [a, b = a] = range.split(":");
  const start = address(a),
    end = address(b),
    point = address(ref);
  return (
    point.row >= start.row &&
    point.row <= end.row &&
    columnNumber(point.col) >= columnNumber(start.col) &&
    columnNumber(point.col) <= columnNumber(end.col)
  );
}
