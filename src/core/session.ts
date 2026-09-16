import { openArchive, packArchive } from "./archive";
import { analyze } from "./analyze";
import { sha256 } from "./hash";
import { readWorkbook } from "./workbook";
import {
  ROLES,
  type Analysis,
  type Decisions,
  type Mapping,
  type Role,
  type Workbook,
} from "./types";

export type Session = {
  books: Record<Role, Workbook>;
  buffers: Record<Role, Uint8Array>;
  analysis: Analysis;
  decisions: Decisions;
};
export async function saveSession(
  buffers: Record<Role, Uint8Array>,
  analysis: Analysis,
  decisions: Decisions,
): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = {};
  for (const r of ROLES) {
    if ((await sha256(buffers[r])) !== analysis.sources[r].hash)
      throw new Error("Fichier modifié depuis l’analyse.");
    entries[`${r}.xlsx`] = buffers[r];
  }
  entries["session.json"] = new TextEncoder().encode(
    JSON.stringify({
      format: "reprise-session-v1",
      sources: analysis.sources,
      mappings: analysis.mappings,
      overrides: analysis.overrides,
      decisions,
    }),
  );
  return packArchive(entries);
}
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error("Dossier de reprise invalide.");
  return v as Record<string, unknown>;
}
function text(v: unknown): string {
  if (typeof v !== "string" || v.length > 32767) throw new Error("Texte de dossier invalide.");
  return v;
}
function mapping(v: unknown): Mapping {
  const r = record(v);
  if (typeof r.start !== "number" || typeof r.end !== "number")
    throw new Error("Repérage de dossier invalide.");
  return {
    sheet: text(r.sheet),
    start: r.start,
    end: r.end,
    code: text(r.code),
    description: text(r.description),
    unit: text(r.unit),
    quantity: text(r.quantity),
    price: text(r.price),
  };
}
export async function loadSession(bytes: Uint8Array): Promise<Session> {
  const files = openArchive(bytes, 65_000_000);
  if (
    Object.keys(files).sort().join(",") !== "base.xlsx,offer.xlsx,session.json,target.xlsx" ||
    files["session.json"].length > 5_000_000
  )
    throw new Error("Structure de dossier .reprise invalide.");
  const data = record(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(files["session.json"])),
  );
  if (data.format !== "reprise-session-v1")
    throw new Error("Version de dossier non prise en charge.");
  const sources = record(data.sources),
    maps = record(data.mappings),
    choices = record(data.decisions),
    associations = record(data.overrides);
  const books = {} as Record<Role, Workbook>,
    buffers = {} as Record<Role, Uint8Array>,
    mappings = {} as Record<Role, Mapping>;
  for (const r of ROLES) {
    const source = record(sources[r]);
    buffers[r] = files[`${r}.xlsx`];
    if ((await sha256(buffers[r])) !== source.hash)
      throw new Error("Un fichier du dossier a été altéré.");
    books[r] = await readWorkbook(buffers[r], text(source.name));
    mappings[r] = mapping(maps[r]);
  }
  const overrides: Record<string, string | null> = Object.create(null);
  for (const [k, v] of Object.entries(associations))
    overrides[text(k)] = v === null ? null : text(v);
  const analysis = await analyze(books, mappings, overrides),
    decisions: Decisions = Object.create(null);
  for (const p of analysis.proposals) {
    if (!choices[p.id]) continue;
    const d = record(choices[p.id]);
    if (d.fingerprint === p.fingerprint && ["reuse", "custom", "skip"].includes(String(d.mode)))
      decisions[p.id] = {
        fingerprint: p.fingerprint,
        mode: d.mode as "reuse" | "custom" | "skip",
        value: d.value === undefined ? undefined : text(d.value),
      };
  }
  return { books, buffers, analysis, decisions };
}
