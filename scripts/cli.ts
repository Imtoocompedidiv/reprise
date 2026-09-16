import { readFile, writeFile } from "node:fs/promises";
import { analyze } from "../src/core/analyze";
import { readWorkbook, guessMapping } from "../src/core/workbook";
import { exportWorkbook, verifyOutput } from "../src/core/export";
import { loadSession } from "../src/core/session";
import { sha256 } from "../src/core/hash";
import {
  ROLES,
  type Mapping,
  type Role,
  type Workbook,
  type ExportReport,
} from "../src/core/types";
import { basename } from "node:path";

const [command, ...args] = process.argv.slice(2);
async function book(path: string) {
  return readWorkbook(new Uint8Array(await readFile(path)), basename(path));
}
try {
  if (command === "analyze" && args.length === 4) {
    const books = {} as Record<Role, Workbook>,
      maps = {} as Record<Role, Mapping>;
    for (let i = 0; i < ROLES.length; i++) {
      const role = ROLES[i];
      books[role] = await book(args[i]);
      maps[role] = guessMapping(books[role]);
    }
    const result = await analyze(books, maps);
    await writeFile(args[3], JSON.stringify(result, null, 2), { flag: "wx" });
    console.log(
      `${result.proposals.length} postes analysés. Colonnes détectées à vérifier dans ${args[3]}. Aucun prix écrit.`,
    );
  } else if (command === "export" && args.length === 2) {
    const session = await loadSession(new Uint8Array(await readFile(args[0])));
    const output = await exportWorkbook(session.books, session.analysis, session.decisions);
    await writeFile(args[1], output.bytes, { flag: "wx" });
    await writeFile(`${args[1]}.audit.json`, JSON.stringify(output.report, null, 2), {
      flag: "wx",
    });
    console.log(
      `${output.report.writes.length} prix écrits, ${output.report.preservedFormulas} formules conservées. Vérification réussie.`,
    );
  } else if (command === "verify" && args.length === 3) {
    const original = await book(args[0]),
      bytes = new Uint8Array(await readFile(args[1]));
    const report = JSON.parse(await readFile(args[2], "utf8")) as ExportReport;
    if (
      report.format !== "reprise-audit-v1" ||
      report.sources.target.hash !== original.hash ||
      report.outputHash !== (await sha256(bytes))
    )
      throw new Error("Le rapport ne correspond pas aux fichiers.");
    const verified = await verifyOutput(original, bytes, report.writes);
    console.log(JSON.stringify({ verified: true, ...verified }, null, 2));
  } else {
    console.log(
      "Reprise CLI\n\n  analyze ancien.xlsx offre.xlsx nouveau.xlsx analyse.json\n  export dossier.reprise resultat.xlsx\n  verify nouveau.xlsx resultat.xlsx rapport.json\n\nLes fichiers de sortie existants ne sont jamais écrasés.",
    );
    process.exitCode = command ? 1 : 0;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
