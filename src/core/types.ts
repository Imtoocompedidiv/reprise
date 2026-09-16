export type Role = "base" | "offer" | "target";
export type Cell = {
  ref: string;
  row: number;
  col: string;
  value: string;
  type: string;
  formula?: string;
  style: number;
  locked: boolean;
};
export type Sheet = {
  name: string;
  path: string;
  state: string;
  cells: Record<string, Cell>;
  maxRow: number;
  maxCol: number;
  merges: string[];
  formulaRanges: string[];
  protected: boolean;
  hiddenRows: number[];
  hiddenColumns: [number, number][];
};
export type WorkbookView = {
  name: string;
  hash: string;
  size: number;
  sheets: Sheet[];
  warnings: string[];
};
export type Workbook = WorkbookView & { entries: Record<string, Uint8Array> };
export type Mapping = {
  sheet: string;
  start: number;
  end: number;
  code: string;
  description: string;
  unit: string;
  quantity: string;
  price: string;
};
export type Line = {
  id: string;
  row: number;
  sheet: string;
  code: string;
  description: string;
  unit: string;
  quantity: string;
  price: string;
  priceRef: string;
  priceFormula: boolean;
  blocked: string[];
};
export type Reason = {
  code: string;
  label: string;
  detail: string;
  severity: "info" | "warning" | "block";
};
export type Proposal = {
  id: string;
  fingerprint: string;
  target: Line;
  base?: Line;
  offer?: Line;
  score: number;
  method: "code" | "content" | "assignment" | "manual" | "none";
  status: "ready" | "review" | "new" | "blocked";
  price?: string;
  reasons: Reason[];
  candidates: { id: string; score: number; description: string; code: string; row: number }[];
};
export type Analysis = {
  version: 1;
  digest: string;
  sources: Record<Role, { name: string; hash: string }>;
  mappings: Record<Role, Mapping>;
  overrides: Record<string, string | null>;
  proposals: Proposal[];
  removed: Line[];
  sourceLines: Line[];
  warnings: string[];
};
export type Decision = {
  fingerprint: string;
  mode: "reuse" | "custom" | "skip";
  value?: string;
};
export type Decisions = Record<string, Decision>;
export type Write = {
  sheet: string;
  ref: string;
  before: string;
  after: string;
  source?: string;
  proposal: string;
  mode: Decision["mode"];
};
export type ExportReport = {
  format: "reprise-audit-v1";
  engine: string;
  createdAt: string;
  analysisDigest: string;
  sources: Analysis["sources"];
  outputHash: string;
  writes: Write[];
  skipped: string[];
  preservedParts: { path: string; sha256: string }[];
  changedParts: string[];
  preservedFormulas: number;
  removedFormulaCaches: number;
  decisions: Decisions;
  mappings: Record<Role, Mapping>;
};
export const ROLES: Role[] = ["base", "offer", "target"];
export const ENGINE_VERSION = "0.1.0";
