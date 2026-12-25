/** What the page and the engine, which works in its own thread, say to each other. */
import type { Choice, ConflictKind, Counts } from "../engine/merge.ts";
import type { Notice } from "../engine/plan.ts";
import type { Side } from "../engine/order.ts";

export interface FileGiven {
  name: string;
  bytes: Uint8Array;
}

/** What happened to a line of the grid, a row or a column. */
export const ADDED_A = 1, ADDED_B = 2, REMOVED_A = 4, REMOVED_B = 8, MOVED_A = 16, MOVED_B = 32, HIDDEN = 64, CONTESTED = 128;
/** What the strip beside the grid shows of a line. */
export const QUIET = 0, FROM_A = 1, FROM_B = 2, FROM_BOTH = 3, OPEN = 4;

export interface Lines {
  /** Row or column of the merge at each line, 0 for one that no version mentions. */
  item: Int32Array;
  /** Number in the result, 0 when the line shows what a side removed. */
  place: Int32Array;
  /** Rows that a line stands for: more than one when a long removal is folded. */
  count: Int32Array;
  state: Uint8Array;
  /** Height or width in pixels. */
  size: Float32Array;
  moves: Move[];
  /** Lines that stay in view. */
  frozen: number;
}
/** A block of lines that a side took elsewhere. */
export interface Move {
  line: number;
  count: number;
  /** The block was before this line. */
  from: number;
  side: number;
}
export interface SheetView {
  number: number;
  rows: Lines;
  columns: Lines;
  tones: Uint8Array;
  /** Merged cells, in lines: first and last row, first and last column. */
  merges: [number, number, number, number][];
}

export interface CellView {
  line: number;
  column: number;
  text: string;
  /** What each side wants, while nobody has chosen. */
  rivals?: [string, string];
  /** Side of the cell that the text leans on. */
  align: "left" | "right" | "center";
  /** Classes for the bold, italic and others that the workbook gives. */
  look: string;
  who: number;
  whoFormat: number;
  choice?: "a" | "b" | "o" | "typed";
  removed?: boolean;
  /** Formula whose value is left to the spreadsheet. */
  unknown?: boolean;
  gap?: boolean;
  note?: boolean;
}

export interface ConflictView {
  id: string;
  kind: ConflictKind;
  /** Number of the sheet, -1 for the workbook. */
  sheet: number;
  at: [line: number, column: number] | undefined;
  removedBy?: Side;
  /** Whether the other side changed cells of the removed lines, rather than used them in a formula. */
  edited: boolean;
  label?: string;
  texts?: [string, string, string];
  /** Rows, columns or cells concerned. */
  count: number;
  choice?: Choice;
}
export interface SheetTab {
  number: number;
  name: string;
  hasCells: boolean;
  /** Whether A, B or both changed something in it. */
  tone: number;
}
export interface Overview {
  names: [string, string, string];
  counts: [Counts, Counts];
  sheets: SheetTab[];
  conflicts: ConflictView[];
  /** Cells that one side filled everywhere except in the rows that the other side added. */
  gaps: { sheet: number; at: [number, number] }[];
  /** Whether a side is identical to the base. */
  same: [boolean, boolean];
}

export interface Told {
  address: string | undefined;
  text: string;
  /** Value of a formula, as it is displayed. */
  value: string | undefined;
}
/** A format as it is in the workbook. */
export interface Dress {
  classes: string;
  /** In pixels. */
  size: number;
  ink: string | undefined;
  fill: string | undefined;
}
export interface Inspection {
  address: string;
  id: string;
  told: [Told, Told, Told];
  result: Told;
  who: number;
  whoFormat: number;
  /** Aspects of the format that each side changed. */
  facets: [number[], number[]];
  /** Format of the cell in each version that has it. */
  dress: [Dress | undefined, Dress | undefined, Dress | undefined];
  row: { state: number; places: [number, number, number] };
  column: { state: number; places: [number, number, number] };
  /** What the row and the column are called, which may be out of view. */
  names: string[];
  choice: Choice | undefined;
  note: string | undefined;
  gap: boolean;
  /** Conflicts that the cell takes part in, the cell itself first. */
  conflicts: string[];
}
export interface Saved {
  bytes: Uint8Array;
  kept: number;
  changed: string[];
  added: string[];
  removed: string[];
  notices: (Notice & { sheetName: string })[];
  computed: number;
  unknown: number;
}

/** Language of the numbers and dates of the grid. */
export type Locale = "fr" | "en";

/** Questions the page can ask, with their answers. */
export interface Questions {
  open(files: [FileGiven, FileGiven, FileGiven]): Overview;
  choose(id: string, choice: Choice | undefined): Overview;
  sheet(number: number): SheetView;
  cells(number: number, lines: [number, number], columns: [number, number], locale: Locale, formulas: boolean): CellView[];
  inspect(number: number, line: number, column: number, locale: Locale): Inspection;
  save(): Saved;
}
/** The same, as the thread of the engine answers them. */
export type Answers = { [K in keyof Questions]: (...input: Parameters<Questions[K]>) => ReturnType<Questions[K]> | Promise<ReturnType<Questions[K]>> };
export type Asked = { [K in keyof Questions]: { key: number; name: K; input: Parameters<Questions[K]> } }[keyof Questions];
export type Answered = { key: number; answer: unknown } | { key: number; code: string; file: string | undefined };
