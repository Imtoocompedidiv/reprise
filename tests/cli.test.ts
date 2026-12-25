/** The command line, and `git merge` itself with Reprise as its driver. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readPlain } from "./support/read.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url)), examples = fileURLToPath(new URL("../public/examples/", import.meta.url));
const [base, a, b] = ["fair-budget", "fair-budget-lise", "fair-budget-omar"].map((name) => join(examples, `${name}.xlsx`));
const folder = mkdtempSync(join(tmpdir(), "reprise-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const reprise = (...input: string[]) => spawnSync(process.execPath, [CLI, ...input], { encoding: "utf8" });
const valueOf = async (path: string, cell: string) => (await readPlain(new Uint8Array(readFileSync(path)))).sheets[0].cells[cell];

test("conflicts are listed, and the exit code tells whether some are left", async () => {
  const output = join(folder, "merged.xlsx"), open = reprise("-o", output, base, a, b);
  assert.equal(open.status, 1);
  assert.match(open.stderr, /conflict {2}Costs!row 12: removed by B, used by A/);
  assert.match(open.stderr, /conflict {2}Costs!D6: base "850", A "780", B "920"/);
  assert.equal(await valueOf(output, "D6"), 850);
  assert.equal(reprise("--take", "b", "-o", output, base, a, b).status, 0);
  assert.equal(await valueOf(output, "D6"), 920);
});

test("a file that is not a workbook is named", () => {
  const path = join(folder, "notes.xlsx");
  writeFileSync(path, "not a workbook");
  const { status, stderr } = reprise(base, path, b);
  assert.equal(status, 2);
  assert.match(stderr, /^notes\.xlsx: /);
});

test("git merge uses Reprise for workbooks", async () => {
  const repository = mkdtempSync(join(folder, "git-")), file = join(repository, "budget.xlsx");
  const git = (...input: string[]) => {
    const { status, stdout, stderr } = spawnSync("git", ["-C", repository, "-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...input], { encoding: "utf8" });
    return { status, text: stdout + stderr };
  };
  const commit = (from: string) => {
    copyFileSync(from, file);
    git("add", "-A");
    assert.equal(git("commit", "-m", "Change the budget").status, 0);
  };
  git("init", "-b", "main");
  writeFileSync(join(repository, ".gitattributes"), "*.xlsx merge=reprise\n");
  const driver = (options: string) => git("config", "merge.reprise.driver", `"${process.execPath}" "${CLI}" --git ${options} %O %A %B`.replaceAll("\\", "/"));
  driver("");
  commit(base);
  git("switch", "-c", "omar");
  commit(b);
  git("switch", "main");
  commit(a);

  const conflicted = git("merge", "omar");
  assert.equal(conflicted.status, 1);
  assert.match(conflicted.text, /CONFLICT .*budget\.xlsx/);
  assert.equal(await valueOf(file, "D6"), 850);
  git("merge", "--abort");

  driver("--take a");
  const settled = git("merge", "--no-edit", "omar");
  assert.equal(settled.status, 0, settled.text);
  assert.equal(await valueOf(file, "D6"), 780);
  assert.equal(await valueOf(file, "A19"), "Vegetarian dishes");
});
