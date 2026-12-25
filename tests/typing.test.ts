import assert from "node:assert/strict";
import { test } from "node:test";
import { asInFile } from "../src/page/typing.ts";

test("numbers are read as they are written in the language of the page", () => {
  const cases: [typed: string, french: string, english: string][] = [
    ["1234", "1234", "1234"], ["1 234,5", "1234.5", "1 234,5"], ["1,234.5", "1,234.5", "1234.5"], ["1,234", "1.234", "1234"], ["12,5", "12.5", "12,5"], ["0,005", "0.005", "0,005"],
    ["12.5", "12.5", "12.5"], ["-3,20 €", "-3.2", "-3,20 €"], ["$1,000,000", "$1,000,000", "1000000"], ["20 %", "0.2", "0.2"], ["5.5%", "0.055", "0.055"], ["250 %", "2.5", "2.5"],
    ["vrai", "true", "vrai"], ["=A1*2", "=A1*2", "=A1*2"], ["12 rue Haute", "12 rue Haute", "12 rue Haute"], ["1 2", "1 2", "1 2"], ["", "", ""], ["-", "-", "-"], [",", ",", ","],
  ];
  for (const [typed, french, english] of cases) assert.deepEqual([typed, asInFile(typed, "fr"), asInFile(typed, "en")], [typed, french, english]);
});
