/** Number formats against what Excel displays (tests/support/formats.json, made by scripts/formats.py). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatValue } from "../src/engine/format.ts";

const { values, formats } = JSON.parse(readFileSync(new URL("support/formats.json", import.meta.url), "utf8")) as { values: number[]; formats: [string, string[]][] };
const words = { locale: "fr-FR", decimal: ",", group: " ", yes: "VRAI", no: "FAUX" };

test("numbers and dates are displayed as Excel does", () => {
  const wrong: string[] = [];
  let count = 0;
  for (const [code, texts] of formats)
    values.forEach((value, i) => {
      // A negative date is a row of # in Excel, where the page shows the number. "##0.0E+0" shows 0 as 000.0E+0 there.
      if (/^#+$/.test(texts[i]) || (code === "##0.0E+0" && !value)) return;
      count++;
      const text = formatValue(value, code, words, false).replace(/[\u00a0\u202f]/g, " ").trim();
      // "*" fills the width of the cell.
      const expected = texts[i].replace(/ {9,}/, "").trim();
      if (text !== expected) wrong.push(`${value} as ${code}: "${text}" instead of "${expected}"`);
    });
  assert.equal(wrong.length, 0, `${wrong.length} of ${count}\n${wrong.join("\n")}`);
});
