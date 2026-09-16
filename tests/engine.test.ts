import { describe, expect, it } from "vitest";
import { makeWorkbook, oldItems, revisedItems, type Item } from "../scripts/fixtures";
import { readWorkbook, guessMapping } from "../src/core/workbook";
import { analyze } from "../src/core/analyze";
import { exportWorkbook, verifyOutput } from "../src/core/export";
import { openArchive, packArchive, LIMITS } from "../src/core/archive";
import { decimal, add, multiply, rounded } from "../src/core/decimal";
import { hungarian } from "../src/core/matching";
import { loadSession, saveSession } from "../src/core/session";
import { parseXml } from "../src/core/xml";
import {
  ROLES,
  type Analysis,
  type Decisions,
  type Role,
  type Workbook,
  type Mapping,
} from "../src/core/types";
async function setup(
  target = makeWorkbook(revisedItems),
  offer = makeWorkbook(oldItems, { priced: true }),
  base = makeWorkbook(oldItems),
) {
  const buffers = { base, offer, target },
    books = {} as Record<Role, Workbook>,
    mappings = {} as Record<Role, Mapping>;
  for (const role of ROLES) {
    books[role] = await readWorkbook(buffers[role], `${role}.xlsx`);
    mappings[role] = guessMapping(books[role]);
  }
  const analysis = await analyze(books, mappings);
  return { buffers, books, mappings, analysis };
}
const approve = (a: Analysis): Decisions =>
  Object.fromEntries(
    a.proposals.map((p) => [
      p.id,
      {
        fingerprint: p.fingerprint,
        mode: p.price !== undefined && p.status !== "blocked" ? "reuse" : "skip",
      },
    ]),
  );
describe("three-way matching", () => {
  it("finds 7 unchanged, 3 review, 2 new and 1 removed despite row movement", async () => {
    const { analysis: a } = await setup();
    expect(a.proposals.filter((p) => p.status === "ready")).toHaveLength(7);
    expect(a.proposals.filter((p) => p.status === "review")).toHaveLength(3);
    expect(a.proposals.filter((p) => p.status === "new")).toHaveLength(2);
    expect(a.removed.map((l) => l.code)).toEqual(["09.01"]);
    expect(a.proposals.find((p) => p.target.code === "03.01")?.price).toBe("325");
    expect(a.proposals.find((p) => p.target.code === "07.02")?.method).toBe("content");
  });
  it("does not copy a source price whose description was edited", async () => {
    const changed = oldItems.map((p, i) =>
      i === 0 ? { ...p, description: "Autre prestation" } : p,
    );
    const { analysis } = await setup(undefined, makeWorkbook(changed, { priced: true }));
    expect(analysis.proposals[0].price).toBeUndefined();
    expect(analysis.proposals[0].reasons.map((r) => r.code)).toContain("source-edited");
  });
  it("does not treat punctuation changes in technical dimensions as identical", async () => {
    const source = [{ ...oldItems[0], description: "Tube DN 20/25" }];
    const { analysis } = await setup(
      makeWorkbook([{ ...source[0], description: "Tube DN 20-25" }]),
      makeWorkbook(source, { priced: true }),
      makeWorkbook(source),
    );
    expect(analysis.proposals[0].status).toBe("review");
  });
  it("refuses automatic price reuse for indistinguishable duplicate source rows", async () => {
    const source = [oldItems[0], { ...oldItems[0], price: "900" }];
    const { analysis } = await setup(
      makeWorkbook([oldItems[0]]),
      makeWorkbook(source, { priced: true }),
      makeWorkbook(source),
    );
    expect(analysis.proposals.every((p) => p.price === undefined)).toBe(true);
  });
  it("flags calculated quantities even when cached values agree", async () => {
    const { analysis } = await setup(
      makeWorkbook(revisedItems, {
        mutate: (s) => s.replace('<c r="D8" s="3"><v>1</v>', '<c r="D8" s="3"><f>1</f><v>1</v>'),
      }),
    );
    expect(analysis.proposals[0].status).toBe("review");
  });
  it("requires review for unit change, numeric conflicts and duplicate identities", async () => {
    const items = [
      { ...oldItems[0], unit: "m²", price: "99" },
      { ...oldItems[1], code: "X", description: "Cloison 98/48" },
    ];
    const { analysis } = await setup(makeWorkbook(items, { priced: true }));
    expect(analysis.proposals[0].reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(["unit", "existing"]),
    );
    expect(analysis.proposals.every((p) => p.status !== "ready")).toBe(true);
  });
  it("solves an assignment where greedy selection loses", () => {
    expect(
      hungarian([
        [0.1, 0.2, 0.9],
        [0.15, 0.8, 0.9],
      ]),
    ).toEqual([1, 0]);
  });
  it("prevents assigning one source twice, and invalidates prior approvals after remapping", async () => {
    const { books, mappings, analysis } = await setup();
    await expect(
      analyze(books, mappings, {
        [analysis.proposals[0].id]: analysis.sourceLines[0].id,
        [analysis.proposals[1].id]: analysis.sourceLines[0].id,
      }),
    ).rejects.toThrow("deux fois");
    const changed = await analyze(books, mappings, { [analysis.proposals[0].id]: null });
    await expect(exportWorkbook(books, changed, approve(analysis))).rejects.toThrow("arbitré");
  });
  it("keeps shuffled unique rows correctly associated over 20 deterministic permutations", async () => {
    let seed = 71;
    for (let trial = 0; trial < 20; trial++) {
      const items = [...oldItems];
      for (let i = items.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const j = seed % (i + 1);
        [items[i], items[j]] = [items[j], items[i]];
      }
      const { analysis } = await setup(makeWorkbook(items));
      expect(
        analysis.proposals.every(
          (p) =>
            p.target.code === p.base?.code &&
            p.price === oldItems.find((l) => l.code === p.target.code)?.price,
        ),
      ).toBe(true);
    }
  });
});
describe("write restrictions and structural verification", () => {
  it.each([
    [
      "formula",
      (s: string) => s.replace('<c r="E8" s="2"></c>', '<c r="E8" s="2"><f>1+1</f><v>2</v></c>'),
    ],
    [
      "shared range",
      (s: string) => s.replace("<f>D8*E8</f>", '<f t="array" ref="E8:F8">D8*E8</f>'),
    ],
    ["hidden row", (s: string) => s.replace('<row r="8"', '<row r="8" hidden="1"')],
    ["hidden row true", (s: string) => s.replace('<row r="8"', '<row r="8" hidden="true"')],
    [
      "merged cell",
      (s: string) =>
        s.replace('<mergeCells count="1">', '<mergeCells count="2"><mergeCell ref="E8:F8"/>'),
    ],
    ["protected cell", (s: string) => s.replace('<c r="E8" s="2">', '<c r="E8" s="0">')],
  ])("blocks %s", async (_name, mutate) => {
    const { analysis } = await setup(makeWorkbook(revisedItems, { protected: true, mutate }));
    expect(analysis.proposals[0].status).toBe("blocked");
  });
  it("never reuses the cached value of a source formula", async () => {
    const { analysis } = await setup(
      undefined,
      makeWorkbook(oldItems, {
        priced: true,
        mutate: (s) => s.replace("<v>1250</v>", "<f>1200+50</f><v>1250</v>"),
      }),
    );
    expect(analysis.proposals[0].price).toBeUndefined();
    expect(analysis.proposals[0].status).toBe("review");
  });
  it("writes only prices, preserves styles and formulas, invalidates all caches", async () => {
    const { books, analysis } = await setup();
    const { bytes, report } = await exportWorkbook(books, analysis, approve(analysis));
    const out = await readWorkbook(bytes);
    expect(report.writes).toHaveLength(10);
    expect(report.skipped).toHaveLength(2);
    expect(report.preservedFormulas).toBe(13);
    expect(report.removedFormulaCaches).toBe(13);
    expect(out.sheets[0].cells.E10.value).toBe("325");
    expect(out.sheets[0].cells.F10.formula).toBe("D10*E10");
    expect(out.sheets[0].cells.F10.value).toBe("");
    expect(out.entries["xl/styles.xml"]).toEqual(books.target.entries["xl/styles.xml"]);
    for (const [from, to] of [
      ["<v>145</v>", "<v>146</v>"],
      ["D10*E10", "D10*E10+1"],
      ['r="E10" s="2"', 'r="E10" s="0"'],
    ]) {
      const corrupted = {
        ...out.entries,
        "xl/worksheets/sheet1.xml": new TextEncoder().encode(
          new TextDecoder().decode(out.entries["xl/worksheets/sheet1.xml"]).replace(from, to),
        ),
      };
      await expect(
        verifyOutput(books.target, packArchive(corrupted), report.writes),
      ).rejects.toThrow("Vérification");
    }
  });
  it("creates a missing price cell without changing row layout", async () => {
    const { books, analysis } = await setup(
      makeWorkbook(revisedItems, { mutate: (s) => s.replace('<c r="E8" s="2"></c>', "") }),
    );
    const { bytes } = await exportWorkbook(books, analysis, approve(analysis));
    expect((await readWorkbook(bytes)).sheets[0].cells.E8.value).toBe("1250");
  });
  it("keeps an existing value on skip and exports a zero price as a number", async () => {
    const { books, analysis } = await setup(
      makeWorkbook(
        revisedItems.map((p, i) => (i === 0 ? { ...p, price: "99" } : p)),
        { priced: true },
      ),
    );
    const d = approve(analysis);
    d[analysis.proposals[0].id] = { fingerprint: analysis.proposals[0].fingerprint, mode: "skip" };
    d[analysis.proposals[1].id] = {
      fingerprint: analysis.proposals[1].fingerprint,
      mode: "custom",
      value: "0",
    };
    const result = await exportWorkbook(books, analysis, d),
      again = await exportWorkbook(books, analysis, d);
    const out = await readWorkbook(result.bytes);
    expect(out.sheets[0].cells.E8.value).toBe("99");
    expect(out.sheets[0].cells.E9.value).toBe("0");
    expect(result.bytes).toEqual(again.bytes);
  });
  it("requires every line to be resolved and rejects Excel precision loss", async () => {
    const { books, analysis } = await setup();
    await expect(exportWorkbook(books, analysis, {})).rejects.toThrow("arbitré");
    const d = approve(analysis);
    d[analysis.proposals[0].id] = {
      fingerprint: analysis.proposals[0].fingerprint,
      mode: "custom",
      value: "1234567.123456789",
    };
    await expect(exportWorkbook(books, analysis, d)).rejects.toThrow("15 chiffres");
  });
});
describe("session and input boundaries", () => {
  it("restores source bytes and decisions, detects altered source bytes", async () => {
    const { buffers, analysis } = await setup();
    const decisions = approve(analysis);
    const archive = await saveSession(buffers, analysis, decisions),
      restored = await loadSession(archive);
    expect(restored.analysis.digest).toBe(analysis.digest);
    expect(restored.decisions).toEqual(decisions);
    const parts = openArchive(archive);
    parts["offer.xlsx"][100] ^= 1;
    await expect(loadSession(packArchive(parts))).rejects.toThrow("altéré");
  });
  it("rejects traversal, case collisions, declared bombs, CRC errors, DTD and active content", async () => {
    const encode = (s: string) => new TextEncoder().encode(s);
    expect(() => openArchive(packArchive({ "../escape": encode("no") }))).toThrow("Chemin");
    expect(() => openArchive(packArchive({ A: encode("x"), a: encode("x") }))).toThrow("Chemin");
    const bomb = packArchive({ x: encode("tiny") }),
      v = new DataView(bomb.buffer);
    let c = 0;
    while (v.getUint32(c, true) !== 0x02014b50) c++;
    v.setUint32(c + 24, LIMITS.part + 1, true);
    expect(() => openArchive(bomb)).toThrow("volumineuse");
    const bad = packArchive({ x: encode("crc") }),
      view = new DataView(bad.buffer);
    c = 0;
    while (view.getUint32(c, true) !== 0x02014b50) c++;
    view.setUint32(c + 16, 0, true);
    expect(() => openArchive(bad)).toThrow("corrompue");
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY e "test">]><x>&e;</x>')).toThrow("DTD");
    const x = openArchive(makeWorkbook(oldItems));
    x["xl/vbaProject.bin"] = encode("x");
    await expect(readWorkbook(packArchive(x))).rejects.toThrow("macros");
  });
  it("refuses overlapping mapped columns and excessive ranges", async () => {
    const { books, mappings } = await setup();
    await expect(
      analyze(books, { ...mappings, target: { ...mappings.target, price: "B" } }),
    ).rejects.toThrow("distinct");
    await expect(
      analyze(books, { ...mappings, target: { ...mappings.target, end: 99999 } }),
    ).rejects.toThrow("500");
  });
  it("enforces actual inflated sizes, not only ZIP declarations", () => {
    const bytes = packArchive({ x: new Uint8Array(500_000).fill(65) }),
      v = new DataView(bytes.buffer);
    let c = 0;
    while (v.getUint32(c, true) !== 0x02014b50) c++;
    v.setUint32(c + 24, 1, true);
    expect(() => openArchive(bytes)).toThrow("supérieure");
  });
  it("rejects malformed XML instead of silently recovering it", () => {
    expect(() => parseXml("<x a=unquoted/>")).toThrow();
  });
});
describe("exact decimal prices", () => {
  it("normalizes French numbers and preserves zero", () => {
    expect(decimal("1 250,50 €")).toBe("1250.5");
    expect(decimal("0,00")).toBe("0");
    expect(decimal("1.25E2")).toBe("125");
  });
  it("does not accumulate binary float error", () => {
    expect(add(["0.1", "0.2"])).toBe("0.3");
    expect(multiply("48.5", "145")).toBe("7032.5");
    expect(rounded("-1.005")).toBe("-1.01");
  });
  it.each(["=1+1", "Infinity", "1,234.5", "1e99"])("rejects %s", (v) =>
    expect(() => decimal(v)).toThrow(),
  );
});
export type FixtureItem = Item;
