/** Answers the questions of a person about a merge: where is this, and what did each version say? */
import { A, B, type Conflict, type Merge, O, type SheetMerge } from "./merge.ts";
import { address, columnName } from "./refs.ts";

export interface Said {
  /** Address in that version, undefined when it has neither the row nor the column. */
  at: string | undefined;
  /** What the cell holds there: a formula with its "=", or a value. */
  text: string;
  /** Last value of the formula, as that version kept it. */
  value?: number;
}

/** What each version says of a cell of the result, given by its row and column items. */
export function saidBy(merge: Merge, s: SheetMerge, row: number, column: number): [Said, Said, Said] {
  const { values, formulas } = merge.context, { items: rows } = s.rows, { items: columns } = s.columns;
  const cell = merge.cell(s, row, column);
  return [O, A, B].map((v): Said => {
    const sheet = s.sheets[v], r = [rows.o, rows.a, rows.b][v][row], c = [columns.o, columns.a, columns.b][v][column];
    if (!sheet || !r || !c || (v !== O && merge.homeOf(s, v) === O)) return { at: undefined, text: "" };
    const k = cell.at[v], content = k < 0 ? 0 : sheet.grid.content[k], at = address(r, c);
    if (content >= 0) return { at, text: String(values.data[content] ?? ""), value: content };
    const formula = sheet.grid.formulas[-content - 1];
    return { at, text: `=${formulas.texts[formula.id]}`, value: formula.cached };
  }) as [Said, Said, Said];
}

/** Address of an item of a sheet in the result, or in the version that still has it. */
export function rowName(s: SheetMerge, item: number): string {
  return String(s.rows.place[item] || s.rows.items.o[item]);
}
export function columnLabel(s: SheetMerge, item: number): string {
  return columnName(s.columns.place[item] || s.columns.items.o[item]);
}

/** One line per conflict, for the command line. */
export function describeConflict(merge: Merge, c: Conflict): string {
  const s = merge.sheets[c.sheet], sheet = s ? `${s.name}!` : "";
  const by = c.removedBy?.toUpperCase(), other = c.removedBy === "a" ? "B" : "A";
  const span = (names: string[]) => (names.length > 1 ? `${names[0]}:${names[names.length - 1]}` : names[0]);
  const versions = (texts: string[]) => `base ${JSON.stringify(texts[0])}, A ${JSON.stringify(texts[1])}, B ${JSON.stringify(texts[2])}`;
  switch (c.kind) {
    case "cell": return `${sheet}${columnLabel(s, c.columns[0])}${rowName(s, c.rows[0])}: ${versions(saidBy(merge, s, c.rows[0], c.columns[0]).map((x) => x.text))}`;
    case "format": return `${sheet}${columnLabel(s, c.columns[0])}${rowName(s, c.rows[0])}${c.rows.length > 1 ? ` and ${c.rows.length - 1} more` : ""}: formatted differently by A and B`;
    case "rows": return `${sheet}row ${span(c.rows.map((i) => rowName(s, i)))}: removed by ${by}, used by ${other}`;
    case "columns": return `${sheet}column ${span(c.columns.map((i) => columnLabel(s, i)))}: removed by ${by}, used by ${other}`;
    case "order-rows": return `${sheet}${c.rows.length} rows: moved to different places by A and B`;
    case "order-columns": return `${sheet}${c.columns.length} columns: moved to different places by A and B`;
    case "sheet": return `sheet ${s.name}: removed by ${by}, changed by ${other}`;
    case "name": return `sheet name: ${versions(c.texts!)}`;
    case "feature": return `${sheet}${c.rows.length ? `${columnLabel(s, c.columns[0])}${rowName(s, c.rows[0])} ` : ""}${c.label}: ${versions(c.texts!)}`;
  }
}
