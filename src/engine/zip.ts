/**
 * ZIP archives. Entries that nobody rewrites are copied with their compressed bytes, so an untouched
 * part of a workbook leaves exactly as it came. Inflating and deflating is left to the platform.
 */
import { WorkbookError } from "./errors.ts";

const LIMIT_EXPANDED = 1_500_000_000;
const LIMIT_ENTRIES = 20_000;

export interface Entry {
  name: string;
  /** Bytes as stored in the archive, compressed or not. */
  stored: Uint8Array;
  method: number;
  crc: number;
  size: number;
  /** MS-DOS time and date, kept as found. */
  time: number;
}

/** Four tables, so that four bytes are taken at a time. */
const CRC = Array.from({ length: 4 }, () => new Uint32Array(256));
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[0][n] = c >>> 0;
}
for (let n = 0; n < 256; n++) for (let t = 1; t < 4; t++) CRC[t][n] = CRC[0][CRC[t - 1][n] & 255] ^ (CRC[t - 1][n] >>> 8);
export function crc32(bytes: Uint8Array): number {
  const [t0, t1, t2, t3] = CRC, whole = bytes.length & ~3;
  let crc = -1, i = 0;
  for (; i < whole; i += 4) {
    crc ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    crc = t3[crc & 255] ^ t2[(crc >>> 8) & 255] ^ t1[(crc >>> 16) & 255] ^ t0[crc >>> 24];
  }
  for (; i < bytes.length; i++) crc = t0[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

const bad = (detail: string) => new WorkbookError("zip", detail);

/** Reads the central directory. Local headers are only used to find where the data starts. */
export function readZip(bytes: Uint8Array): Map<string, Entry> {
  if (bytes.length > 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
    throw new WorkbookError("old-or-encrypted");
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new WorkbookError("not-zip");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const lowest = Math.max(0, end - 65535);
  while (end >= lowest && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < lowest) throw bad("no central directory");

  let count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || view.getUint32(locator, true) !== 0x07064b50) throw bad("ZIP64 directory");
    const record = Number(view.getBigUint64(locator + 8, true));
    if (record + 56 > bytes.length || view.getUint32(record, true) !== 0x06064b50) throw bad("ZIP64 directory");
    count = Number(view.getBigUint64(record + 32, true));
    at = Number(view.getBigUint64(record + 48, true));
  }
  if (count > LIMIT_ENTRIES) throw new WorkbookError("too-big");

  const entries = new Map<string, Entry>();
  const seen = new Set<string>();
  const decoder = new TextDecoder();
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw bad("directory entry");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const time = view.getUint32(at + 12, true);
    const crc = view.getUint32(at + 16, true);
    let packed = view.getUint32(at + 20, true);
    let size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    let local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
      let extra = at + 46 + nameLength;
      const stop = extra + extraLength;
      while (extra + 4 <= stop && view.getUint16(extra, true) !== 1) extra += 4 + view.getUint16(extra + 2, true);
      extra += 4;
      const next = () => {
        if (extra + 8 > stop) throw bad("ZIP64 sizes");
        extra += 8;
        return Number(view.getBigUint64(extra - 8, true));
      };
      if (size === 0xffffffff) size = next();
      if (packed === 0xffffffff) packed = next();
      if (local === 0xffffffff) local = next();
    }
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new WorkbookError("old-or-encrypted");
    if (method !== 0 && method !== 8) throw bad(`compression method ${method}`);
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw bad(name);
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (from + packed > bytes.length) throw bad(name);
    expanded += size;
    if (expanded > LIMIT_EXPANDED) throw new WorkbookError("too-big");
    // Part names are compared without case in an Open Packaging archive.
    if (seen.has(name.toLowerCase())) throw bad(`two entries named ${name}`);
    seen.add(name.toLowerCase());
    entries.set(name, { name, stored: bytes.subarray(from, from + packed), method, crc, size, time });
  }
  return entries;
}

async function pump(input: Uint8Array, stream: { readable: ReadableStream; writable: WritableStream }, most: number) {
  const writer = stream.writable.getWriter();
  // Failures surface on the reading side. Without these handlers they would also be unhandled rejections.
  writer.write(input).catch(() => {});
  writer.close().catch(() => {});
  const reader = (stream.readable as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    // A header that lies about its size must not fill the memory.
    if (length > most) {
      reader.cancel().catch(() => {});
      throw bad("an entry is larger than announced");
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export async function unpack(entry: Entry): Promise<Uint8Array> {
  let bytes = entry.stored;
  if (entry.method === 8) {
    try {
      bytes = await pump(entry.stored, new DecompressionStream("deflate-raw"), entry.size);
    } catch (error) {
      throw error instanceof WorkbookError ? error : bad(entry.name);
    }
  }
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw bad(`checksum of ${entry.name}`);
  return bytes;
}

export async function pack(name: string, bytes: Uint8Array, time = 0x00210000): Promise<Entry> {
  const stored = await pump(bytes, new CompressionStream("deflate-raw"), Infinity);
  return { name, stored, method: 8, crc: crc32(bytes), size: bytes.length, time };
}

export function writeZip(entries: Iterable<Entry>): Uint8Array {
  const list = [...entries].map((entry) => ({ entry, name: new TextEncoder().encode(entry.name), at: 0 }));
  const total = list.reduce((sum, { entry, name }) => sum + 76 + 2 * name.length + entry.stored.length, 22);
  if (total > 0xfffffffe) throw new WorkbookError("too-big");
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let at = 0;
  // The fields from "version needed" to "extra length" are the same in both headers.
  const common = (from: number, entry: Entry, name: Uint8Array) => {
    view.setUint16(from, 20, true);
    view.setUint16(from + 2, 0x0800, true);
    view.setUint16(from + 4, entry.method, true);
    view.setUint32(from + 6, entry.time, true);
    view.setUint32(from + 10, entry.crc, true);
    view.setUint32(from + 14, entry.stored.length, true);
    view.setUint32(from + 18, entry.size, true);
    view.setUint16(from + 22, name.length, true);
  };
  for (const item of list) {
    item.at = at;
    view.setUint32(at, 0x04034b50, true);
    common(at + 4, item.entry, item.name);
    out.set(item.name, at + 30);
    out.set(item.entry.stored, at + 30 + item.name.length);
    at += 30 + item.name.length + item.entry.stored.length;
  }
  const directory = at;
  for (const item of list) {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    common(at + 6, item.entry, item.name);
    view.setUint32(at + 42, item.at, true);
    out.set(item.name, at + 46);
    at += 46 + item.name.length;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, list.length, true);
  view.setUint16(at + 10, list.length, true);
  view.setUint32(at + 12, at - directory, true);
  view.setUint32(at + 16, directory, true);
  return out;
}
