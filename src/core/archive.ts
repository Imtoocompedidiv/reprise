import { Inflate, zipSync } from "fflate";

export const LIMITS = {
  file: 20_000_000,
  expanded: 80_000_000,
  part: 24_000_000,
  entries: 2000,
  rows: 2500,
  cells: 250_000,
};
const crcTable = Uint32Array.from({ length: 256 }, (_, initial) => {
  let value = initial;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function openArchive(bytes: Uint8Array, maxFile = LIMITS.file): Record<string, Uint8Array> {
  if (bytes.length > maxFile)
    throw new Error(`Fichier trop volumineux (limite ${maxFile / 1_000_000} Mo).`);
  if (bytes.length < 22) throw new Error("Le fichier n’est pas une archive XLSX valide.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (
      view.getUint32(i, true) === 0x06054b50 &&
      i + 22 + view.getUint16(i + 20, true) === bytes.length
    ) {
      end = i;
      break;
    }
  }
  if (end < 0)
    throw new Error(
      "Archive incomplète, chiffrée ou format XLS non pris en charge. Utilisez un fichier .xlsx.",
    );
  const count = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralStart = view.getUint32(end + 16, true);
  if (
    view.getUint32(end + 4, true) !== 0 ||
    view.getUint16(end + 8, true) !== count ||
    count === 65535 ||
    count > LIMITS.entries ||
    centralStart + centralSize !== end
  )
    throw new Error("Archive multi-volume, ZIP64 ou structure ZIP non prise en charge.");
  const entries: {
    name: string;
    start: number;
    end: number;
    size: number;
    method: number;
    crc: number;
    local: number;
  }[] = [];
  const seen = new Set<string>();
  let cursor = centralStart,
    expanded = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error("Répertoire ZIP invalide.");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const local = view.getUint32(cursor + 42, true);
    if (cursor + 46 + nameLength + extraLength + commentLength > end || local + 30 > centralStart)
      throw new Error("Taille ZIP incohérente.");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (
      !name ||
      name.startsWith("/") ||
      name.includes("\\") ||
      /[\x00-\x1f:]/.test(name) ||
      name.split("/").some((p) => p === ".." || p === ".") ||
      seen.has(name.toLowerCase())
    )
      throw new Error("Chemin ZIP ambigu, dupliqué ou non autorisé.");
    seen.add(name.toLowerCase());
    expanded += size;
    if (flags & 1 || ![0, 8].includes(method))
      throw new Error("Archive chiffrée ou compression non prise en charge.");
    if (size > LIMITS.part || expanded > LIMITS.expanded)
      throw new Error("Archive trop volumineuse après décompression.");
    if (
      view.getUint32(local, true) !== 0x04034b50 ||
      view.getUint16(local + 8, true) !== method ||
      view.getUint16(local + 6, true) !== flags
    )
      throw new Error("En-tête ZIP incohérent.");
    const localNameLength = view.getUint16(local + 26, true);
    const localExtraLength = view.getUint16(local + 28, true);
    const start = local + 30 + localNameLength + localExtraLength;
    if (
      start > centralStart ||
      start + compressed > centralStart ||
      decoder.decode(bytes.subarray(local + 30, local + 30 + localNameLength)) !== name
    )
      throw new Error("Entrée ZIP incohérente.");
    entries.push({
      name,
      start,
      end: start + compressed,
      size,
      method,
      local,
      crc: view.getUint32(cursor + 16, true),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (cursor !== end) throw new Error("Répertoire ZIP incomplet.");
  const ranges = [...entries].sort((a, b) => a.local - b.local);
  for (let i = 1; i < ranges.length; i++)
    if (ranges[i].local < ranges[i - 1].end) throw new Error("Entrées ZIP superposées.");
  const result: Record<string, Uint8Array> = Object.create(null);
  for (const entry of entries) {
    const data = bytes.subarray(entry.start, entry.end);
    let unpacked: Uint8Array;
    if (entry.method === 0) unpacked = Uint8Array.from(data);
    else {
      unpacked = new Uint8Array(entry.size);
      let written = 0;
      const stream = new Inflate((chunk) => {
        if (written + chunk.length > entry.size)
          throw new Error("Taille décompressée supérieure à la taille déclarée.");
        unpacked.set(chunk, written);
        written += chunk.length;
      });
      // Small compressed chunks bound transient expansion, even for dishonest ZIP headers.
      if (!data.length) stream.push(data, true);
      for (let offset = 0; offset < data.length; offset += 4096)
        stream.push(data.subarray(offset, offset + 4096), offset + 4096 >= data.length);
      if (written !== entry.size) throw new Error("Taille décompressée incohérente.");
    }
    if (unpacked.length !== entry.size || crc32(unpacked) !== entry.crc)
      throw new Error(`Archive corrompue : ${entry.name}.`);
    if (!entry.name.endsWith("/")) result[entry.name] = unpacked;
  }
  return result;
}
export function packArchive(entries: Record<string, Uint8Array>): Uint8Array {
  return zipSync(entries, { level: 6, mtime: new Date(1980, 0, 1) });
}
