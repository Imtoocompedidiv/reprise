/**
 * The built page in real browsers, driven as a person would.
 *
 *     npm run build && node tests/page.ts chromium firefox webkit
 *
 * CHROMIUM may give the path of a browser that is already installed. SHOTS=folder keeps pictures of the states.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { preview } from "vite";
import { mergeWorkbooks } from "../src/engine/index.ts";
import { readPlain } from "./support/read.ts";
import { largeCase } from "./support/large.ts";

const PORT = 5232, SITE = `http://localhost:${PORT}/reprise/`;
const example = (name: string) => fileURLToPath(new URL(`../public/examples/${name}.xlsx`, import.meta.url));
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const names = process.argv.slice(2) as ("chromium" | "firefox" | "webkit")[];
const WIDE = { width: 1440, height: 900 }, NARROW = { width: 390, height: 844 };

let server: Awaited<ReturnType<typeof preview>>;
before(async () => {
  server = await preview({ root: fileURLToPath(new URL("..", import.meta.url)), preview: { port: PORT, strictPort: true }, logLevel: "error" });
});
after(async () => {
  await server.close();
});

/** What the grid shows at an address: the rows and columns are found by their headers, as a reader does. */
const cell = (page: Page, address: string) =>
  page.evaluate((at) => {
    const [, column, row] = /^([A-Z]+)(\d+)$/.exec(at)!;
    const middle = (selector: string, text: string) => {
      const header = [...document.querySelectorAll(selector)].find((e) => e.querySelector("span")!.textContent === text)?.getBoundingClientRect();
      return header && { x: header.x + header.width / 2, y: header.y + header.height / 2 };
    };
    const x = middle(".head", column)?.x, y = middle(".side", row)?.y;
    if (x === undefined || y === undefined) return `${at} is not in view`;
    return [...document.querySelectorAll<HTMLElement>(".cell")].find((e) => {
      const box = e.getBoundingClientRect();
      return box.left <= x && x < box.right && box.top <= y && y < box.bottom;
    })?.innerText.replace(/[\u00a0\u202f]/g, " ").replace(/\n/g, " | ") ?? "";
  }, address);
const text = (page: Page, selector: string) => page.locator(selector).innerText();
const until = (page: Page, selector: string, wanted: string) => page.locator(selector, { hasText: wanted }).first().waitFor();
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};
/** Waits for the grid to show a text at an address. */
async function shows(page: Page, address: string, wanted: string) {
  for (let k = 0; k < 100; k++) {
    if ((await cell(page, address)) === wanted) return;
    await page.waitForTimeout(100);
  }
  assert.equal(await cell(page, address), wanted, address);
}

for (const name of names) {
  let browser: Browser;
  before(async () => {
    browser = await playwright[name].launch(name === "chromium" && process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  });
  after(() => browser.close());

  /** Opens the page and follows what it says and what it asks for. */
  async function open(locale: string, viewport = WIDE, hash = "") {
    const context = await browser.newContext({ locale, viewport, acceptDownloads: true }), page = await context.newPage(), problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(String(e.stack)));
    page.on("request", (r) => /^(blob|data):/.test(r.url()) || r.url().startsWith(SITE) || problems.push(`request to ${r.url()}`));
    page.on("request", (r) => r.method() === "GET" || problems.push(`${r.method()} ${r.url()}`));
    await page.goto(SITE + hash);
    await page.locator(".cell").first().waitFor();
    const close = async () => {
      assert.deepEqual(problems, []);
      await context.close();
    };
    return { page, close, problems };
  }
  const shoot = async (page: Page, state: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${state}.png` });
  };
  const inspect = async (page: Page, state: string) => {
    await page.evaluate(axe);
    const found = await page.evaluate(async () => {
      const { violations } = await (globalThis as unknown as { axe: { run(o: object): Promise<{ violations: { id: string; nodes: { html: string; failureSummary?: string }[] }[] }> } }).axe.run({
        runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      });
      return violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.html.slice(0, 160)} ${n.failureSummary}`).join("\n")}`);
    });
    assert.deepEqual(found, [], state);
  };

  test(`${name}: the example is merged at once, and settled with the keyboard alone`, async () => {
    const { page, close } = await open("fr-FR");
    await until(page, "#where", "2 conflits à trancher");
    assert.equal(await page.title(), "Reprise\u00a0: fusion à trois voies pour tableurs");
    await shows(page, "D6", "780,00 € | 920,00 €");
    await shows(page, "D5", "600,00 €");
    await shows(page, "A10", "Sécurité et hygiène");
    await shoot(page, "first-visit");
    await until(page, "#facts .name", "Sonorisation, Prix unitaire");
    // The keys work at once.
    await press(page, "n");
    await until(page, "#facts", "B a supprimé cette ligne, A l’a changée");
    await press(page, "b");
    await until(page, "#where", "1 conflit à trancher");
    await shows(page, "A12", "Secouristes");
    assert.equal(await page.locator("del", { hasText: "Toilettes sèches" }).count(), 1);
    await press(page, "n");
    await until(page, "#facts", "A et B ont écrit chacun autre chose ici");
    await press(page, "Enter");
    await page.keyboard.type("905,5");
    await press(page, "Enter");
    await until(page, "#where", "2 conflits tranchés");
    await shows(page, "D6", "905,50 €");
    // The amount of the row and its subtotal follow.
    await shows(page, "E6", "905,50 €");
    await shows(page, "E9", "1 905,50 €");
    await shoot(page, "settled");
    await press(page, "Control+z", "Control+z");
    await until(page, "#where", "2 conflits à trancher");
    await shows(page, "A12", "Toilettes sèches");
    await press(page, "Control+y");
    await until(page, "#where", "1 conflit à trancher");
    await shows(page, "A12", "Secouristes");
    await close();
  });

  test(`${name}: the downloaded workbook holds what the grid shows`, async () => {
    const { page, close } = await open("en-GB");
    await until(page, "#where", "2 conflicts left");
    await page.locator(".box.b").click();
    await until(page, "#where", "1 conflict left");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.key), "b");
    // From a button of the band too.
    await press(page, "n");
    await until(page, "#facts .name", "Dry toilets");
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
    assert.equal(download.suggestedFilename(), "fair-budget-merged.xlsx");
    const [costs, income, result] = (await readPlain(new Uint8Array(readFileSync(await download.path())))).sheets;
    assert.deepEqual([costs.cells.D6, costs.cells.C12, costs.cells.A19, costs.cells.E15], [920, 6, "Vegetarian dishes", "=SUM(E11:E14)"]);
    assert.deepEqual([costs.name, income.name, result.name], ["Costs", "Income", "Result"]);
    await until(page, "#saved", "1 conflict left. A cell in conflict holds what the base had");
    await shoot(page, "saved");
    await inspect(page, "saved");
    await close();
  });

  test(`${name}: three files of one's own, chosen or dropped`, async () => {
    const { page, close } = await open("en-GB");
    await page.locator("#own").click();
    await page.locator("#files .main").click();
    await until(page, "#files", "Three .xlsx or .xlsm files are needed.");
    const choose = (slot: number, path: string) => page.locator(`[data-slot="${slot}"] input`).setInputFiles(path);
    await choose(0, example("DPGF_initial"));
    await choose(1, example("DPGF_chiffre"));
    await choose(2, fileURLToPath(import.meta.url));
    await page.locator("#files .main").click();
    await until(page, "#files", "page.ts is not an .xlsx file.");
    await shoot(page, "refused");
    await inspect(page, "refused");
    await choose(2, example("DPGF_revise"));
    await page.locator("#files .main").click();
    await until(page, "#versions", "DPGF_revise.xlsx");
    await until(page, "#where", "1 conflict left");
    assert.equal(await page.locator("#files").isVisible(), false);
    assert.equal(await page.locator("#intro").isVisible(), false);

    // Dropped together, in any order: the dates say which one is the base.
    const files = ["fair-budget-omar", "fair-budget", "fair-budget-lise"].map((file, i) => ({ file: `${file}.xlsx`, time: [3e12, 1e12, 2e12][i], bytes: readFileSync(example(file)).toString("base64") }));
    await page.evaluate((list) => {
      const data = new DataTransfer();
      for (const { file, time, bytes } of list) data.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], file, { lastModified: time }));
      document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    }, files);
    assert.deepEqual(await page.locator("#files .file").allInnerTexts(), ["fair-budget.xlsx", "fair-budget-lise.xlsx", "fair-budget-omar.xlsx"]);
    await page.locator("#files .main").click();
    await until(page, "#versions", "fair-budget-omar.xlsx");
    await until(page, "#where", "2 conflicts left");
    await close();
  });

  test(`${name}: the revised tender is one click away, and at its own address`, async () => {
    const { page, close } = await open("fr-FR");
    await page.locator('#welcome button[value="tender"]').click();
    await until(page, "#versions", "DPGF_revise.xlsx");
    assert.equal(new URL(page.url()).hash, "#tender");
    await until(page, "#facts", "B a supprimé cette ligne, A l’a changée");
    await page.locator("#gaps").click();
    await until(page, "#facts", "À remplir");
    const first = await text(page, ".address");
    await page.locator("#gaps").click();
    await page.waitForFunction((was) => document.querySelector(".address")!.textContent !== was, first);
    await press(page, "Enter");
    await page.keyboard.type("12,5");
    await press(page, "Enter");
    await until(page, "#gaps", "1 cellule à remplir");
    await shoot(page, "tender");
    await close();
    const again = await open("en-GB", WIDE, "#tender");
    await until(again.page, "#versions", "DPGF_revise.xlsx");
    await until(again.page, "#facts .name", "Évacuation ancienne chaudière, Prix unitaire HT");
    // The address changes the example of a page that is already open.
    await again.page.evaluate(() => (location.hash = ""));
    await until(again.page, "#versions", "fair-budget-omar.xlsx");
    await again.close();
  });

  test(`${name}: both languages, both widths, no obstacle found by axe`, async () => {
    for (const [locale, viewport, state] of [["fr-FR", WIDE, "wide"], ["en-GB", NARROW, "narrow"]] as const) {
      const { page, close } = await open(locale, viewport);
      await until(page, "#facts", locale === "fr-FR" ? "A et B" : "A and B");
      await inspect(page, state);
      await shoot(page, state);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page is wider than the screen");
      await page.locator("#help").click();
      await until(page, "#rules", locale === "fr-FR" ? "Ce que Reprise décide seul" : "What Reprise decides alone");
      await inspect(page, `${state}, rules`);
      await shoot(page, `${state}-rules`);
      await press(page, "Escape");
      await page.locator(`#languages button[value="${locale === "fr-FR" ? "en" : "fr"}"]`).click();
      await until(page, "#versions", locale === "fr-FR" ? "fair-budget.xlsx" : "budget-fete.xlsx");
      assert.equal(await page.evaluate(() => document.documentElement.lang), locale === "fr-FR" ? "en" : "fr");
      await close();
    }
  });

  test(`${name}: an example that does not arrive is said`, async () => {
    const context = await browser.newContext({ locale: "en-GB", viewport: WIDE }), page = await context.newPage();
    await page.route("**/examples/*", (route) => route.abort());
    await page.goto(SITE);
    await until(page, "#notice", "The example could not be loaded.");
    await shoot(page, "offline");
    await context.close();
  });

  test(`${name}: 30,000 rows scroll with a page that stays small`, async () => {
    const { page, close } = await open("en-GB"), { base, a, b } = await largeCase(30_000);
    const files = [base, a, b].map((bytes, i) => ({ name: `large-${i}.xlsx`, bytes })), merge = await mergeWorkbooks(files[0], files[1], files[2]);
    await page.locator("#own").click();
    for (const [slot, { name: file, bytes }] of files.entries()) await page.locator(`[data-slot="${slot}"] input`).setInputFiles({ name: file, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) });
    await page.locator("#files .main").click();
    await page.locator("#files").waitFor({ state: "hidden", timeout: 120_000 });
    await page.locator("#grid").focus();
    await press(page, "Control+End");
    const last = merge.result[0].rows.order.length;
    await until(page, ".address", `J${last}`);
    await page.waitForFunction((n) => [...document.querySelectorAll(".side span")].some((e) => e.textContent === String(n)), last);
    assert.match(await cell(page, `G${last}`), /^[\d.]+$/);
    assert.ok((await page.locator(".cell").count()) < 2000);
    await shoot(page, "large");
    await close();
  });
}
