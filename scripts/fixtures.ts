import { packArchive } from "../src/core/archive";
export type Item = {
  code: string;
  description: string;
  unit: string;
  quantity: string;
  price?: string;
};
export const oldItems: Item[] = [
  {
    code: "01.01",
    description: "Installation de chantier",
    unit: "ens",
    quantity: "1",
    price: "1250",
  },
  { code: "02.01", description: "Cloison 72/48", unit: "m²", quantity: "120", price: "48.5" },
  { code: "02.02", description: "Doublage isolant", unit: "m²", quantity: "80", price: "36.2" },
  { code: "03.01", description: "Bloc-porte", unit: "u", quantity: "6", price: "325" },
  {
    code: "04.01",
    description: "Peinture murs et plafonds",
    unit: "m²",
    quantity: "350",
    price: "12.4",
  },
  {
    code: "05.01",
    description: "Revêtement de sol PVC",
    unit: "m²",
    quantity: "100",
    price: "38.75",
  },
  { code: "05.02", description: "Plinthes bois peintes", unit: "ml", quantity: "60", price: "8.2" },
  {
    code: "06.01",
    description: "Nettoyage de livraison",
    unit: "ens",
    quantity: "1",
    price: "420",
  },
  {
    code: "02.03",
    description: "Faux plafond 600 × 600 standard",
    unit: "m²",
    quantity: "90",
    price: "42",
  },
  {
    code: "02.04",
    description: "Isolation laine minérale 100 mm",
    unit: "m²",
    quantity: "70",
    price: "18",
  },
  {
    code: "09.01",
    description: "Évacuation ancienne chaudière",
    unit: "u",
    quantity: "2",
    price: "180",
  },
];
export const revisedItems: Item[] = [
  oldItems[0],
  { ...oldItems[1], quantity: "145" },
  oldItems[3],
  oldItems[2],
  { code: "03.02", description: "Porte technique coupe-feu EI60", unit: "u", quantity: "2" },
  oldItems[4],
  { ...oldItems[8], description: "Faux plafond 600 × 600 acoustique" },
  oldItems[5],
  oldItems[6],
  { ...oldItems[9], code: "07.02" },
  { code: "08.01", description: "Signalétique photoluminescente", unit: "u", quantity: "8" },
  oldItems[7],
];
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const str = (ref: string, value: string, style = 0) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
const num = (ref: string, value: string | undefined, style = 2) =>
  `<c r="${ref}" s="${style}">${value === undefined ? "" : `<v>${esc(value)}</v>`}</c>`;
export function makeWorkbook(
  items: Item[],
  options: {
    priced?: boolean;
    start?: number;
    revision?: boolean;
    protected?: boolean;
    mutate?: (xml: string) => string;
  } = {},
): Uint8Array {
  const start = options.start ?? 8,
    end = start + items.length - 1;
  const rows = items
    .map((p, i) => {
      const r = start + i;
      return `<row r="${r}" ht="26" customHeight="1">${str(`A${r}`, p.code)}${str(`B${r}`, p.description)}${str(`C${r}`, p.unit)}${num(`D${r}`, p.quantity, 3)}${num(`E${r}`, options.priced ? p.price : undefined)}<c r="F${r}" s="2"><f>D${r}*E${r}</f><v>0</v></c></row>`;
    })
    .join("");
  let sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:F${end + 2}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="${start - 1}" topLeftCell="A${start}" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols><col min="1" max="1" width="14" customWidth="1"/><col min="2" max="2" width="48" customWidth="1"/><col min="3" max="6" width="18" customWidth="1"/></cols><sheetData><row r="1" ht="35" customHeight="1">${str("A1", "REPRISE · RÉNOVATION INTÉRIEURE", 5)}</row><row r="2">${str("A2", "Dossier pédagogique fictif — aucun marché réel")}</row><row r="4">${str("A4", options.revision ? "Bordereau révisé · version 2" : "Bordereau initial · version 1")}</row><row r="${start - 1}">${["Référence", "Désignation", "Unité", "Quantité", "Prix unitaire HT", "Montant HT"].map((s, i) => str(`${String.fromCharCode(65 + i)}${start - 1}`, s, 1)).join("")}</row>${rows}<row r="${end + 2}">${str(`B${end + 2}`, "TOTAL HT", 4)}<c r="F${end + 2}" s="4"><f>SUM(F${start}:F${end})</f><v>0</v></c></row></sheetData>${options.protected ? '<sheetProtection sheet="1" objects="1" scenarios="1"/>' : ""}<mergeCells count="1"><mergeCell ref="A1:F1"/></mergeCells><pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/></worksheet>`;
  if (options.mutate) sheet = options.mutate(sheet);
  const parts: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="DPGF" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="ZonePrix">DPGF!$E$${start}:$E$${end}</definedName></definedNames><calcPr calcId="191029"/></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="# ##0.00&quot; €&quot;"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/><color rgb="FF18303D"/></font><font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="18"/><name val="Calibri"/><color rgb="FF006C75"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF006C75"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF7F5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="3" borderId="0" xfId="0" applyProtection="1"><protection locked="0"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="1" fillId="2" borderId="0" xfId="0"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/worksheets/sheet1.xml": sheet,
  };
  return packArchive(
    Object.fromEntries(
      Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)]),
    ),
  );
}
