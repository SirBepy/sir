// The Backlog's read-only lenses: All, Needs input, Rated low, Archived. A lens
// narrows the list to one question ("what waits on me", "what is a delete
// candidate", "what is finished") and shows its count. Pure rules; the panel
// holds the chosen lens and fetches the archived list.

import type { AiBacklog, AiTodoEntry } from "../../../types/ipc.generated";
import { escapeHtml } from "../../../shared/escape-html";

export type Lens = "all" | "needs" | "low" | "archived";

/** A cleanup score at or under this is a delete candidate. A todo never scored
 *  has no `worth` and is in neither bucket. */
export const LOW_WORTH = 4;

export function isRatedLow(t: AiTodoEntry): boolean {
  return t.worth != null && t.worth <= LOW_WORTH;
}

export interface LensCounts {
  needs: number;
  low: number;
  /** null while the archived list is unread, or where the disk is not this one's (phone, mirror). */
  archived: number | null;
}

export function lensCounts(b: AiBacklog | null, archivedTotal: number | null): LensCounts {
  const todos = b?.todos ?? [];
  return { needs: todos.filter((t) => t.needs_input).length, low: todos.filter(isRatedLow).length, archived: archivedTotal };
}

/** `b` narrowed to the lens's live todos. The archived lens has no live rows. */
export function applyLens(b: AiBacklog, lens: Lens): AiBacklog {
  if (lens === "all") return b;
  if (lens === "archived") return { groups: b.groups, todos: [] };
  const keep = lens === "needs" ? (t: AiTodoEntry) => t.needs_input : isRatedLow;
  return { groups: b.groups, todos: b.todos.filter(keep) };
}

const LABELS: ReadonlyArray<[Lens, string]> = [["all", "All"], ["needs", "Needs input"], ["low", "Rated low"], ["archived", "Archived"]];

/** The lens row. `canArchive` is false where `done/` cannot be read. */
export function lensBarHtml(lens: Lens, counts: LensCounts, canArchive: boolean): string {
  const tabs = LABELS.filter(([l]) => l !== "archived" || canArchive)
    .map(([l, label]) => {
      const n = l === "needs" ? counts.needs : l === "low" ? counts.low : l === "archived" ? counts.archived : null;
      const on = l === lens;
      return (
        `<button type="button" class="bl-lens${on ? " is-on" : ""}" data-bl-act="lens" data-bl-v="${l}" role="tab" aria-selected="${on}">` +
        `${escapeHtml(label)}${n == null ? "" : `<small>${n}</small>`}</button>`
      );
    })
    .join("");
  return `<div class="bl-lens-row" role="tablist" aria-label="Backlog view">${tabs}</div>`;
}
