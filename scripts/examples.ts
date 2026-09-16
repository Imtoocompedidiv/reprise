import { mkdir, writeFile } from "node:fs/promises";
import { makeWorkbook, oldItems, revisedItems } from "./fixtures";
await mkdir("public/examples", { recursive: true });
await writeFile("public/examples/DPGF_initial.xlsx", makeWorkbook(oldItems));
await writeFile("public/examples/DPGF_chiffre.xlsx", makeWorkbook(oldItems, { priced: true }));
await writeFile("public/examples/DPGF_revise.xlsx", makeWorkbook(revisedItems, { revision: true }));
console.log("Trois vrais classeurs XLSX créés dans public/examples.");
