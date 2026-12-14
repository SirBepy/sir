// The reminders as Feed candidates (PLAN-topic-cards.md round 13). A chat sets one with the `remind_me` tool; the daemon's own
// clock turns it into a card when it is due, with no Claude turn (daemon/reminders/). The Feed reads the daemon's list
// (`reminders_list`) and turns each showing reminder into a card here. Pure: no DOM, no daemon.

import { dayLabel, type FeedCandidate, type ReminderRef } from "./feed-model";
import type { TopicCandidate } from "./topic-keys";

/** One reminder as `reminders_list` answers it (the fields the card reads; the daemon's `Reminder` has more). */
export interface ReminderItem {
  id: string;
  text: string;
  /** A short free label of what it is about; empty when the chat gave none. */
  topic: string;
  /** When it was due (ms): the time the card names. */
  due_ms: number;
  /** When the card first showed (ms). Part of the card's key, so a snoozed reminder that shows again is a new card. */
  fired_ms: number;
  /** "fired" shows as a card; "done" is a cleared one the History keeps. */
  state: "fired" | "done";
}

/** What the dashboard's derive reads. */
export interface ReminderSide {
  items: readonly ReminderItem[];
}

/** A text this short is the card's title; a longer one is its body under a plain title, so the title is never cut mid-sentence. */
export const REMINDER_TITLE_MAX = 70;

/** The showing and cleared reminders of one `reminders_list` answer; a pending (snoozed) one is never listed by the daemon. */
export function remindersOf(answer: unknown): ReminderItem[] {
  const list = (answer as { ok?: unknown; reminders?: unknown } | null)?.reminders;
  if (!Array.isArray(list)) return [];
  const out: ReminderItem[] = [];
  for (const raw of list) {
    const r = raw as Partial<Record<keyof ReminderItem, unknown>> | null;
    if (!r || typeof r.id !== "string" || !r.id || (r.state !== "fired" && r.state !== "done")) continue;
    out.push({
      id: r.id, state: r.state,
      text: typeof r.text === "string" ? r.text : "",
      topic: typeof r.topic === "string" ? r.topic : "",
      due_ms: typeof r.due_ms === "number" ? r.due_ms : 0,
      fired_ms: typeof r.fired_ms === "number" ? r.fired_ms : 0,
    });
  }
  return out;
}

/** "Tomorrow 09:00": when it was due, in Joe's own clock. */
export function dueWords(ms: number, now = Date.now()): string {
  if (!ms) return "";
  const time = new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return `${dayLabel(ms, now)} ${time}`;
}

/** The key a reminder's card is stored under: the Feed's marks (dismissed, gone) are written to it. */
export function reminderKey(r: Pick<ReminderItem, "id" | "fired_ms">): string {
  return `reminder:${r.id}:${r.fired_ms}`;
}

function candidateOf(r: ReminderItem, order: number, now: number): TopicCandidate {
  const text = r.text.trim();
  const short = text.length <= REMINDER_TITLE_MAX && !text.includes("\n");
  const ref: ReminderRef = { id: r.id, due: r.due_ms, done: r.state === "done" };
  const about = r.topic.trim() ? `About ${r.topic.trim()}.` : "";
  const when = r.due_ms ? `Set for ${dueWords(r.due_ms, now)}.` : "";
  const base: FeedCandidate = {
    key: reminderKey(r), kind: "other", tone: "border",
    verdict: short ? text : "Reminder",
    text: [short ? "" : text, about, when].filter(Boolean).join("\n"),
    at: r.fired_ms, order, turn: null, writer: { id: null, name: "this chat", own: true }, live: false,
    // A cleared reminder reads "Done" in History even when the marks that cleared it are gone.
    cleared: r.state === "done" ? "Done" : null, contextKey: null,
    topicKind: "reminder", reminder: ref,
  };
  return base;
}

/** The Feed candidates of the reminders: the showing ones, and the cleared ones (kept so a card can be undone and History names it). */
export function reminderCandidates(side: ReminderSide | undefined, chatId: string | null, now = Date.now()): TopicCandidate[] {
  if (!side || !chatId) return [];
  return side.items.map((r, i) => candidateOf(r, i, now));
}
