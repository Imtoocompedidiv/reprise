import { analyze } from "./analyze";
import { exportWorkbook } from "./export";
import { loadSession, saveSession } from "./session";
import { readWorkbook, workbookView } from "./workbook";
import {
  ROLES,
  type Analysis,
  type Decisions,
  type Mapping,
  type Role,
  type Workbook,
} from "./types";
export type Request =
  | { type: "parse"; role: Role; bytes: Uint8Array; name: string }
  | { type: "analyze"; mappings: Record<Role, Mapping>; overrides: Record<string, string | null> }
  | { type: "export"; analysis: Analysis; decisions: Decisions }
  | { type: "save"; analysis: Analysis; decisions: Decisions }
  | { type: "restore"; bytes: Uint8Array };
let books = {} as Record<Role, Workbook>,
  buffers = {} as Record<Role, Uint8Array>;
self.onmessage = async (event: MessageEvent<Request & { id: number }>) => {
  const request = event.data;
  try {
    let result: unknown;
    if (request.type === "parse") {
      const book = await readWorkbook(request.bytes, request.name);
      books[request.role] = book;
      buffers[request.role] = request.bytes;
      result = workbookView(book);
    } else if (request.type === "restore") {
      const session = await loadSession(request.bytes);
      books = session.books;
      buffers = session.buffers;
      result = {
        analysis: session.analysis,
        decisions: session.decisions,
        books: Object.fromEntries(ROLES.map((r) => [r, workbookView(books[r])])),
      };
    } else {
      if (ROLES.some((r) => !books[r])) throw new Error("Importez les trois classeurs.");
      if (request.type === "analyze")
        result = await analyze(books, request.mappings, request.overrides);
      else if (request.type === "export")
        result = await exportWorkbook(books, request.analysis, request.decisions);
      else result = await saveSession(buffers, request.analysis, request.decisions);
    }
    self.postMessage({ id: request.id, result });
  } catch (error) {
    self.postMessage({
      id: request.id,
      error: error instanceof Error ? error.message : "Le traitement a échoué.",
    });
  }
};
