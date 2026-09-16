import { LIMITS } from "./archive";
import { maybeDecimal } from "./decimal";
import { sha256, stableJson } from "./hash";
import { matchLines } from "./matching";
import { columnNumber, inRange } from "./xml";
import {
  ROLES,
  type Analysis,
  type Line,
  type Mapping,
  type Proposal,
  type Reason,
  type Role,
  type WorkbookView,
} from "./types";

export function extractLines(book: WorkbookView, map: Mapping): Line[] {
  const sheet = book.sheets.find((s) => s.name === map.sheet);
  if (!sheet) throw new Error(`Feuille introuvable : ${map.sheet}.`);
  if (
    !Number.isInteger(map.start) ||
    !Number.isInteger(map.end) ||
    map.start < 1 ||
    map.end < map.start ||
    map.end > 1048576 ||
    map.end - map.start + 1 > LIMITS.rows
  )
    throw new Error("Sélectionnez une plage de 1 à 2 500 lignes.");
  const columns = [map.code, map.description, map.unit, map.quantity, map.price].filter(Boolean);
  columns.forEach(columnNumber);
  if (!map.description || !map.price || new Set(columns).size !== columns.length)
    throw new Error("Désignation et prix requis ; chaque colonne doit avoir un rôle distinct.");
  const lines: Line[] = [];
  for (let row = map.start; row <= map.end; row++) {
    const read = (col: string) => (col ? (sheet.cells[`${col}${row}`]?.value.trim() ?? "") : "");
    const description = read(map.description),
      code = read(map.code),
      unit = read(map.unit),
      quantity = read(map.quantity),
      price = read(map.price);
    if (!description || !(code || unit || quantity || price)) continue;
    const ref = `${map.price}${row}`,
      cell = sheet.cells[ref],
      blocked: string[] = [];
    if (cell?.formula !== undefined || sheet.formulaRanges.some((r) => inRange(ref, r)))
      blocked.push("Cellule de prix calculée : formule conservée.");
    if (sheet.protected && (cell?.locked ?? true))
      blocked.push("Cellule verrouillée dans une feuille protégée.");
    if (sheet.merges.some((r) => inRange(ref, r))) blocked.push("Cellule de prix fusionnée.");
    if (
      sheet.state !== "visible" ||
      sheet.hiddenRows.includes(row) ||
      sheet.hiddenColumns.some(
        ([a, b]) => columnNumber(map.price) >= a && columnNumber(map.price) <= b,
      )
    )
      blocked.push("Cellule de prix masquée.");
    lines.push({
      id: `${sheet.name}!${ref}`,
      row,
      sheet: sheet.name,
      code,
      description,
      unit,
      quantity,
      price,
      priceRef: ref,
      priceFormula: cell?.formula !== undefined,
      blocked,
    });
  }
  if (!lines.length)
    throw new Error(`Aucun poste repéré dans ${book.name}. Vérifiez les colonnes et les lignes.`);
  return lines;
}
const comparable = (text: string) =>
  text.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
const numericOrText = (text: string) => maybeDecimal(text) ?? comparable(text);
const identity = (l: Line) =>
  stableJson([
    comparable(l.code),
    comparable(l.description),
    comparable(l.unit),
    numericOrText(l.quantity),
  ]);
export async function analyze(
  books: Record<Role, WorkbookView>,
  mappings: Record<Role, Mapping>,
  overrides: Record<string, string | null> = {},
): Promise<Analysis> {
  const base = extractLines(books.base, mappings.base),
    offer = extractLines(books.offer, mappings.offer),
    target = extractLines(books.target, mappings.target);
  const matches = matchLines(base, target, overrides);
  const sources = Object.fromEntries(
    ROLES.map((r) => [r, { name: books[r].name, hash: books[r].hash }]),
  ) as Analysis["sources"];
  const offerIndex = new Map<string, Line[]>();
  for (const l of offer) {
    const k = identity(l);
    offerIndex.set(k, [...(offerIndex.get(k) ?? []), l]);
  }
  const proposals: Proposal[] = await Promise.all(
    target.map(async (line, i) => {
      const match = matches[i],
        old = match.source === undefined ? undefined : base[match.source];
      const reasons: Reason[] = [];
      const reason = (
        code: string,
        label: string,
        detail: string,
        severity: Reason["severity"] = "warning",
      ) => reasons.push({ code, label, detail, severity });
      let priced: Line | undefined, price: string | undefined;
      if (old) {
        const identical = offerIndex.get(identity(old)) ?? [];
        priced = identical.length === 1 ? identical[0] : undefined;
        if (!priced)
          reason(
            "source-edited",
            "Offre non alignée",
            "Le poste de l’ancien modèle n’est pas retrouvé à l’identique dans l’offre. Renseignez un prix manuellement ou laissez la cellule intacte.",
          );
        else if (priced.priceFormula)
          reason(
            "source-formula",
            "Prix source calculé",
            "La valeur en cache d’une formule peut être périmée. Saisissez un prix constant vérifié.",
          );
        else {
          price = maybeDecimal(priced.price);
          if (price === undefined)
            reason(
              "missing-price",
              "Prix source absent ou non numérique",
              "Aucun prix constant réutilisable dans l’offre.",
            );
        }
        for (const [key, label] of [
          ["code", "Référence modifiée"],
          ["description", "Désignation modifiée"],
          ["unit", "Unité modifiée"],
          ["quantity", "Quantité modifiée"],
        ] as const) {
          if (
            key === "quantity"
              ? numericOrText(old[key]) !== numericOrText(line[key])
              : comparable(old[key]) !== comparable(line[key])
          )
            reason(key, label, `${old[key] || "∅"} → ${line[key] || "∅"}`);
        }
        if (match.method === "assignment")
          reason(
            "fuzzy",
            "Rapprochement approché",
            "Association calculée à partir des libellés ; vérification humaine requise.",
          );
        if (match.method === "manual")
          reason(
            "manual",
            "Association manuelle",
            "Correspondance choisie dans ce dossier.",
            "info",
          );
        if (match.ambiguous)
          reason(
            "ambiguous",
            "Plusieurs correspondances proches",
            "D’autres postes présentent un libellé similaire. Vérifiez la source choisie.",
          );
      } else
        reason(
          "new",
          match.crowded ? "Trop de candidats similaires" : "Poste sans correspondance",
          match.crowded
            ? "Le groupe dépasse 64 postes. Choisissez une source manuellement."
            : "Associez un ancien poste, saisissez un prix ou conservez la cellule actuelle.",
        );
      if (line.price !== "")
        reason(
          "existing",
          "Prix déjà renseigné",
          `La cellule ${line.priceRef} contient « ${line.price} ». Une reprise remplacera cette valeur.`,
        );
      for (const [role, sourceLine] of [
        ["base", old],
        ["offer", priced],
        ["target", line],
      ] as const) {
        if (
          sourceLine &&
          ["code", "description", "unit", "quantity"].some(
            (key) =>
              books[role].sheets.find((s) => s.name === sourceLine.sheet)?.cells[
                `${mappings[role][key as keyof Mapping]}${sourceLine.row}`
              ]?.formula !== undefined,
          )
        )
          reason(
            "calculated-identity",
            "Données du poste calculées",
            "La correspondance utilise une valeur en cache de formule. Vérifiez les données du poste dans Excel.",
          );
      }
      for (const message of line.blocked)
        reason("target-blocked", "Cellule non modifiable", message, "block");
      const status = line.blocked.length
        ? "blocked"
        : !old
          ? "new"
          : reasons.some((r) => r.severity === "warning") || match.method === "manual"
            ? "review"
            : "ready";
      if (!reasons.length)
        reason(
          "exact",
          "Poste identique",
          "Référence, désignation, unité et quantité concordent. Le prix source est une valeur constante.",
          "info",
        );
      const data = {
        id: line.id,
        target: line,
        base: old,
        offer: priced,
        price,
        score: match.score,
        method: match.method,
        status,
        reasons,
        candidates: match.candidates.map((c) => ({
          id: base[c.index].id,
          score: c.score,
          description: base[c.index].description,
          code: base[c.index].code,
          row: base[c.index].row,
        })),
      };
      return {
        ...data,
        fingerprint: await sha256(stableJson({ sources, mappings, data })),
      } as Proposal;
    }),
  );
  const used = new Set(matches.flatMap((m) => (m.source === undefined ? [] : [m.source])));
  const digest = await sha256(
    stableJson({ sources, mappings, overrides, proposals: proposals.map((p) => p.fingerprint) }),
  );
  return {
    version: 1,
    digest,
    sources,
    mappings,
    overrides,
    proposals,
    removed: base.filter((_, i) => !used.has(i)),
    sourceLines: base,
    warnings: ROLES.flatMap((r) => books[r].warnings),
  };
}
