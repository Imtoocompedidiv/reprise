/** The dialog where three workbooks are chosen. */
import { byId, element } from "./dom.ts";
import type { FileGiven } from "./protocol.ts";
import type { Words } from "./words.ts";

const SLOTS = ["base", "a", "b"] as const;
type Trio = [FileGiven, FileGiven, FileGiven];

export class Files {
  readonly #dialog = byId<HTMLDialogElement>("files");
  readonly #open: (files: Trio) => Promise<string | undefined>;
  #chosen: (File | undefined)[] = [undefined, undefined, undefined];
  #problem = "";
  #busy = false;
  #words!: Words;

  /** `open` merges the files and returns what went wrong, if anything did. */
  constructor(open: (files: Trio) => Promise<string | undefined>) {
    this.#open = open;
    // A file dropped beside a target would replace the page.
    const dragging = (now: boolean) => document.body.classList.toggle("dragging", now);
    addEventListener("dragover", (event) => {
      event.preventDefault();
      dragging(true);
    });
    addEventListener("dragleave", (event) => event.relatedTarget || dragging(false));
    addEventListener("drop", (event) => {
      event.preventDefault();
      dragging(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length) this.#take(files, (event.target as Element).closest<HTMLElement>("[data-slot]")?.dataset.slot);
    });
  }
  speak(words: Words) {
    this.#words = words;
    if (this.#dialog.open) this.#draw();
  }
  show() {
    this.#problem = "";
    this.#draw();
    if (!this.#dialog.open) this.#dialog.showModal();
  }

  /** One file goes where it was dropped. Several fill the empty places, the oldest first. */
  #take(files: File[], slot?: string) {
    if (files.length === 1 && slot) this.#chosen[Number(slot)] = files[0];
    else {
      if (files.length >= 3) this.#chosen = [undefined, undefined, undefined];
      for (const file of [...files].sort((x, y) => x.lastModified - y.lastModified)) {
        const free = this.#chosen.indexOf(undefined);
        if (free >= 0) this.#chosen[free] = file;
      }
    }
    this.show();
  }
  async #merge() {
    if (this.#busy) return;
    this.#problem = "";
    if (this.#chosen.some((f) => !f)) this.#problem = this.#words.missing;
    else {
      this.#busy = true;
      this.#draw();
      const trio = await Promise.all(this.#chosen.map(async (f) => ({ name: f!.name, bytes: new Uint8Array(await f!.arrayBuffer()) })));
      this.#problem = (await this.#open(trio as Trio)) ?? "";
      this.#busy = false;
      if (!this.#problem) return this.#dialog.close();
    }
    this.#draw();
  }

  #draw() {
    const words = this.#words, form = element("form"), title = element("h2", "", words.files);
    title.id = "files-title";
    form.append(title, element("p", "", words.filesIntro));
    const list = element("div", "slots");
    SLOTS.forEach((name, i) => {
      const [label, hint] = words.slots[name], file = this.#chosen[i], slot = element("div", `slot ${name === "base" ? "o" : name}`), pick = element("label", "pick"), input = element("input");
      slot.dataset.slot = String(i);
      input.type = "file";
      input.accept = ".xlsx,.xlsm";
      input.className = "unseen";
      input.addEventListener("change", () => input.files?.length && this.#take([...input.files], String(i)));
      const name_ = element("span", "slot-name"), text = element("span", "slot-text");
      name_.append(element("i", `stitch ${name === "base" ? "o" : name}`), element("b", "", label));
      text.append(element("span", file ? "file" : "hint", file ? file.name : hint));
      if (file) text.append(element("time", "", new Date(file.lastModified).toLocaleString(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" })));
      pick.append(input, element("span", "button", words.choose));
      input.setAttribute("aria-label", `${label}, ${words.choose}`);
      slot.append(name_, text, pick);
      list.append(slot);
    });
    const swap = element("button", "", words.swap), cancel = element("button", "", words.cancel), merge = element("button", "main", this.#busy ? words.loading : words.merge), doors = element("div", "doors");
    swap.type = cancel.type = "button";
    swap.addEventListener("click", () => {
      this.#chosen = [this.#chosen[0], this.#chosen[2], this.#chosen[1]];
      this.#draw();
    });
    cancel.addEventListener("click", () => this.#dialog.close());
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.#merge();
    });
    const problem = element("p", "problem", this.#problem);
    problem.setAttribute("role", "alert");
    doors.append(merge, swap, cancel);
    form.append(list, element("p", "hint", `${words.drop} ${words.local}`), problem, doors);
    this.#dialog.replaceChildren(form);
  }
}
