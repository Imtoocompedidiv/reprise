import type { Choice } from "../engine/merge.ts";
import { ask, Refused } from "./client.ts";
import { byId, element, sideOf } from "./dom.ts";
import { cellFacts, questionOf } from "./facts.ts";
import { Files } from "./files.ts";
import { Grid } from "./grid.ts";
import { Inspector } from "./inspector.ts";
import { showRules, showSaved } from "./panels.ts";
import type { ConflictView, FileGiven, Inspection, Locale, Overview } from "./protocol.ts";
import { Strip } from "./strip.ts";
import { asInFile } from "./typing.ts";
import { WORDS } from "./words.ts";

const EXAMPLES = {
  fair: { fr: ["budget-fete", "budget-fete-lise", "budget-fete-omar"], en: ["fair-budget", "fair-budget-lise", "fair-budget-omar"] },
  tender: { fr: ["DPGF_initial", "DPGF_chiffre", "DPGF_revise"], en: ["DPGF_initial", "DPGF_chiffre", "DPGF_revise"] },
} as const;
type Example = keyof typeof EXAMPLES;
type Trio = [FileGiven, FileGiven, FileGiven];

let locale: Locale = "en", words = WORDS.en;
let overview: Overview | undefined, sheet = 0, cell: Inspection | undefined;
/** Conflict in front of the reader, when it was reached by its own way: some are in no cell. */
let focus: string | undefined;
let example: Example | undefined;
/** Everything that was chosen, to go back and forth. */
let history: { id: string; before: Choice | undefined; after: Choice | undefined }[] = [], done = 0;
const choices = new Map<string, Choice>();

const inspector = new Inspector({ choose, go: goToConflict, leave: () => grid.box.focus() });
const grid = new Grid(byId("grid"), {
  cells: (lines, columns) => ask("cells", sheet, lines, columns, locale, byId("formulas").querySelector("input")!.checked),
  selected: (line, column) => void inspect(line, column),
  key,
  scrolled: () => strip.draw(),
});
const strip = new Strip(grid);
const files = new Files(async (trio) => {
  const problem = await open(trio);
  if (!problem) setExample(undefined);
  return problem;
});

// Opening -------------------------------------------------------------------------------------------

/** Merges three workbooks and shows the result. Returns what went wrong, in words. */
async function open(trio: Trio): Promise<string | undefined> {
  try {
    overview = await ask("open", trio);
  } catch (problem) {
    return explain(problem);
  }
  history = [];
  done = 0;
  choices.clear();
  focus = undefined;
  grid.reset();
  notice();
  const first = pending()[0];
  sheet = overview.sheets.find((s) => s.hasCells)?.number ?? overview.sheets[0].number;
  await refresh();
  if (first) await goTo(first);
  // The letters work at once, unless the reader is already somewhere else.
  if (document.activeElement === document.body) grid.box.focus({ preventScroll: true });
  return undefined;
}
function explain(problem: unknown): string {
  const code = problem instanceof Refused ? problem.code : "unexpected", file = problem instanceof Refused ? problem.file : undefined;
  if (!(problem instanceof Refused)) console.error(problem);
  return `${file ? `${file} ` : ""}${words.errors[code]}`;
}
async function openExample(name: Example) {
  setExample(name);
  notice(words.loading, "busy");
  try {
    const trio = await Promise.all(EXAMPLES[name][locale].map(async (file) => {
      const response = await fetch(`${import.meta.env.BASE_URL}examples/${file}.xlsx`);
      if (!response.ok) throw new Error(`${response.status} for ${file}`);
      return { name: `${file}.xlsx`, bytes: new Uint8Array(await response.arrayBuffer()) };
    }));
    // Another example may have been asked for while this one was on its way.
    if (example !== name) return;
    const problem = await open(trio as Trio);
    if (problem) notice(problem);
  } catch (problem) {
    console.error(problem);
    notice(words.offline);
  }
}
function setExample(name: Example | undefined) {
  example = name;
  // The address can be passed on.
  window.history.replaceState(null, "", name === "tender" ? "#tender" : location.pathname + location.search);
  drawWelcome();
}
/** Says something in place of the grid. */
function notice(text = "", kind = "") {
  const box = byId("notice");
  box.hidden = !text;
  box.className = kind;
  box.replaceChildren(element("p", "", text));
}

// Choosing ------------------------------------------------------------------------------------------

const pending = () => overview!.conflicts.filter((c) => c.choice === undefined);

function choose(id: string, choice: Choice | undefined) {
  const after = typeof choice === "object" ? { text: asInFile(choice.text, locale) } : choice, before = choices.get(id);
  history = [...history.slice(0, done), { id, before, after }];
  done++;
  void decide(id, after);
}
async function decide(id: string, choice: Choice | undefined) {
  if (choice === undefined) choices.delete(id);
  else choices.set(id, choice);
  overview = await ask("choose", id, choice);
  // The sheet may be the one that was just let go.
  if (!overview.sheets.some((s) => s.number === sheet)) sheet = overview.sheets[0].number;
  await refresh();
  say(words.left(pending().length));
}
function undo(step: 1 | -1) {
  const change = history[step < 0 ? done - 1 : done];
  if (!change) return;
  done += step;
  void decide(change.id, step < 0 ? change.before : change.after).then(() => goToChoice(change.id));
}

// Moving --------------------------------------------------------------------------------------------

async function goTo(c: ConflictView) {
  if (c.sheet >= 0 && c.sheet !== sheet && overview!.sheets.some((s) => s.number === c.sheet)) await show(c.sheet);
  focus = c.id;
  if (c.at) grid.select(...c.at, "center");
  else await inspect(grid.line, grid.column);
  say(`${questionOf(c, words)}. ${words.left(pending().length)}`);
}
function goToConflict(step: 1 | -1) {
  const all = overview!.conflicts;
  if (!pending().length) return say(words.left(0));
  const place = (n: number) => overview!.sheets.findIndex((s) => s.number === n);
  const here = [place(sheet), grid.line, grid.column], current = all.findIndex((c) => c.id === shown()?.id);
  const after = (c: ConflictView, i: number) => {
    if (current >= 0) return i > current;
    const there = [place(c.sheet), ...(c.at ?? [-1, -1])], k = there.findIndex((x, j) => x !== here[j]);
    return k >= 0 && there[k] > here[k];
  };
  const before = (c: ConflictView, i: number) => (current >= 0 ? i < current : !after(c, i));
  const [ahead, rest] = step > 0 ? [after, before] : [before, after];
  const candidates = all.map((c, i) => ({ c, i })).filter(({ c }) => c.choice === undefined);
  const list = candidates.filter(({ c, i }) => ahead(c, i)), around = list.length ? list : candidates.filter(({ c, i }) => rest(c, i));
  const target = step > 0 ? around[0] : around.at(-1);
  if (target) void goTo(target.c);
}
/** Goes to the place of a choice that was just undone or made again. */
async function goToChoice(id: string) {
  const conflict = overview!.conflicts.find((c) => c.id === id);
  if (conflict) return goTo(conflict);
  // The identifier of a cell says its sheet, its row and its column.
  const [number, row, column] = id.split(":").slice(1).map(Number);
  if (number !== sheet) await show(number);
  grid.select(grid.view!.rows.item.indexOf(row), grid.view!.columns.item.indexOf(column), "center");
}
/** Goes to the next place that either side changed, in this sheet or in the ones after it. */
async function goToChange(step: 1 | -1) {
  const { sheets } = overview!;
  let line = grid.changeFrom(grid.line, step);
  for (let i = sheets.findIndex((s) => s.number === sheet) + step; line < 0 && sheets[i]; i += step) {
    if (!sheets[i].tone) continue;
    await show(sheets[i].number);
    line = grid.changeFrom(step > 0 ? -1 : grid.view!.rows.item.length, step);
  }
  if (line < 0) return;
  const cells = await ask("cells", sheet, [line, line + 1], [0, grid.view!.columns.item.length], locale, false);
  grid.select(line, cells.find((c) => c.who || c.whoFormat)?.column ?? 0, "center");
}
function goToGap() {
  const { gaps } = overview!, next = gaps.findIndex((g) => g.sheet === sheet && (g.at[0] > grid.line || (g.at[0] === grid.line && g.at[1] > grid.column)));
  const gap = gaps[Math.max(0, next)];
  void (gap.sheet === sheet ? Promise.resolve() : show(gap.sheet)).then(() => grid.select(...gap.at, "center"));
  grid.box.focus();
}
function key(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey) return false;
  const back = event.shiftKey ? -1 : 1, now = shown();
  const side = { a: "a", b: "b", "0": "o" }[event.key.toLowerCase()] as "a" | "b" | "o" | undefined;
  if (side) {
    const id = now?.id ?? cell?.id;
    if (id && (now || cell?.told.some((t) => t.address))) choose(id, side);
  } else if (event.key.toLowerCase() === "n") goToConflict(back);
  else if (event.key.toLowerCase() === "c") void goToChange(back);
  else if (event.key === "Enter" || event.key === "F2") return inspector.edit();
  else return false;
  return true;
}
addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.target instanceof HTMLInputElement || document.querySelector("dialog[open]")) return;
  const letter = event.key.toLowerCase();
  if (letter !== "z" && letter !== "y") return;
  event.preventDefault();
  undo(letter === "y" || event.shiftKey ? 1 : -1);
});

// The band goes with the grid: the same letters work from its buttons.
byId("inspector").addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement || !/^[a-z0]$/i.test(event.key)) return;
  if (key(event)) event.preventDefault();
});
addEventListener("hashchange", () => {
  const wanted = location.hash === "#tender" ? "tender" : "fair";
  if (wanted !== example) void openExample(wanted);
});

// Drawing -------------------------------------------------------------------------------------------

/** Conflict that the band shows: the one that was reached, or else one of the selected cell. */
function shown(): ConflictView | undefined {
  const { conflicts } = overview!, mine = conflicts.filter((c) => cell?.conflicts.includes(c.id));
  return conflicts.find((c) => c.id === focus) ?? mine.find((c) => c.choice === undefined) ?? mine[0];
}
async function show(number: number) {
  sheet = number;
  focus = undefined;
  const view = await ask("sheet", number);
  if (sheet !== number) return;
  grid.show(view);
  strip.draw();
  drawTabs();
}
async function refresh() {
  const kept = focus;
  await show(sheet);
  focus = kept;
  drawAround();
}
let asked = 0;
async function inspect(line: number, column: number) {
  const mine = ++asked, answer = await ask("inspect", sheet, line, column, locale);
  if (mine !== asked) return;
  cell = answer;
  // Moving away from the cell of a conflict leaves the conflict.
  const at = overview!.conflicts.find((c) => c.id === focus)?.at;
  if (at && (at[0] !== line || at[1] !== column)) focus = undefined;
  drawInspector();
}
function drawInspector() {
  const { conflicts } = overview!, conflict = shown();
  inspector.show({ cell, conflict, rank: conflicts.findIndex((c) => c.id === conflict?.id) + 1, total: conflicts.length, left: pending().length }, words);
  if (!cell) return;
  const { address, told, result, names } = cell;
  grid.announce([address || `${words.base} ${told[0].address}`, result.value ?? (result.text || words.empty), ...names, ...cellFacts(cell, conflict, words)].join(". "));
}
function drawTabs() {
  byId("tabs").replaceChildren(...overview!.sheets.map(({ number, name, tone }) => {
    const tab = element("button", "tab", name), waiting = pending().some((c) => c.sheet === number);
    if (tone || waiting) tab.append(element("i", `stitch ${waiting ? "open" : sideOf(tone)}`));
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(number === sheet));
    tab.tabIndex = number === sheet ? 0 : -1;
    tab.addEventListener("click", () => void show(number));
    return tab;
  }));
}
byId("tabs").addEventListener("keydown", (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key], { sheets } = overview!;
  if (!step) return;
  const next = sheets[(sheets.findIndex((s) => s.number === sheet) + step + sheets.length) % sheets.length];
  void show(next.number).then(() => byId("tabs").querySelector<HTMLElement>("[aria-selected=true]")!.focus());
});
/** Everything around the grid that depends on the merge. */
function drawAround() {
  const { names, counts, gaps } = overview!;
  byId("versions").querySelectorAll("dd").forEach((dd, i) => dd.replaceChildren(element("span", "file", names[i]), element("span", "sum", i ? words.counts(counts[i - 1]) : words.sideRole.base)));
  byId<HTMLButtonElement>("undo").disabled = !done;
  byId<HTMLButtonElement>("redo").disabled = done === history.length;
  byId<HTMLButtonElement>("download").disabled = false;
  const button = byId("gaps");
  button.hidden = !gaps.length;
  button.textContent = words.gaps(gaps.length);
  drawTabs();
}
function drawWelcome() {
  byId("welcome").classList.toggle("own", !example);
  byId("story").textContent = example ? words[`${example}Story`] : "";
  for (const button of byId("welcome").querySelectorAll<HTMLButtonElement>("button[value]")) button.setAttribute("aria-pressed", String(button.value === example));
}
function say(text: string) {
  byId("live").textContent = text;
}

// The rest of the page ------------------------------------------------------------------------------

function speak(to: Locale) {
  locale = to;
  words = WORDS[to];
  document.documentElement.lang = to;
  document.title = words.title;
  for (const e of document.querySelectorAll<HTMLElement>("[data-text]")) e.textContent = words[e.dataset.text as "title"];
  for (const e of document.querySelectorAll<HTMLElement>("[data-label]")) {
    e.setAttribute("aria-label", words[e.dataset.label as "title"]);
    if (e.matches("button")) e.title = words[e.dataset.label as "title"];
  }
  for (const button of byId("languages").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.value === to));
  grid.speak(words);
  files.speak(words);
  drawWelcome();
}
async function download() {
  notice(words.saving, "busy");
  try {
    const saved = await ask("save"), [base, a] = overview!.names;
    const name = `${base.replace(/\.\w+$/, "")}-${words.mergedSuffix}${/\.\w+$/.exec(a)?.[0] ?? ".xlsx"}`;
    const link = element("a"), url = URL.createObjectURL(new Blob([saved.bytes as BlobPart]));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    notice();
    showSaved(name, saved, pending().length, words);
  } catch (problem) {
    notice(explain(problem));
  }
}

byId("undo").addEventListener("click", () => undo(-1));
byId("redo").addEventListener("click", () => undo(1));
byId("download").addEventListener("click", () => void download());
byId("help").addEventListener("click", () => showRules(words));
byId("own").addEventListener("click", () => files.show());
byId("gaps").addEventListener("click", goToGap);
byId("formulas").addEventListener("change", () => void refresh());
for (const button of byId("welcome").querySelectorAll<HTMLButtonElement>("button[value]")) button.addEventListener("click", () => void openExample(button.value as Example));
for (const button of byId("languages").querySelectorAll("button")) button.addEventListener("click", () => {
  speak(button.value as Locale);
  localStorage.setItem("language", locale);
  // The example speaks the language of the page, unless work has begun on it.
  if (example === "fair" && !history.length) void openExample(example);
  else if (overview) void refresh();
});

speak((localStorage.getItem("language") ?? navigator.language).startsWith("fr") ? "fr" : "en");
void openExample(location.hash === "#tender" ? "tender" : "fair");
