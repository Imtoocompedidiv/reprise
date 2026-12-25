/** The parts of an Open Packaging archive, and the relationships that tie them together. */
import { WorkbookError } from "./errors.ts";
import { attribute, child, childrenOf, Edits, type Element, encode, escapeAttribute, parse } from "./xml.ts";
import { type Entry, pack, readZip, unpack, writeZip } from "./zip.ts";

export interface Relation {
  id: string;
  /** Last segment of the type: "worksheet", "comments", "drawing"... */
  type: string;
  fullType: string;
  /** Path of the part, or the address of something outside. */
  target: string;
  external: boolean;
  element: Element;
}

const RELATION = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const isText = (name: string) => /\.(xml|rels|vml)$/i.test(name);

export function relationsPath(path: string): string {
  const slash = path.lastIndexOf("/") + 1;
  return `${path.slice(0, slash)}_rels/${path.slice(slash)}.rels`;
}
function resolve(from: string, target: string): string {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}
function relative(from: string, target: string): string {
  const a = from.split("/").slice(0, -1), b = target.split("/");
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  return "../".repeat(a.length - same) + b.slice(same).join("/");
}

export class Package {
  readonly entries: Map<string, Entry>;
  readonly #parts = new Map<string, Uint8Array>();
  readonly #relations = new Map<string, Relation[]>();
  readonly #paths = new Map<string, string>();

  private constructor(entries: Map<string, Entry>) {
    this.entries = entries;
    for (const name of entries.keys()) this.#paths.set(name.toLowerCase(), name);
  }
  /** Unpacks every XML part. Images and other binary parts stay compressed. */
  static async open(bytes: Uint8Array): Promise<Package> {
    const result = new Package(readZip(bytes));
    for (const [name, entry] of result.entries) if (isText(name)) result.#parts.set(name, await unpack(entry));
    if (!result.has("[Content_Types].xml")) throw new WorkbookError("structure", "[Content_Types].xml");
    return result;
  }
  has(path: string) {
    return this.#paths.has(path.toLowerCase());
  }
  /** Name of the part as the archive spells it. */
  spelling(path: string) {
    return this.#paths.get(path.toLowerCase()) ?? path;
  }
  part(path: string): Uint8Array {
    const bytes = this.#parts.get(this.spelling(path));
    if (!bytes) throw new WorkbookError("structure", path);
    return bytes;
  }
  /** Entry of a part that others refer to. */
  entry(path: string): Entry {
    const entry = this.entries.get(this.spelling(path));
    if (!entry) throw new WorkbookError("structure", path);
    return entry;
  }
  /** Bytes of any part, compressed ones included. */
  async read(path: string): Promise<Uint8Array> {
    const entry = this.entry(path);
    return this.#parts.get(entry.name) ?? unpack(entry);
  }
  relations(path: string): Relation[] {
    let list = this.#relations.get(path);
    if (!list) {
      const file = relationsPath(path);
      list = !this.has(file) ? [] : childrenOf(parse(this.part(file)), "Relationship").map((element) => {
        const get = (name: string) => attribute(element, name) ?? "";
        // "#Sheet1!A1" is a place in the workbook, not a part of the package.
        const external = get("TargetMode") === "External" || get("Target").startsWith("#");
        return {
          id: get("Id"), fullType: get("Type"), type: get("Type").slice(get("Type").lastIndexOf("/") + 1),
          target: external ? get("Target") : this.spelling(resolve(path, get("Target"))), external, element,
        };
      });
      this.#relations.set(path, list);
    }
    return list;
  }
  contentType(path: string): string {
    const types = parse(this.part("[Content_Types].xml"));
    const own = types.children.find((c) => c.local === "Override" && attribute(c, "PartName")?.toLowerCase() === `/${path.toLowerCase()}`);
    const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const general = types.children.find((c) => c.local === "Default" && attribute(c, "Extension")?.toLowerCase() === extension);
    return attribute(own ?? general ?? types, "ContentType") ?? "";
  }
}

/** A package being changed: the parts that are not mentioned here are copied from the original. */
export class PackageDraft {
  readonly original: Package;
  readonly #changed = new Map<string, Uint8Array>();
  readonly #copied = new Map<string, Entry>();
  readonly #removed = new Set<string>();
  readonly #types = new Map<string, string>();
  readonly #added = new Map<string, { id: string; type: string; target: string; external: boolean }[]>();
  readonly #dropped = new Map<string, Set<string>>();

  constructor(original: Package) {
    this.original = original;
  }
  set(path: string, bytes: Uint8Array) {
    this.#changed.set(path, bytes);
  }
  current(path: string): Uint8Array {
    return this.#changed.get(path) ?? this.original.part(path);
  }
  has(path: string) {
    return this.#changed.has(path) || this.#copied.has(path) || (this.original.has(path) && !this.#removed.has(path));
  }
  /** A path of the same family that is still free: "xl/comments1.xml", "xl/comments2.xml"... */
  freePath(like: string): string {
    const [, stem, , extension] = /^(.*?)(\d*)(\.[^.]*)$/.exec(like)!;
    for (let n = 1; ; n++) if (!this.has(`${stem}${n}${extension}`)) return `${stem}${n}${extension}`;
  }
  add(path: string, bytes: Uint8Array, contentType: string) {
    this.#copied.delete(path);
    this.#changed.set(path, bytes);
    this.#types.set(path, contentType);
  }
  /** Takes a part of another package without unpacking it. Its type is needed when the path is new. */
  copy(path: string, entry: Entry, contentType?: string) {
    this.#copied.set(path, { ...entry, name: path });
    if (contentType !== undefined) this.#types.set(path, contentType);
  }
  remove(path: string) {
    this.#removed.add(this.original.spelling(path));
    if (this.original.has(relationsPath(path))) this.#removed.add(this.original.spelling(relationsPath(path)));
  }
  relate(from: string, type: string, target: string, external = false, id?: string): string {
    const list = this.#added.get(from) ?? [];
    this.#added.set(from, list);
    const full = type.includes("/") ? type : RELATION + type;
    const taken = new Set([...this.original.relations(from).map((r) => r.id), ...list.map((r) => r.id)]);
    if (id === undefined) {
      let n = 1;
      while (taken.has(`rId${n}`)) n++;
      id = `rId${n}`;
    }
    list.push({ id, type: full, target, external });
    return id;
  }
  unrelate(from: string, id: string) {
    const set = this.#dropped.get(from) ?? new Set();
    this.#dropped.set(from, set.add(id));
  }

  /** Relations of a part once the changes are made. */
  #relations(path: string): { target: string; external: boolean }[] {
    const before = this.original.has(path) || !path ? this.original.relations(path) : [];
    return [...before.filter((r) => !this.#dropped.get(path)?.has(r.id)), ...(this.#added.get(path) ?? [])];
  }
  /** Removes the parts that nothing points to any more, once the sheets that used them are gone. */
  sweep() {
    const reach = (relations: (path: string) => { target: string; external: boolean }[]) => {
      const seen = new Set<string>(), queue = [""];
      while (queue.length)
        for (const r of relations(queue.pop()!)) {
          const path = this.original.spelling(r.target);
          if (r.external || seen.has(path)) continue;
          seen.add(path);
          queue.push(path);
        }
      return seen;
    };
    const now = reach((path) => this.#relations(path));
    for (const path of reach((p) => this.original.relations(p))) if (!now.has(path) && this.original.has(path)) this.remove(path);
  }

  async finish(): Promise<{ bytes: Uint8Array; changed: string[]; added: string[]; removed: string[] }> {
    for (const from of new Set([...this.#added.keys(), ...this.#dropped.keys()])) this.#writeRelations(from);
    this.#writeTypes();
    const entries: Entry[] = [], changed: string[] = [], added: string[] = [];
    for (const [name, entry] of this.original.entries) {
      if (this.#removed.has(name)) continue;
      const bytes = this.#changed.get(name), other = this.#copied.get(name);
      if (bytes || other) changed.push(name);
      entries.push(other ?? (bytes ? await pack(name, bytes, entry.time) : entry));
    }
    for (const [name, bytes] of this.#changed)
      if (!this.original.entries.has(name)) {
        added.push(name);
        entries.push(await pack(name, bytes));
      }
    for (const [name, entry] of this.#copied)
      if (!this.original.entries.has(name)) {
        added.push(name);
        entries.push(entry);
      }
    return { bytes: writeZip(entries), changed, added, removed: [...this.#removed] };
  }
  #writeRelations(from: string) {
    const path = this.original.spelling(relationsPath(from));
    const markup = (this.#added.get(from) ?? []).map(({ id, type, target, external }) =>
      `<Relationship Id="${escapeAttribute(id)}" Type="${escapeAttribute(type)}" Target="${escapeAttribute(external ? target : relative(from, target))}"${external && !target.startsWith("#") ? ' TargetMode="External"' : ""}/>`).join("");
    if (!this.original.has(path)) {
      if (markup) this.set(path, encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${markup}</Relationships>`));
      return;
    }
    const edits = new Edits(this.original.part(path));
    const dropped = this.#dropped.get(from);
    for (const relation of this.original.relations(from)) if (dropped?.has(relation.id)) edits.remove(relation.element);
    if (markup) edits.append(parse(edits.bytes), markup);
    if (!edits.empty) this.set(path, edits.apply());
  }
  #writeTypes() {
    const path = this.original.spelling("[Content_Types].xml");
    const edits = new Edits(this.original.part(path));
    const root = parse(edits.bytes);
    for (const c of root.children) {
      const name = attribute(c, "PartName")?.slice(1);
      if (name && this.#removed.has(this.original.spelling(name)) && !this.#types.has(name)) edits.remove(c);
    }
    let markup = "", defaults = "";
    const known = new Map(childrenOf(root, "Default").map((c) => [attribute(c, "Extension")?.toLowerCase(), attribute(c, "ContentType")]));
    for (const [name, type] of this.#types) {
      const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
      if (known.get(extension) === type) continue;
      if (!known.has(extension) && extension !== "xml") {
        known.set(extension, type);
        defaults += `<Default Extension="${escapeAttribute(extension)}" ContentType="${escapeAttribute(type)}"/>`;
      } else markup += `<Override PartName="/${escapeAttribute(name)}" ContentType="${escapeAttribute(type)}"/>`;
    }
    if (defaults) edits.insert(child(root, "Default")?.from ?? root.open, defaults);
    if (markup) edits.append(root, markup);
    if (!edits.empty) this.set(path, edits.apply());
  }
}
