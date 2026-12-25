/**
 * Random merges whose answer is known. A base is drawn, then edits for A and for B that do not touch the
 * same things. The edits are replayed on the base for A, on the base for B, and one after the other for
 * the expected result. Then a few cells are changed on both sides on purpose: those are the conflicts.
 */
import { at, type Content, copy, insertAfter, type Look, type Model, type ModelSheet, moveAfter, type Ref, removeRows } from "./model.ts";
import { Random } from "./random.ts";

export interface Case {
  seed: number;
  base: Model;
  a: Model;
  b: Model;
  /** The merge, with the conflicting cells as they were in the base. */
  merged: Model;
  conflicts: { sheet: number; row: number; column: number }[];
  /** What was done, for the person who reads a failure. */
  log: string[];
}

const WORDS = "wall floor door window paint tile roof beam pipe cable lamp stair frame joint panel screw glue sand brick stone wood steel glass sealant primer".split(" ");
const LOOKS: Look[] = [{ bold: true }, { fill: "FFE699" }, { fill: "C6E0B4" }, { code: "0.00" }, { code: '#,##0.00\\ "EUR"' }, { border: true }, { bold: true, border: true }];
/** Column identities of the main sheet: reference, label, quantity, price, amount, note. */
const REFERENCE = 1, LABEL = 2, QUANTITY = 3, PRICE = 4, AMOUNT = 5, NOTE = 6, RUNNING = 7;

/** Formulas that a budget may hold, over the whole columns of the main sheet and its total. */
function questionsAbout(whole: (column: number) => Ref, total: Ref): ((random: Random) => (string | Ref)[])[] {
  const [label, quantity, price, amount, note, reference] = [LABEL, QUANTITY, PRICE, AMOUNT, NOTE, REFERENCE].map((c) => () => whole(c));
  const n = (r: Random) => String(r.int(1, 300)), k = (r: Random) => String(r.int(1, 6)), word = (r: Random) => r.pick(WORDS);
  return [
    (r) => ["SUMIF(", quantity(), `,">${n(r)}",`, amount(), ")"],
    (r) => ["SUMIFS(", amount(), ",", quantity(), `,">=${n(r)}",`, label(), `,"${word(r)}*")`],
    (r) => ["COUNTIF(", label(), `,"*${word(r)}*")`],
    (r) => ["COUNTIFS(", quantity(), `,"<${n(r)}",`, price(), `,">${n(r)}")`],
    (r) => ["IFERROR(AVERAGEIF(", quantity(), `,"<=${n(r)}",`, price(), "),0)"],
    () => ["COUNTA(", note(), ")&\"/\"&COUNT(", quantity(), ")"],
    () => ["COUNTBLANK(", note(), ")"],
    () => ["MAX(", price(), ")-MIN(", price(), ")"],
    () => ["AVERAGE(", quantity(), ",", price(), ")"],
    () => ["MEDIAN(", amount(), ")"],
    (r) => ["LARGE(", amount(), `,${k(r)})-SMALL(`, amount(), `,${k(r)})`],
    (r) => ["INDEX(", label(), ",MATCH(MAX(", quantity(), "),", quantity(), `,0))&" ${word(r)}"`],
    (r) => ["IFERROR(VLOOKUP(", { ...label(), toColumn: AMOUNT }, `,${k(r)},FALSE),"none")`],
    (r) => ["UPPER(LEFT(INDEX(", label(), `,${k(r)}),${k(r)}))&LEN(INDEX(`, label(), `,${k(r)}))`],
    (r) => ["MID(INDEX(", label(), `,${k(r)}),2,${k(r)})&RIGHT(INDEX(`, reference(), `,${k(r)}),2)`],
    (r) => ["SUBTOTAL(9,", amount(), `)*${k(r)}%`],
    (r) => ["ROUNDUP(", total, `/${n(r)},2)+ROUNDDOWN(`, total, `/${n(r)},1)`],
    (r) => ["MOD(INT(", total, `),${n(r)})-ABS(-${k(r)}^2)`],
    (r) => ["IF(", total, `>${r.int(1, 3)}000000,"high",IF(AND(`, total, `>0,NOT(FALSE)),"low","nothing"))`],
    (r) => ["DATE(2026,", `${r.int(1, 30)},${r.int(1, 60)})+YEAR(46000+${n(r)})*MONTH(46000+${n(r)})-DAY(46000+${n(r)})`],
    () => ["ROWS(", amount(), ")*COLUMNS(", { ...label(), toColumn: AMOUNT }, ")"],
    () => ["SUMPRODUCT((", quantity(), ">100)*", price(), ")"],
    (r) => ["TRIM(\"  a  b \")&REPT(\"-\",", `${k(r)})&IF(`, total, ">1,\"y\",\"n\")"],
    (r) => ["PRODUCT(1.01,", k(r), ",2)-SQRT(", n(r), ")+-2^2"],
    (r) => ["(", total, `=0)+("a"<"${word(r)}")+1/${n(r)}`],
    (r) => ["1/(", total, "-", total, `)+${n(r)}`],
  ];
}

export function makeCase(seed: number, size = 0): Case {
  const random = new Random(seed), log: string[] = [];
  let next = 1000;
  const fresh = () => next++;
  const label = () => `${random.pick(WORDS)} ${random.pick(WORDS)} ${random.int(1, 999)}`;
  const count = size || random.int(6, 40);

  const base: Model = { sheets: [], names: [] };
  const main: ModelSheet = { id: 1, name: random.pick(["Works", "Lot 1", "Devis d'été", "R1C1"]), rows: [], columns: [REFERENCE, LABEL, QUANTITY, PRICE, AMOUNT, NOTE], cells: new Map(), looks: new Map(), heights: new Map(), areas: [] };
  base.sheets.push(main);
  const running = random.chance(0.3);
  if (running) main.columns.push(RUNNING);
  const title = fresh(), head = fresh();
  main.rows.push(title, head);
  main.cells.set(at(title, REFERENCE), `Estimate ${random.int(1, 999)}`);
  ["Ref", "Label", "Quantity", "Price", "Amount", "Note", "Total so far"].forEach((t, i) => main.columns.includes(i + 1) && main.cells.set(at(head, i + 1), t));
  const same = (row: number, column: number): Ref => ({ sheet: main.id, row, column });
  const fill = (row: number, previous?: number) => {
    const cells: [number, Content][] = [
      [REFERENCE, `${random.int(1, 99)}.${row}`], [LABEL, label()], [QUANTITY, random.int(1, 500)], [PRICE, random.int(100, 99999) / 100],
      [AMOUNT, { formula: [same(row, QUANTITY), "*", same(row, PRICE)] }],
    ];
    if (random.chance(0.4)) cells.push([NOTE, random.chance(0.2) ? random.chance(0.5) : `see ${random.pick(WORDS)}`]);
    if (running) cells.push([RUNNING, previous === undefined ? { formula: [same(row, AMOUNT)] } : { formula: [same(previous, RUNNING), "+", same(row, AMOUNT)] }]);
    return cells;
  };
  const body: number[] = [];
  for (let i = 0; i < count; i++) {
    const row = fresh();
    main.rows.push(row);
    for (const [column, content] of fill(row, body.at(-1))) main.cells.set(at(row, column), content);
    body.push(row);
  }
  const blank = fresh(), total = fresh();
  main.rows.push(blank, total);
  const whole = (column: number): Ref => ({ sheet: main.id, row: body[0], column, toRow: body[body.length - 1], toColumn: column });
  main.cells.set(at(total, LABEL), "Total");
  main.cells.set(at(total, AMOUNT), { formula: ["SUM(", whole(AMOUNT), ")"] });
  main.cells.set(at(total, QUANTITY), { formula: ["COUNTIF(", whole(QUANTITY), ',">100")'] });
  for (let i = random.int(0, 6); i > 0; i--) main.looks.set(at(random.pick(body), random.pick([LABEL, QUANTITY, PRICE])), { ...random.pick(LOOKS) });
  if (random.chance(0.5)) main.heights.set(random.pick(body), 30);
  if (random.chance(0.5)) main.areas.push({ kind: "validation", first: [body[0], NOTE], last: [body[body.length - 1], NOTE], text: '"yes,no"' });
  if (random.chance(0.5)) main.areas.push({ kind: "format", first: [body[0], AMOUNT], last: [body[body.length - 1], AMOUNT], text: "1000" });
  if (random.chance(0.3)) main.areas.push({ kind: "merge", first: [title, REFERENCE], last: [title, LABEL], text: "" });
  if (random.chance(0.6)) base.names.push({ name: "Prices", ref: whole(PRICE) });
  if (random.chance(0.6)) {
    const summary: ModelSheet = { id: 2, name: random.pick(["Summary", "Bilan 2026"]), rows: [], columns: [1, 2], cells: new Map(), looks: new Map(), heights: new Map(), areas: [] };
    for (let i = random.int(1, 5); i > 0; i--) {
      const row = fresh(), target = random.pick(body);
      summary.rows.push(row);
      summary.cells.set(at(row, 1), `Line ${row}`);
      summary.cells.set(at(row, 2), { formula: [random.pick(["2*", "ROUND(1.5*", "MAX(0,"]), { sheet: 1, row: target, column: random.pick([AMOUNT, PRICE]), absolute: random.chance(0.3) }, "+0)"] });
    }
    for (const [key, c] of summary.cells) if (typeof c === "object" && String(c.formula[0]) === "2*") summary.cells.set(key, { formula: ["2*", c.formula[1]] });
    const row = fresh();
    summary.rows.push(row);
    summary.cells.set(at(row, 1), "All");
    summary.cells.set(at(row, 2), { formula: ["SUM(", whole(AMOUNT), ")+SUMPRODUCT(", whole(QUANTITY), ",", whole(PRICE), ")"] });
    const questions = questionsAbout(whole, { sheet: main.id, row: total, column: AMOUNT });
    for (let i = random.int(0, 8); i > 0; i--) {
      const row = fresh();
      summary.rows.push(row);
      summary.cells.set(at(row, 1), `Question ${row}`);
      summary.cells.set(at(row, 2), { formula: random.pick(questions)(random) });
    }
    base.sheets.push(summary);
  }

  // Edits. Each side works on its own rows, and between two places where the order changes there is
  // always a row that nobody touches, because the order of two additions at one spot is a convention.
  type Edit = (m: Model) => void;
  const edits: Record<"a" | "b", Edit[]> = { a: [], b: [] };
  const taken = new Set<number>(), busy = new Set<number>();
  const sheetOf = (m: Model) => m.sheets.find((s) => s.id === 1)!;
  /** Reserves a run of rows and the ones around it. Those that are to disappear must not have been edited. */
  const reserve = (length: number, removed = false): number[] | undefined => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const from = random.int(1, body.length - length - 1);
      const run = body.slice(from, from + length), around = body.slice(from - 1, from + length + 1);
      if (from < 1 || run.length < length || around.some((r) => busy.has(r)) || (removed && run.some((r) => taken.has(r)))) continue;
      around.forEach((r) => busy.add(r));
      if (removed) run.forEach((r) => taken.add(r));
      return run;
    }
    return undefined;
  };
  const steps = random.int(1, Math.max(3, Math.ceil(count / 6)));
  for (let i = 0; i < steps; i++) {
    const side = random.pick(["a", "b"] as const), list = edits[side];
    switch (random.pick(["value", "value", "value", "look", "insert", "insert", "remove", "move", "clear", "height", "formula"])) {
      case "value": {
        const row = random.pick(body), column = random.pick([LABEL, QUANTITY, PRICE, NOTE]);
        if (taken.has(row)) break;
        taken.add(row);
        const value: Content = column === LABEL ? label() : column === NOTE ? `checked ${random.int(1, 99)}` : random.int(1, 900);
        log.push(`${side}: row ${row} column ${column} = ${value}`);
        list.push((m) => sheetOf(m).cells.set(at(row, column), value));
        break;
      }
      case "clear": {
        const row = random.pick(body);
        if (taken.has(row) || !main.cells.has(at(row, NOTE))) break;
        taken.add(row);
        log.push(`${side}: clears the note of row ${row}`);
        list.push((m) => sheetOf(m).cells.delete(at(row, NOTE)));
        break;
      }
      case "formula": {
        const row = random.pick(body);
        if (taken.has(row) || running) break;
        taken.add(row);
        log.push(`${side}: row ${row} gets a discount`);
        list.push((m) => sheetOf(m).cells.set(at(row, AMOUNT), { formula: ["ROUND(", same(row, QUANTITY), "*", same(row, PRICE), "*0.9,2)"] }));
        break;
      }
      case "look": {
        const row = random.pick(body), column = random.pick([REFERENCE, LABEL, QUANTITY]), look = random.pick(LOOKS);
        if (taken.has(row)) break;
        taken.add(row);
        log.push(`${side}: row ${row} column ${column} looks ${JSON.stringify(look)}`);
        list.push((m) => sheetOf(m).looks.set(at(row, column), { ...sheetOf(m).looks.get(at(row, column)), ...look }));
        break;
      }
      case "height": {
        const row = random.pick(body);
        if (taken.has(row)) break;
        taken.add(row);
        log.push(`${side}: row ${row} is taller`);
        list.push((m) => sheetOf(m).heights.set(row, 45));
        break;
      }
      case "insert": {
        const run = reserve(1);
        if (!run) break;
        const rows = Array.from({ length: random.int(1, 3) }, fresh), contents = rows.map((r) => fill(r).filter(([c]) => c !== RUNNING));
        log.push(`${side}: inserts ${rows} after ${run[0]}`);
        list.push((m) => {
          const s = sheetOf(m);
          insertAfter(s.rows, run[0], rows);
          rows.forEach((r, k) => contents[k].forEach(([c, v]) => s.cells.set(at(r, c), typeof v === "object" ? { formula: v.formula.map((p) => (typeof p === "string" ? p : { ...p })) } : v)));
        });
        break;
      }
      case "remove": {
        const run = running ? undefined : reserve(random.int(1, 3), true);
        // A cell that another sheet reads alone would become an error: legitimate, but tested apart.
        if (!run || [...(base.sheets[1]?.cells.values() ?? [])].some((c) => typeof c === "object" && c.formula.some((p) => typeof p === "object" && p.toRow === undefined && run.includes(p.row)))) break;
        log.push(`${side}: removes ${run}`);
        list.push((m) => removeRows(m, sheetOf(m), run));
        break;
      }
      case "move": {
        const run = running ? undefined : reserve(random.int(1, 3)), target = run && reserve(1);
        if (!run || !target) break;
        log.push(`${side}: moves ${run} after ${target[0]}`);
        list.push((m) => moveAfter(sheetOf(m).rows, run, target[0]));
        break;
      }
    }
  }
  if (random.chance(0.15)) {
    const side = random.pick(["a", "b"] as const), name = `Renamed ${random.int(1, 9)}`;
    log.push(`${side}: renames the main sheet to ${name}`);
    edits[side].push((m) => (sheetOf(m).name = name));
  }
  if (random.chance(0.25)) {
    const side = random.pick(["a", "b"] as const), column = fresh(), after = random.pick([LABEL, QUANTITY, PRICE]);
    const values = body.filter((r) => !taken.has(r)).map((r) => [r, `${random.pick(WORDS)} ${r}`] as const);
    log.push(`${side}: inserts a column after ${after}`);
    edits[side].push((m) => {
      const s = sheetOf(m);
      insertAfter(s.columns, after, [column]);
      s.cells.set(at(head, column), "Origin");
      for (const [r, v] of values) if (s.rows.includes(r)) s.cells.set(at(r, column), v);
    });
  }
  if (random.chance(0.2)) {
    const side = random.pick(["a", "b"] as const), id = 9, row = fresh();
    log.push(`${side}: adds a sheet`);
    edits[side].push((m) => m.sheets.push({
      id, name: "Extra", rows: [row], columns: [1, 2], looks: new Map([[at(row, 1), { bold: true, fill: "DDEBF7" }]]), heights: new Map(), areas: [],
      cells: new Map<string, Content>([[at(row, 1), "Total of the works"], [at(row, 2), { formula: [{ sheet: 1, row: total, column: AMOUNT }, "*1.2"] }]]),
    }));
  }

  const a = copy(base), b = copy(base), merged = copy(base);
  for (const edit of edits.a) edit(a), edit(merged);
  for (const edit of edits.b) edit(b), edit(merged);

  // Conflicts: the same cell, two answers. The merge leaves the base there until someone chooses.
  const conflicts: Case["conflicts"] = [];
  for (let i = random.int(0, 2); i > 0; i--) {
    const row = random.pick(body), column = random.pick([LABEL, QUANTITY, PRICE]);
    if (taken.has(row)) continue;
    taken.add(row);
    conflicts.push({ sheet: 1, row, column });
    log.push(`both: row ${row} column ${column}`);
    sheetOf(a).cells.set(at(row, column), column === LABEL ? "said by A" : 1111 + i);
    sheetOf(b).cells.set(at(row, column), column === LABEL ? "said by B" : 2222 + i);
  }
  return { seed, base, a, b, merged, conflicts, log };
}
