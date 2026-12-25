/** Small helpers shared by the parts of the page. */
export const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
};
/** An element of index.html, by its identifier. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} is not in the page`);
  return e as T;
}
/** Class of a side: 1 for A, 2 for B, 3 for both. */
export const sideOf = (bits: number) => (bits === 1 ? "a" : bits === 2 ? "b" : bits === 3 ? "both" : "");
