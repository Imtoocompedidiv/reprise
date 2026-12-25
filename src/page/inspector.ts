/** The band above the grid: what the base, A and B say of the selected cell, and what the result keeps. */
import { BY_A, BY_B, CONFLICT, NOBODY } from "../engine/merge.ts";
import type { Choice } from "../engine/merge.ts";
import { byId, element } from "./dom.ts";
import { cellFacts } from "./facts.ts";
import type { ConflictView, Dress, Inspection, Told } from "./protocol.ts";
import type { Words } from "./words.ts";

export interface InspectorEvents {
  choose(id: string, choice: Choice | undefined): void;
  /** Goes to the next conflict, or to the one before. */
  go(step: 1 | -1): void;
  /** Gives the keyboard back to the grid. */
  leave(): void;
}
export interface Shown {
  cell: Inspection | undefined;
  conflict: ConflictView | undefined;
  /** Rank of the conflict, from 1, among all those of the workbook. */
  rank: number;
  total: number;
  left: number;
}
interface Option {
  choice: "o" | "a" | "b";
  who: string;
  at?: string;
  text: string;
  /** Second line: the value of a formula. */
  detail?: string;
  /** Format to show the text in, when it is what differs. */
  dress?: Dress;
  quiet?: boolean;
}

export class Inspector {
  readonly #band = byId("inspector");
  readonly #where = byId("where");
  readonly #choices = byId("choices");
  readonly #facts = byId("facts");
  readonly #events: InspectorEvents;
  #input: HTMLInputElement | undefined;

  constructor(events: InspectorEvents) {
    this.#events = events;
  }

  show({ cell, conflict, rank, total, left }: Shown, words: Words) {
    // The keyboard stays on the button that was pressed, although it is drawn again.
    const held = this.#band.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    const go = (step: 1 | -1, label: string) => {
      const button = element("button", "icon");
      button.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${step > 0 ? "M5 7.5l5 5 5-5" : "M5 12.5l5-5 5 5"}"/></svg>`;
      button.title = `${label} (${step > 0 ? words.nextKey : words.previousKey})`;
      button.setAttribute("aria-label", label);
      button.dataset.key = `go${step}`;
      button.disabled = !left || (left === 1 && !!conflict && conflict.choice === undefined);
      button.addEventListener("click", () => this.#events.go(step));
      return button;
    };
    // A cell that is not in the result still had an address in the base.
    const address = cell?.address ? element("strong", "address", cell.address) : element("del", "address", cell?.told[0].address);
    const steps = element("div", "steps");
    steps.append(go(-1, words.previous), go(1, words.next));
    const state = element("p", left ? "left" : "left none", total && !left ? words.settled(total) : words.left(left));
    if (conflict && total > 1) state.append(element("span", "rank", words.conflictRank(rank, total)));
    this.#where.replaceChildren(address, state, steps);
    const names = cell?.names.length ? [element("li", "name", cell.names.join(", "))] : [];
    this.#facts.replaceChildren(...names, ...(cell ? cellFacts(cell, conflict, words) : conflict ? cellFacts(NO_CELL, conflict, words) : []).map((text) => element("li", "", text)));
    this.#input = undefined;
    this.#choices.replaceChildren(...this.#boxes(cell, conflict, words));
    if (held === undefined) return;
    this.#band.querySelector<HTMLElement>(`[data-key="${held}"]:not(:disabled)`)?.focus();
    if (!this.#band.contains(document.activeElement)) this.#events.leave();
  }

  #boxes(cell: Inspection | undefined, conflict: ConflictView | undefined, words: Words): HTMLElement[] {
    const pick = (id: string, current: Choice | undefined, options: Option[]) => options.map((o) => this.#option(id, current, o, words));
    if (conflict && conflict.kind !== "cell") {
      const { id, kind, choice, removedBy, texts, label } = conflict;
      if (kind === "rows" || kind === "columns" || kind === "sheet") {
        const keeper = removedBy === "a" ? "b" : "a", side = keeper === "a" ? 1 : 2;
        return [
          ...pick(id, choice === "o" ? keeper : choice, [{ choice: keeper, who: keeper.toUpperCase(), text: words.keepLine(kind) }, { choice: removedBy!, who: removedBy!.toUpperCase(), text: words.dropLine(kind) }]),
          ...(cell?.told[0].address ? [this.#reading(words.base, "o", cell.told[0], words), this.#reading(keeper.toUpperCase(), keeper, cell.told[side], words)] : []),
        ];
      }
      const boxes = pick(id, choice, (["o", "a", "b"] as const).map((c, i): Option => {
        const option = { choice: c, who: i ? c.toUpperCase() : words.base }, told = cell?.told[i];
        if (kind === "format") return { ...option, at: told?.address, text: (told?.value ?? told?.text) || words.empty, detail: i ? cell?.facets[i - 1].map((f) => words.facets[f]).join(", ") : undefined, dress: cell?.dress[i] };
        if (texts) return { ...option, text: (label === "validation" ? words.rule(texts[i]) : texts[i]) || words.nothing };
        return { ...option, at: told?.address, text: words.orderOf[c] };
      }));
      if (kind === "name") boxes.push(this.#result(id, typeof choice === "object" ? choice.text : choice ? texts![["o", "a", "b"].indexOf(choice)] : "", undefined, words));
      return boxes;
    }
    if (!cell?.told.some((t) => t.address)) return cell?.address ? [this.#result(cell.id, cell.result.text, cell.result.value, words)] : [];
    const changed = [false, cell.who !== NOBODY && cell.who !== BY_B, cell.who !== NOBODY && cell.who !== BY_A];
    const options = (["o", "a", "b"] as const).map((choice, i): Option => {
      const { address, text, value } = cell.told[i], formula = text.startsWith("="), who = i ? choice.toUpperCase() : words.base;
      if (!address) return { choice, who, text: words.notThere, quiet: true };
      if (i && !changed[i] && cell.told[0].address) return { choice, who, at: address, text: words.same, quiet: true };
      return { choice, who, at: address, text: (formula ? text : value ?? text) || words.empty, detail: formula ? value : rounded(text, value) ? text : undefined, quiet: !text };
    });
    // A line that only one side has leaves nothing to choose between.
    const known = options.filter((_, i) => cell.told[i].address);
    const pending = cell.who === CONFLICT && cell.choice === undefined;
    return [
      ...pick(cell.id, cell.choice, cell.told[0].address ? options : known),
      ...(cell.address ? [this.#result(cell.id, pending ? "" : cell.result.text, pending ? undefined : cell.result.value, words)] : []),
    ];
  }
  #option(id: string, current: Choice | undefined, option: Option, words: Words): HTMLElement {
    const { choice, who, at, text, detail, dress, quiet } = option;
    const box = element("button", `box ${choice}${quiet ? " quiet" : ""}`), head = element("span", "who"), pressed = current === choice;
    head.append(element("i", `stitch ${choice}`), element("b", "", who));
    if (at) head.append(element("span", "at", at));
    if (pressed) head.append(element("span", "kept", words.kept));
    const body = element("span", "text");
    if (dress) {
      const sample = element("span", `sample ${dress.classes}`, text);
      Object.assign(sample.style, { fontSize: `${dress.size}px`, color: dress.ink ?? "", background: dress.fill ?? "" });
      body.append(sample);
    } else body.textContent = text;
    box.append(head, body);
    if (detail) box.append(element("span", "detail", detail));
    box.setAttribute("aria-pressed", String(pressed));
    box.dataset.key = choice;
    box.addEventListener("click", () => this.#events.choose(id, pressed ? undefined : choice));
    return box;
  }
  /** What a version says of the cell, when the question is about its whole line. */
  #reading(who: string, side: string, { address, text, value }: Told, words: Words): HTMLElement {
    const box = element("div", `box reading ${side}`), head = element("span", "who");
    head.append(element("i", `stitch ${side}`), element("b", "", who), element("span", "at", address));
    box.append(head, element("span", "text", (text.startsWith("=") ? text : value ?? text) || words.empty));
    return box;
  }
  /** The result, which can be typed over. */
  #result(id: string, text: string, value: string | undefined, words: Words): HTMLElement {
    const form = element("form", "box result"), label = element("label", "who"), input = element("input");
    label.append(element("i", "stitch done"), element("b", "", words.result));
    if (value) label.append(element("span", "at", value));
    input.value = text;
    input.placeholder = words.otherHint;
    input.id = "result";
    label.htmlFor = input.id;
    input.autocomplete = "off";
    input.spellcheck = false;
    form.append(label, input);
    // As in a spreadsheet, what is typed counts as soon as the field is left, by Enter or for another cell.
    const commit = () => {
      if (input.value === text) return;
      text = input.value;
      this.#events.choose(id, { text });
    };
    input.addEventListener("change", commit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      commit();
      this.#events.leave();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      input.value = text;
      this.#events.leave();
    });
    this.#input = input;
    return form;
  }
  /** Puts the keyboard in the result. Returns whether there is one. */
  edit(): boolean {
    this.#input?.focus();
    this.#input?.select();
    return !!this.#input;
  }
}

/** Whether a number is displayed with fewer digits than it has. */
function rounded(text: string, value: string | undefined): boolean {
  const digits = (t: string) => t.replace(/\D/g, "").replace(/^0+|0+$/g, "");
  return !!value && /^[^\p{L}/:]*$/u.test(value) && digits(text) !== digits(value);
}

const NOTHING: Told = { address: undefined, text: "", value: undefined };
/** For the conflicts that are not in any cell. */
const NO_CELL: Inspection = {
  address: "", id: "", told: [NOTHING, NOTHING, NOTHING], result: NOTHING, who: NOBODY, whoFormat: NOBODY, facets: [[], []], dress: [undefined, undefined, undefined], row: { state: 0, places: [0, 0, 0] }, column: { state: 0, places: [0, 0, 0] },
  names: [], choice: undefined, note: undefined, gap: false, conflicts: [],
};
