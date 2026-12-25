/** Merges three workbooks given as bytes. The page and the command line go through here. */
import { WorkbookError } from "./errors.ts";
import { Merge } from "./merge.ts";
import { Context, readWorkbook } from "./workbook.ts";

export interface Source {
  name: string;
  bytes: Uint8Array;
}
export async function mergeWorkbooks(base: Source, a: Source, b: Source): Promise<Merge> {
  const context = new Context();
  const read = async ({ name, bytes }: Source) => {
    try {
      return await readWorkbook(bytes, name, context);
    } catch (problem) {
      if (problem instanceof WorkbookError) problem.file = name;
      throw problem;
    }
  };
  return new Merge(context, await read(base), await read(a), await read(b));
}
export type { Merge };
export { writeMerge, type Written } from "./write.ts";
