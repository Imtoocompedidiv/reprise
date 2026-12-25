/** Moves markup from one part to another without changing what it means. */
import { type Attribute, Edits, type Element, encode, escapeAttribute, parse } from "./xml.ts";

/** Marks of revision and hints of layout: nothing depends on them, and they need declarations of their own. */
const DROPPED = /^(xr\d*|x14ac|x16r2|mc)$/;
const prefix = (name: string) => (name.includes(":") ? name.slice(0, name.indexOf(":")) : "");
const declaration = (root: Element, name: string): Attribute | undefined => root.attributes.find((a) => a.name === (name ? `xmlns:${name}` : "xmlns"));

const RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** The attribute that names a relation, with the prefix that the part declares or a declaration of its own. */
export function relationAttribute(root: Element, id: string): string {
  const declared = root.attributes.find((a) => a.name.startsWith("xmlns:") && a.value === RELATIONS)?.name.slice(6);
  return declared ? ` ${declared}:id="${id}"` : ` xmlns:r="${RELATIONS}" r:id="${id}"`;
}

/**
 * `markup` comes from a part whose root is `from` and goes into a part whose root is `to`. Prefixes that
 * the new part does not know, or uses for something else, are declared on the element itself.
 */
export function transplant(markup: string, from: Element, to: Element): string {
  const bytes = encode(markup), root = parse(bytes), edits = new Edits(bytes);
  const used = new Set<string>();
  const visit = (e: Element) => {
    used.add(prefix(e.name));
    for (const a of e.attributes) {
      const p = prefix(a.name);
      if (!p || p === "xml" || p === "xmlns") continue;
      if (DROPPED.test(p)) edits.replace(a.start, a.to + 1, "");
      else used.add(p);
    }
    e.children.forEach(visit);
  };
  visit(root);
  let declarations = "";
  for (const p of used) {
    if (declaration(root, p)) continue;
    const there = declaration(from, p)?.value;
    if (there !== undefined && declaration(to, p)?.value !== there) declarations += ` ${p ? `xmlns:${p}` : "xmlns"}="${escapeAttribute(there)}"`;
  }
  if (declarations) edits.insert(1 + root.name.length, declarations);
  return new TextDecoder().decode(edits.apply());
}
