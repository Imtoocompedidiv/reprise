const ROW_LIMIT = 2500;
import { columnName } from "./coordinates";
import type { Mapping, WorkbookView } from "./types";
export const normalized = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
export function guessMapping(book: WorkbookView, sheetName?: string): Mapping {
  const sheet =
    book.sheets.find((s) => s.name === sheetName) ??
    book.sheets.find((s) => s.state === "visible") ??
    book.sheets[0];
  const patterns: Record<"code" | "description" | "unit" | "quantity" | "price", RegExp> = {
    code: /^(ref|reference|code|numero|n|article|poste)(\b|$)/,
    description: /designation|libelle|description|prestation|ouvrages/,
    unit: /^(u|unite|unites|un)$/,
    quantity: /quantite|qte|qt|qtes/,
    price: /prix unitaire|p u|^pu$|pu ht|prix ht/,
  };
  let best: Partial<Mapping> = {},
    bestRow = 1,
    bestScore = -1;
  for (let row = 1; row <= Math.min(sheet.maxRow, 60); row++) {
    const found: Partial<Mapping> = {};
    for (let col = 1; col <= Math.min(sheet.maxCol, 100); col++) {
      const letter = columnName(col),
        text = normalized(sheet.cells[`${letter}${row}`]?.value ?? "");
      if (!text) continue;
      for (const [key, regex] of Object.entries(patterns))
        if (regex.test(text)) found[key as keyof typeof patterns] = letter;
    }
    const score = Object.keys(found).length + (found.price ? 2 : 0) + (found.description ? 2 : 0);
    if (score > bestScore) {
      best = found;
      bestRow = row;
      bestScore = score;
    }
  }
  return {
    sheet: sheet.name,
    start: bestRow + 1,
    end: Math.min(sheet.maxRow, bestRow + ROW_LIMIT),
    code: best.code ?? "A",
    description: best.description ?? "B",
    unit: best.unit ?? "C",
    quantity: best.quantity ?? "D",
    price: best.price ?? "E",
  };
}
