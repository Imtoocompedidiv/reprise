import { LIMITS, openArchive } from "./archive";
import { sha256 } from "./hash";
import { address, children, columnNumber, elements, NS, parseXml, REL, relativePart } from "./xml";
import type { Cell, Sheet, Workbook, WorkbookView } from "./types";

export async function readWorkbook(bytes: Uint8Array, name = "classeur.xlsx"): Promise<Workbook> {
  if (!name.toLowerCase().endsWith(".xlsx"))
    throw new Error("Utilisez un classeur .xlsx, sans macros et non chiffré.");
  const entries = openArchive(bytes);
  for (const path of Object.keys(entries))
    if (
      /vbaProject|activeX|embeddings|_xmlsignatures|macrosheet|externalLinks|queryTables|connections\.xml/i.test(
        path,
      )
    )
      throw new Error(
        "Ce classeur contient des macros, objets actifs, signatures ou connexions externes non pris en charge.",
      );
  if (
    !entries["xl/workbook.xml"] ||
    !entries["xl/_rels/workbook.xml.rels"] ||
    !entries["[Content_Types].xml"]
  )
    throw new Error("Structure XLSX non prise en charge.");
  const contentTypes = parseXml(entries["[Content_Types].xml"]);
  if (
    elements(contentTypes, "Override")
      .concat(elements(contentTypes, "Default"))
      .some((p) =>
        /macroEnabled|vbaProject|activeX|oleObject|externalLink|connections|queryTable/i.test(
          p.getAttribute("ContentType") ?? "",
        ),
      )
  )
    throw new Error("Le classeur déclare du contenu actif ou externe non pris en charge.");
  const workbookXml = parseXml(entries["xl/workbook.xml"]);
  if (workbookXml.documentElement?.namespaceURI !== NS)
    throw new Error("Utilisez le format Classeur Excel .xlsx standard (OOXML Transitional).");
  const relationships = elements(parseXml(entries["xl/_rels/workbook.xml.rels"]), "Relationship");
  const resolve = (id: string) => {
    const rel = relationships.find((r) => r.getAttribute("Id") === id);
    if (!rel || rel.getAttribute("TargetMode") === "External")
      throw new Error("Feuille liée à une ressource externe.");
    return relativePart("xl/workbook.xml", rel.getAttribute("Target") ?? "");
  };
  const sharedRel = relationships.find((r) => r.getAttribute("Type")?.endsWith("/sharedStrings"));
  const sharedPath = sharedRel ? resolve(sharedRel.getAttribute("Id")!) : "xl/sharedStrings.xml";
  const shared = entries[sharedPath]
    ? elements(parseXml(entries[sharedPath]), "si").map((si) =>
        elements(si, "t")
          .filter((t) => t.parentNode?.nodeName !== "rPh")
          .map((t) => t.textContent ?? "")
          .join(""),
      )
    : [];
  const styleRel = relationships.find((r) => r.getAttribute("Type")?.endsWith("/styles"));
  const stylesPath = styleRel ? resolve(styleRel.getAttribute("Id")!) : "xl/styles.xml";
  const locked: boolean[] = [];
  if (entries[stylesPath]) {
    const styleDoc = parseXml(entries[stylesPath]);
    const cellXfs = elements(styleDoc, "cellXfs")[0];
    if (cellXfs)
      for (const xf of children(cellXfs, "xf"))
        locked.push(
          !(
            ["0", "false"].includes(children(xf, "protection")[0]?.getAttribute("locked") ?? "") &&
            ["1", "true"].includes(xf.getAttribute("applyProtection") ?? "")
          ),
        );
  }
  let cellCount = 0;
  const sheets: Sheet[] = [];
  const warnings: string[] = [];
  for (const info of elements(workbookXml, "sheet")) {
    const path = resolve(info.getAttributeNS(REL, "id") ?? info.getAttribute("r:id") ?? "");
    if (!entries[path]) throw new Error("Feuille manquante dans l’archive.");
    const doc = parseXml(entries[path]);
    if (doc.documentElement?.localName !== "worksheet") {
      warnings.push(`Feuille non tabulaire ignorée : ${info.getAttribute("name")}.`);
      continue;
    }
    if (doc.documentElement.namespaceURI !== NS)
      throw new Error("Espace de noms de feuille non pris en charge.");
    const cells: Record<string, Cell> = Object.create(null);
    let maxRow = 0,
      maxCol = 0;
    for (const item of elements(doc, "c")) {
      if (++cellCount > LIMITS.cells)
        throw new Error("Classeur trop dense (250 000 cellules maximum).");
      const ref = item.getAttribute("r") ?? "";
      const point = address(ref);
      if (cells[ref]) throw new Error(`Cellule dupliquée : ${ref}.`);
      const type = item.getAttribute("t") ?? "n";
      const raw = children(item, "v")[0]?.textContent ?? "";
      const inline = children(item, "is")[0];
      const formula = children(item, "f")[0];
      let value =
        type === "s"
          ? shared[Number(raw)]
          : type === "inlineStr"
            ? inline
              ? elements(inline, "t")
                  .map((t) => t.textContent ?? "")
                  .join("")
              : ""
            : raw;
      if (value === undefined) throw new Error("Index de texte partagé invalide.");
      if (value.length > 32767) throw new Error("Texte de cellule trop long.");
      const style = Number(item.getAttribute("s") ?? "0");
      cells[ref] = {
        ref,
        ...point,
        value,
        type,
        formula: formula ? (formula.textContent ?? "") : undefined,
        style,
        locked: locked[style] ?? true,
      };
      maxRow = Math.max(maxRow, point.row);
      maxCol = Math.max(maxCol, columnNumber(point.col));
    }
    const name = info.getAttribute("name") ?? "";
    if (!name || sheets.some((s) => s.name === name || s.path === path))
      throw new Error("Feuille dupliquée ou sans nom.");
    const sheet: Sheet = {
      name,
      path,
      cells,
      maxRow,
      maxCol,
      state: info.getAttribute("state") ?? "visible",
      merges: elements(doc, "mergeCell").map((c) => c.getAttribute("ref") ?? ""),
      formulaRanges: elements(doc, "f")
        .filter((f) => f.hasAttribute("ref"))
        .map((f) => f.getAttribute("ref")!),
      protected: elements(doc, "sheetProtection").some((p) => p.getAttribute("sheet") !== "0"),
      hiddenRows: elements(doc, "row")
        .filter((r) => ["1", "true"].includes(r.getAttribute("hidden") ?? ""))
        .map((r) => Number(r.getAttribute("r"))),
      hiddenColumns: elements(doc, "col")
        .filter((c) => ["1", "true"].includes(c.getAttribute("hidden") ?? ""))
        .map((c) => [Number(c.getAttribute("min")), Number(c.getAttribute("max"))]),
    };
    sheets.push(sheet);
  }
  if (!sheets.length || sheets.length > 40)
    throw new Error("Le classeur doit contenir entre 1 et 40 feuilles tabulaires.");
  return { name, hash: await sha256(bytes), size: bytes.length, entries, sheets, warnings };
}
export function workbookView(book: Workbook): WorkbookView {
  const { entries: _entries, ...view } = book;
  return view;
}
export { normalized, guessMapping } from "./mapping";
