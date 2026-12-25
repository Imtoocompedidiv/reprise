/** Sentences about a cell: who changed it, and what happened to its row and its column. */
import { BY_A, BY_B, BY_BOTH, CONFLICT, NOBODY, STRETCHED } from "../engine/merge.ts";
import { ADDED_A, ADDED_B, type ConflictView, HIDDEN, type Inspection, MOVED_A, MOVED_B, REMOVED_A, REMOVED_B } from "./protocol.ts";
import type { Words } from "./words.ts";

type Kind = "rows" | "columns";

export function lineFacts(state: number, kind: Kind, words: Words): string[] {
  const facts = ([[ADDED_A, ADDED_B, words.added], [REMOVED_A, REMOVED_B, words.removed], [MOVED_A, MOVED_B, words.moved]] as const).flatMap(([a, b, tell]) => {
    const by = state & a && state & b ? words.bothSides : state & a ? "A" : "B";
    return state & (a | b) ? [tell(kind, by)] : [];
  });
  if (state & HIDDEN) facts.push(`${words.line[kind]} ${words.hidden}`);
  return facts;
}

export function questionOf(c: ConflictView, words: Words): string {
  const by = c.removedBy === "a" ? "A" : "B", other = c.removedBy === "a" ? "B" : "A";
  switch (c.kind) {
    case "cell": return words.disagree;
    case "format": return words.formatQuestion(c.count);
    case "rows": case "columns": case "sheet": return words.removedAndUsed(c.kind, by, other, c.count, c.edited);
    case "order-rows": return words.orderQuestion("rows", c.count);
    case "order-columns": return words.orderQuestion("columns", c.count);
    case "name": return words.nameQuestion;
    case "feature": return words.feature[c.label!];
  }
}

function contentFact({ who, told, result }: Inspection, words: Words): string {
  switch (who) {
    case BY_A: return words.changedBy("A");
    case BY_B: return words.changedBy("B");
    case BY_BOTH: return words.changedAlike;
    case STRETCHED: return words.stretched;
    case CONFLICT: return words.disagree;
    default: return result.text.startsWith("=") && result.text !== told[0].text ? words.followed : words.unchanged;
  }
}

/** Everything worth saying about the selected cell, the most important first. */
export function cellFacts(cell: Inspection, conflict: ConflictView | undefined, words: Words): string[] {
  const facts: string[] = [], { choice, facets, note } = cell;
  if (conflict) facts.push(questionOf(conflict, words));
  const chosen = conflict && conflict.id !== cell.id ? undefined : choice;
  if (chosen !== undefined) facts.push(typeof chosen === "object" ? words.typed : words.chosen[chosen]);
  if (cell.address && conflict?.kind !== "cell" && (cell.who !== NOBODY || (cell.told[0].address && !conflict))) facts.push(contentFact(cell, words));
  if (conflict?.kind !== "rows") facts.push(...lineFacts(cell.row.state, "rows", words));
  if (conflict?.kind !== "columns") facts.push(...lineFacts(cell.column.state, "columns", words));
  if (cell.gap && choice === undefined) facts.push(cell.row.places[1] ? words.toFill("A", "B") : words.toFill("B", "A"));
  facets.forEach((list, i) => {
    if (list.length && conflict?.kind !== "format") facts.push(words.formatBy(i ? "B" : "A", list.map((f) => words.facets[f]).join(", ")));
  });
  if (note) facts.push(`${words.note}${words.colon}${note}`);
  return facts;
}
