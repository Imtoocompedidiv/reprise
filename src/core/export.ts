import type { Document, Element } from "@xmldom/xmldom";
import { packArchive } from "./archive";
import { analyze } from "./analyze";
import { decimal } from "./decimal";
import { sha256 } from "./hash";
import { readWorkbook } from "./workbook";
import {
  address,
  canonical,
  children,
  columnNumber,
  elements,
  inRange,
  NS,
  parseXml,
  xmlBytes,
} from "./xml";
import {
  ENGINE_VERSION,
  ROLES,
  type Analysis,
  type Decisions,
  type ExportReport,
  type Role,
  type Workbook,
  type Write,
} from "./types";

function removeValues(cell: Element) {
  for (const child of children(cell))
    if (["v", "is"].includes(child.localName!)) cell.removeChild(child);
}
function appendCell(doc: Document, ref: string): Element {
  const point = address(ref);
  const row = elements(doc, "row").find((r) => r.getAttribute("r") === String(point.row));
  if (!row) throw new Error(`Ligne XML absente : ${ref}.`);
  const cell = doc.createElementNS(NS, "c");
  cell.setAttribute("r", ref);
  const next = children(row, "c").find(
    (c) => columnNumber(address(c.getAttribute("r")!).col) > columnNumber(point.col),
  );
  row.insertBefore(cell, next ?? null);
  return cell;
}
function clearCaches(doc: Document): number {
  let count = 0;
  for (const cell of elements(doc, "c"))
    if (children(cell, "f").length)
      for (const cache of children(cell, "v")) {
        cell.removeChild(cache);
        count++;
      }
  return count;
}
function excelNumber(value: string): string {
  const d = decimal(value);
  if (d.replace(/[-.]/g, "").replace(/^0+/, "").length > 15)
    throw new Error("Un prix Excel ne peut dépasser 15 chiffres significatifs.");
  return d;
}
export function planWrites(
  analysis: Analysis,
  decisions: Decisions,
): { writes: Write[]; skipped: string[] } {
  const writes: Write[] = [],
    skipped: string[] = [];
  for (const proposal of analysis.proposals) {
    const decision = decisions[proposal.id];
    if (!decision || decision.fingerprint !== proposal.fingerprint)
      throw new Error("Chaque poste doit être arbitré après la dernière analyse.");
    if (decision.mode === "skip") {
      skipped.push(proposal.id);
      continue;
    }
    if (!["custom", "reuse"].includes(decision.mode) || proposal.status === "blocked")
      throw new Error(`Écriture interdite : ${proposal.id}.`);
    const value = decision.mode === "custom" ? decision.value : proposal.price;
    if (value === undefined) throw new Error(`Aucun prix réutilisable : ${proposal.id}.`);
    writes.push({
      sheet: proposal.target.sheet,
      ref: proposal.target.priceRef,
      before: proposal.target.price,
      after: excelNumber(value),
      source:
        decision.mode === "reuse" && proposal.offer
          ? `${proposal.offer.sheet}!${proposal.offer.priceRef}`
          : undefined,
      proposal: proposal.id,
      mode: decision.mode,
    });
  }
  return { writes, skipped };
}

// Independent structural verifier: mask only authorized prices and formula caches,
// then compare all remaining XML semantics and every untouched package part.
export async function verifyOutput(original: Workbook, bytes: Uint8Array, writes: Write[]) {
  const output = await readWorkbook(bytes, "verification.xlsx");
  const beforePaths = Object.keys(original.entries).sort(),
    afterPaths = Object.keys(output.entries).sort();
  if (JSON.stringify(beforePaths) !== JSON.stringify(afterPaths))
    throw new Error("Vérification : des pièces du classeur ont été ajoutées ou retirées.");
  const seen = new Set<string>();
  for (const write of writes) {
    const id = `${write.sheet}!${write.ref}`;
    if (seen.has(id)) throw new Error("Vérification : écriture dupliquée.");
    seen.add(id);
    if (excelNumber(write.after) !== write.after)
      throw new Error("Vérification : prix non canonique.");
    const sheet = original.sheets.find((s) => s.name === write.sheet);
    if (!sheet) throw new Error("Vérification : feuille inconnue.");
    const point = address(write.ref);
    const cell = sheet.cells[write.ref];
    if (cell?.formula !== undefined || (cell?.value ?? "") !== write.before)
      throw new Error("Vérification : valeur initiale incohérente ou formule ciblée.");
    if (
      sheet.state !== "visible" ||
      (sheet.protected && (cell?.locked ?? true)) ||
      sheet.hiddenRows.includes(point.row) ||
      sheet.hiddenColumns.some(
        ([a, b]) => columnNumber(point.col) >= a && columnNumber(point.col) <= b,
      ) ||
      [...sheet.merges, ...sheet.formulaRanges].some((r) => inRange(write.ref, r))
    )
      throw new Error("Vérification : cellule non modifiable.");
  }
  const preservedParts: ExportReport["preservedParts"] = [],
    changedParts: string[] = [];
  let preservedFormulas = 0,
    removedFormulaCaches = 0;
  for (const path of beforePaths) {
    const before = original.entries[path],
      after = output.entries[path];
    const sheet = original.sheets.find((s) => s.path === path);
    if (sheet) {
      const a = parseXml(before),
        b = parseXml(after);
      const aCells = new Map(elements(a, "c").map((c) => [c.getAttribute("r"), c]));
      const bCells = new Map(elements(b, "c").map((c) => [c.getAttribute("r"), c]));
      preservedFormulas += elements(a, "f").length;
      const planned = writes.filter((w) => w.sheet === sheet.name);
      for (const w of planned) {
        const ac = aCells.get(w.ref),
          bc = bCells.get(w.ref);
        if (
          !bc ||
          bc.getAttribute("t") !== "n" ||
          children(bc, "v").length !== 1 ||
          children(bc, "v")[0].textContent !== w.after ||
          children(bc, "is").length ||
          children(bc, "f").length
        )
          throw new Error(`Vérification : prix incorrect en ${w.ref}.`);
        if (ac) {
          ac.setAttribute("t", "n");
          removeValues(ac);
          removeValues(bc);
        } else {
          if (bc.attributes.length !== 2 || children(bc).length !== 1)
            throw new Error("Vérification : cellule ajoutée avec attributs inattendus.");
          bc.parentNode!.removeChild(bc);
        }
      }
      removedFormulaCaches += clearCaches(a);
      // Every formula cache must have been invalidated in the generated workbook.
      if (elements(b, "c").some((c) => children(c, "f").length && children(c, "v").length))
        throw new Error("Vérification : valeur calculée non invalidée.");
      if (canonical(a) !== canonical(b))
        throw new Error(`Vérification : modification non autorisée dans ${sheet.name}.`);
    } else if (path === "xl/workbook.xml") {
      const a = parseXml(before),
        b = parseXml(after),
        ac = elements(a, "calcPr")[0],
        bcs = elements(b, "calcPr"),
        bc = bcs[0];
      if (bcs.length !== 1 || !bc)
        throw new Error("Vérification : instruction de recalcul absente.");
      for (const [key, value] of [
        ["calcMode", "auto"],
        ["fullCalcOnLoad", "1"],
        ["forceFullCalc", "1"],
      ]) {
        if (bc.getAttribute(key) !== value) throw new Error("Vérification : recalcul non demandé.");
        bc.removeAttribute(key);
        ac?.removeAttribute(key);
      }
      if (!ac) {
        if (bc.attributes.length || children(bc).length || bc.textContent)
          throw new Error("Vérification : instruction de calcul inattendue.");
        bc.parentNode!.removeChild(bc);
      }
      if (canonical(a) !== canonical(b))
        throw new Error("Vérification : propriétés du classeur modifiées.");
    } else if ((await sha256(before)) !== (await sha256(after)))
      throw new Error(`Vérification : pièce modifiée sans autorisation : ${path}.`);
    if ((await sha256(before)) === (await sha256(after)))
      preservedParts.push({ path, sha256: await sha256(before) });
    else changedParts.push(path);
  }
  return {
    preservedParts,
    changedParts,
    preservedFormulas,
    removedFormulaCaches,
    outputHash: output.hash,
  };
}
export async function exportWorkbook(
  books: Record<Role, Workbook>,
  analysis: Analysis,
  decisions: Decisions,
): Promise<{ bytes: Uint8Array; report: ExportReport }> {
  for (const role of ROLES)
    if (books[role].hash !== analysis.sources[role].hash)
      throw new Error("Les fichiers ont changé depuis l’analyse.");
  const fresh = await analyze(books, analysis.mappings, analysis.overrides);
  if (fresh.digest !== analysis.digest)
    throw new Error("L’analyse ne correspond plus aux fichiers ou au repérage.");
  const { writes, skipped } = planWrites(fresh, decisions),
    original = books.target;
  const entries = { ...original.entries };
  for (const sheet of original.sheets) {
    const doc = parseXml(entries[sheet.path]);
    const cells = new Map(elements(doc, "c").map((c) => [c.getAttribute("r"), c]));
    const planned = writes.filter((w) => w.sheet === sheet.name);
    for (const write of planned) {
      const cell = cells.get(write.ref) ?? appendCell(doc, write.ref);
      removeValues(cell);
      cell.setAttribute("t", "n");
      const value = doc.createElementNS(NS, "v");
      value.textContent = write.after;
      cell.insertBefore(value, children(cell).find((c) => c.localName === "extLst") ?? null);
    }
    const invalidated = clearCaches(doc);
    if (planned.length || invalidated) entries[sheet.path] = xmlBytes(doc);
  }
  const workbook = parseXml(entries["xl/workbook.xml"]);
  let calc = elements(workbook, "calcPr")[0];
  if (!calc) {
    calc = workbook.createElementNS(NS, "calcPr");
    const root = workbook.documentElement!;
    const next = children(root).find((c) =>
      [
        "oleSize",
        "customWorkbookViews",
        "pivotCaches",
        "smartTagPr",
        "smartTagTypes",
        "webPublishing",
        "fileRecoveryPr",
        "webPublishObjects",
        "extLst",
      ].includes(c.localName!),
    );
    root.insertBefore(calc, next ?? null);
  }
  calc.setAttribute("calcMode", "auto");
  calc.setAttribute("fullCalcOnLoad", "1");
  calc.setAttribute("forceFullCalc", "1");
  entries["xl/workbook.xml"] = xmlBytes(workbook);
  const bytes = packArchive(entries),
    verified = await verifyOutput(original, bytes, writes);
  return {
    bytes,
    report: {
      format: "reprise-audit-v1",
      engine: ENGINE_VERSION,
      createdAt: new Date().toISOString(),
      analysisDigest: analysis.digest,
      sources: analysis.sources,
      writes,
      skipped,
      ...verified,
      decisions,
      mappings: analysis.mappings,
    },
  };
}
