import type { WorkbookView, Mapping } from "../core/types";
const fields = [
  ["code", "Référence"],
  ["description", "Désignation"],
  ["unit", "Unité"],
  ["quantity", "Quantité"],
  ["price", "Prix à reprendre"],
] as const;
export function Preview({ book, mapping }: { book: WorkbookView; mapping: Mapping }) {
  const sheet = book.sheets.find((s) => s.name === mapping.sheet);
  if (!sheet) return null;
  const start = Number.isInteger(mapping.start) && mapping.start > 0 ? mapping.start : 1;
  return (
    <div className="table-scroll">
      <table className="preview-table">
        <thead>
          <tr>
            <th>Ligne</th>
            {fields.map(([key, label]) => (
              <th key={key} className={key === "price" ? "price-column" : ""}>
                {mapping[key] || "—"} · {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: Math.max(0, Math.min(4, mapping.end - start + 1)) }, (_, i) => (
            <tr key={i}>
              <td className="code">{start + i}</td>
              {fields.map(([key]) => {
                const cell = sheet.cells[`${mapping[key]}${start + i}`];
                return (
                  <td key={key} className={key === "price" ? "price-column" : ""}>
                    {cell?.formula !== undefined
                      ? `=${cell.formula || "[formule partagée]"}`
                      : cell?.value || "—"}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
