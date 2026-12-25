/**
 * The same merges given to Reprise and to other tools: `node scripts/compare.ts 200`. The cases are those of
 * tests/support/cases.ts where the two sides never contradict each other, so the right answer is known and
 * nothing should be asked. Each tool either finds it, asks for help, or writes something else and says nothing.
 * The first wrong results of each are described, so that anyone can judge whether they are.
 *
 * Text tools get the main sheet as CSV, once with its formulas and once with the formula columns left out.
 * Needs `git`, `daff` (npm) and `xlgit` (PyPI) on the path. A tool that is missing is left out.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mergeWorkbooks, writeMerge } from "../src/engine/index.ts";
import { type Case, makeCase } from "../tests/support/cases.ts";
import { at, type Model, writeContent, writeModel } from "../tests/support/model.ts";
import { plainOf, readPlain } from "../tests/support/read.ts";

const wanted = Number(process.argv[2] ?? 200), first = Number(process.argv[3] ?? 1);
const folder = mkdtempSync(join(tmpdir(), "reprise-")), file = (name: string) => join(folder, name);
const OUTCOMES = { right: "right", order: "right but for the order of the rows", asks: "ask for help", wrong: "wrong" };
interface Outcome {
  is: keyof typeof OUTCOMES;
  why?: string;
}
const VERSIONS = ["base", "a", "b"] as const;

type Plain = Awaited<ReturnType<typeof readPlain>>;
/** Compares two workbooks by the names of their sheets and by their cells, with formulas as they are written. */
function judge(asked: boolean, got: Plain, wanted: Plain): Outcome {
  if (asked) return { is: "asks" };
  const list = ({ sheets }: Plain) => new Map(sheets.flatMap(({ name, cells }) => [[name, "a sheet"], ...Object.entries(cells).map(([at, value]) => [`${name}!${at}`, value])] as [string, unknown][]));
  const x = list(got), y = list(wanted), at = [...new Set([...y.keys(), ...x.keys()])].find((key) => x.get(key) !== y.get(key));
  return at === undefined ? { is: "right" } : { is: "wrong", why: `${at} is ${JSON.stringify(x.get(at)) ?? "missing"} instead of ${JSON.stringify(y.get(at)) ?? "nothing"}` };
}

function table(m: Model, formulas: boolean): string {
  const s = m.sheets.find((x) => x.id === 1)!;
  // The total row and the amounts are formulas: what is left is a plain table.
  const isFormula = (row: number, column: number) => typeof s.cells.get(at(row, column)) === "object";
  const columns = formulas ? s.columns : s.columns.filter((c) => !s.rows.some((r) => isFormula(r, c) && s.cells.get(at(r, 2)) !== "Total"));
  const rows = formulas ? s.rows : s.rows.filter((r) => !columns.some((c) => isFormula(r, c)));
  const field = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  return rows.map((r) => columns.map((c) => field(String(writeContent(m, s, s.cells.get(at(r, c)) ?? "")))).join(",") + "\n").join("");
}
const lines = (text: string) => text.replaceAll("\r", "").split("\n").map((line) => line.replace(/,+$/, "")).join("\n").trimEnd();

const asText = (formulas: boolean, run: () => { text: string; asked: boolean }) => (c: Case): Outcome => {
  for (const version of VERSIONS) writeFileSync(file(`${version}.csv`), table(c[version], formulas));
  const { text, asked } = run(), got = lines(text), wanted = lines(table(c.merged, formulas));
  if (asked || got === wanted) return { is: asked ? "asks" : "right" };
  const [x, y] = [got.split("\n"), wanted.split("\n")], i = y.findIndex((line, k) => line !== x[k]);
  if (isDeepStrictEqual([...x].sort(), [...y].sort())) return { is: "order" };
  return { is: "wrong", why: `line ${i + 1} is ${x[i] ?? "missing"} instead of ${y[i] ?? "nothing"}` };
};
const gitMerge = () => {
  const { stdout, status } = spawnSync("git", ["merge-file", "-p", file("a.csv"), file("base.csv"), file("b.csv")], { encoding: "utf8" });
  return { text: stdout, asked: status !== 0 };
};
const daff = () => {
  const { status } = spawnSync("daff", ["merge", "--output", file("out.csv"), file("base.csv"), file("a.csv"), file("b.csv")], { encoding: "utf8" });
  // An empty cell of an added line is written NULL.
  const text = readFileSync(file("out.csv"), "utf8").replace(/(?<=^|,)NULL(?=,|\r?$)/gm, "");
  return { text, asked: status !== 0 || text.includes("(((") };
};

const tools: [name: string, needs: string | undefined, run: (c: Case) => Promise<Outcome> | Outcome][] = [
  ["Reprise, workbook", undefined, async (c) => {
    const [base, a, b] = await Promise.all(VERSIONS.map(async (name) => ({ name, bytes: await writeModel(c[name]) })));
    const merge = await mergeWorkbooks(base, a, b), written = await readPlain((await writeMerge(merge)).bytes);
    return judge(merge.pending.length > 0, written, plainOf(c.merged));
  }],
  ["xlgit, workbook", "xlgit", async (c) => {
    for (const version of VERSIONS) writeFileSync(file(`${version}.xlsx`), await writeModel(c[version]));
    copyFileSync(file("a.xlsx"), file("out.xlsx"));
    const { status } = spawnSync("xlgit", ["merge", file("base.xlsx"), file("out.xlsx"), file("b.xlsx"), "out.xlsx"], { encoding: "utf8" });
    const written = await readPlain(new Uint8Array(readFileSync(file("out.xlsx"))));
    return judge(status !== 0, written, plainOf(c.merged));
  }],
  ["git merge-file, CSV with formulas", "git", asText(true, gitMerge)],
  ["git merge-file, CSV without formulas", "git", asText(false, gitMerge)],
  ["daff, CSV with formulas", "daff", asText(true, daff)],
  ["daff, CSV without formulas", "daff", asText(false, daff)],
];
const missing = ["git", "daff", "xlgit"].filter((name) => {
  const { error, stdout, stderr } = spawnSync(name, [name === "daff" ? "version" : "--version"], { encoding: "utf8" });
  console.log(`${name}: ${error ? "not found" : (stdout || stderr).trim().split("\n")[0]}`);
  return error;
});
const present = tools.filter(([, needs]) => !needs || !missing.includes(needs));

/** Whether a side added, removed or moved rows or columns. */
const reshapes = (c: Case, side: string) => c.log.some((line) => new RegExp(`^${side}: (inserts|removes|moves)`).test(line));
const groups = ["no side adds, removes or moves lines", "one side does", "both do"];
const count = new Map<string, number>(), cases = [0, 0, 0], examples = new Map<string, string[]>();
let seed = first;
for (let done = 0; done < wanted; seed++) {
  const c = makeCase(seed);
  if (c.conflicts.length || !["a", "b"].every((side) => c.log.some((line) => line.startsWith(`${side}:`)))) continue;
  done++;
  const group = +reshapes(c, "a") + +reshapes(c, "b");
  cases[group]++;
  for (const [name, , run] of present) {
    const { is, why } = await run(c), key = `${name}|${group}|${is}`;
    count.set(key, (count.get(key) ?? 0) + 1);
    if (why) examples.set(name, [...(examples.get(name) ?? []), `seed ${seed}, ${why}`]);
  }
}
rmSync(folder, { recursive: true });
console.log(`${wanted} merges, seeds ${first} to ${seed - 1}, no real conflict in any`);
groups.forEach((title, group) => {
  console.log(`\n${title}: ${cases[group]} merges`);
  for (const [name] of present) console.log(`  ${name}: ${Object.entries(OUTCOMES).flatMap(([is, words]) => (count.get(`${name}|${group}|${is}`) ? [`${count.get(`${name}|${group}|${is}`)} ${words}`] : [])).join(", ")}`);
});
for (const [name, list] of examples) console.log(`\n${name}, wrong results:\n  ${list.slice(0, 8).join("\n  ")}`);
