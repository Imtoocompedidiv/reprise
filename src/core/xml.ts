import { DOMParser, XMLSerializer, type Document, type Element, type Node } from "@xmldom/xmldom";
export const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export function parseXml(bytes: Uint8Array | string): Document {
  let text =
    typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new Error("Les déclarations DTD et entités XML ne sont pas acceptées.");
  if (text.length > 24_000_000) throw new Error("Pièce XML trop volumineuse.");
  return new DOMParser({
    onError: (_level, message) => {
      throw new Error(message);
    },
  }).parseFromString(text, "application/xml");
}
export function xmlBytes(doc: Node): Uint8Array {
  return new TextEncoder().encode(new XMLSerializer().serializeToString(doc));
}
export function elements(node: Document | Element, local: string): Element[] {
  const list = node.getElementsByTagNameNS("*", local);
  return Array.from({ length: list.length }, (_, i) => list.item(i)!);
}
export function children(node: Node, local?: string): Element[] {
  const list: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (child.nodeType === 1 && (!local || (child as Element).localName === local))
      list.push(child as Element);
  return list;
}
export function canonical(node: Node): string {
  if (node.nodeType === 1) {
    const el = node as Element;
    const attrs: [string, string][] = [];
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes.item(i)!;
      if (a.name === "xmlns" || a.prefix === "xmlns") continue;
      attrs.push([`${a.namespaceURI ?? ""}:${a.localName}`, a.value]);
    }
    attrs.sort(([a], [b]) => a.localeCompare(b, "en"));
    let content = "";
    for (let c = el.firstChild; c; c = c.nextSibling) content += canonical(c);
    return JSON.stringify([el.namespaceURI, el.localName, attrs, content]);
  }
  if (node.nodeType === 3 || node.nodeType === 4)
    return node.nodeValue?.trim() ? JSON.stringify(node.nodeValue) : "";
  if (node.nodeType === 9) {
    let text = "";
    for (let c = node.firstChild; c; c = c.nextSibling) text += canonical(c);
    return text;
  }
  return new XMLSerializer().serializeToString(node);
}
export { columnNumber, columnName, address, inRange } from "./coordinates";
export function relativePart(from: string, target: string): string {
  if (target.includes("\\") || /[:\x00-\x1f]/.test(target))
    throw new Error("Relation de classeur non valide.");
  const segments = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!segments.length) throw new Error("Relation hors du classeur.");
      segments.pop();
    } else segments.push(part);
  }
  return segments.join("/");
}
