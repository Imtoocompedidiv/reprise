/** Merges three workbooks given as bytes. The page and the command line go through here. */
import { Merge } from "./merge.ts";
import { Context, readWorkbook } from "./workbook.ts";

export interface Source {
  name: string;
  bytes: Uint8Array;
}
export async function mergeWorkbooks(base: Source, a: Source, b: Source): Promise<Merge> {
  const context = new Context();
  const [o, x, y] = [await readWorkbook(base.bytes, base.name, context), await readWorkbook(a.bytes, a.name, context), await readWorkbook(b.bytes, b.name, context)];
  return new Merge(context, o, x, y);
}
export type { Merge };
export { writeMerge, type Written } from "./write.ts";
