/** The two other dialogs: the rules of the merge, and what the file just written contains. */
import { byId, element } from "./dom.ts";
import type { Saved } from "./protocol.ts";
import type { Words } from "./words.ts";

function open(dialog: HTMLDialogElement, label: string, words: Words, ...content: HTMLElement[]) {
  const title = element("h2", "", label), close = element("button", "", words.cancel);
  title.id = `${dialog.id}-title`;
  close.addEventListener("click", () => dialog.close());
  dialog.replaceChildren(title, ...content, close);
  if (!dialog.open) dialog.showModal();
}
const list = (items: string[]) => {
  const ul = element("ul");
  ul.append(...items.map((text) => element("li", "", text)));
  return ul;
};

export function showRules(words: Words) {
  const marks = element("dl", "marks"), keys = element("dl", "keys"), source = element("a", "", words.source), more = element("p");
  for (const [mark, text] of Object.entries(words.markList)) {
    const row = element("div"), sign = element("dt");
    sign.append(element("i", `stitch ${mark}`));
    row.append(sign, element("dd", "", text));
    marks.append(row);
  }
  for (const [key, text] of words.keyList) {
    const row = element("div"), sign = element("dt");
    sign.append(...key.split(" ").map((k) => element("kbd", "", k)));
    row.append(sign, element("dd", "", text));
    keys.append(row);
  }
  source.href = "https://github.com/Imtoocompedidiv/reprise";
  more.append(source);
  open(byId<HTMLDialogElement>("rules"), words.rules, words, list(words.ruleList), element("h3", "", words.marks), marks, element("p", "hint", words.coloursNote), element("h3", "", words.keys), keys, more);
}

export function showSaved(name: string, saved: Saved, left: number, words: Words) {
  const lines = [words.savedParts(saved.kept, saved.changed.length + saved.added.length)];
  if (left) lines.push(words.savedConflicts(left));
  if (saved.unknown) lines.push(words.savedUnknown(saved.unknown));
  const content: HTMLElement[] = lines.map((line) => element("p", "", line));
  if (saved.notices.length) content.push(element("h3", "", words.savedNotices), list(saved.notices.map((n) => words.notice(n, n.sheetName))));
  open(byId<HTMLDialogElement>("saved"), words.saved(name), words, ...content);
}
