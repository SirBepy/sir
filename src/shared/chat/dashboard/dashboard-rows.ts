// Row helpers the Plan and the Feed derives share: what a row is (Joe's own, an open question, a turn status), where the last row
// of a kind sits, and a row's time. Pure, so dashboard-plan and the Feed derive can both use them without importing each other.

import type { RenderedMessage } from "../chat-classifiers";
import { TURN_STATUS_TOOL } from "./plan-record";
import { stripAuqAnswerBlock, stripAuqExtraBlock } from "../chat-event-to-message";
import { toMs } from "./answers-model";
import { SUBCARD_TOOL, subCardRow, type SubCardEntry } from "../subchat-cards";

/** Something Joe typed himself: not a peer's relayed message, and not only the
 *  machine-written answer to a question card. */
export function isJoeMessage(m: RenderedMessage): boolean {
  if (m.kind !== "user" || m.authorSessionId) return false;
  const rest = stripAuqExtraBlock(stripAuqAnswerBlock(m.content ?? []));
  return rest.some((b) => b.type === "image" || (b.type === "text" && b.text.trim() !== ""));
}

/** An ask_user_question card still waiting for Joe. */
export function isOpenQuestion(m: RenderedMessage): boolean {
  return m.kind === "question" && m.text === undefined && !m.failed;
}

/** The status a report_turn_status row set; a refused one set none. */
export function turnStatusOf(m: RenderedMessage): string | null {
  if (m.kind !== "tool_use" || m.tool !== TURN_STATUS_TOOL || m.failed) return null;
  const s = (m.input as { status?: unknown } | null)?.status;
  return typeof s === "string" ? s : null;
}

export function lastIndexWhere(msgs: readonly RenderedMessage[], pred: (m: RenderedMessage, i: number) => boolean, from = msgs.length - 1): number {
  for (let i = from; i >= 0; i--) if (pred(msgs[i]!, i)) return i;
  return -1;
}

/** A row's time in ms (history rows carry seconds; `toMs` reads both). */
export function rowMs(m: RenderedMessage): number {
  return toMs(m.ts);
}

/** A report counts once the turn that sent it closed. A chat that never calls
 *  report_turn_status (an old or external one) has no closing signal, so its
 *  report counts at once. */
export function reportClosed(msgs: readonly RenderedMessage[], r: number): boolean {
  if (!msgs.some((m) => turnStatusOf(m) !== null)) return true;
  for (let i = r + 1; i < msgs.length; i++) {
    const s = turnStatusOf(msgs[i]!);
    if (s !== null && s !== "working") return true;
  }
  return false;
}

// subCardRow builds a fresh row per call; cardHtml caches its HTML per row object.
const poolRows = new WeakMap<SubCardEntry, RenderedMessage>();
export function poolRow(e: SubCardEntry): RenderedMessage | null {
  let row = poolRows.get(e);
  if (!row) {
    const built = subCardRow({ tool_name: SUBCARD_TOOL, input: e });
    if (!built) return null;
    row = built;
    poolRows.set(e, row);
  }
  return row;
}
