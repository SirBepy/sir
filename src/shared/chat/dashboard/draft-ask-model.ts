// "Ask Claude to look at this draft again" on a draft's Feed card: the words of the ask and where it goes.
// Pure. The prompt around it (the draft's whole text, the write_draft instruction that lands the answer as the next
// version) is `buildRevisionPrompt` in views/sessions/drafts-revise.ts, the same one the Revise presets use; this
// file only holds what is specific to the card's note box.

import type { Instance } from "../../../types/ipc.generated";

/** The longest note the box takes: it is one line, a longer ask belongs in the chat's own message box. */
export const ASK_NOTE_MAX = 300;

/** What the instruction says when the note box was left empty. */
export const ASK_DEFAULT = "Look into this draft again. Re-check it against what can be verified, fix anything wrong or unclear, and tighten it where you can.";

/** The note, one line and trimmed, or "" for nothing worth sending. */
export function cleanNote(note: string): string {
  return note.replace(/\s+/g, " ").trim().slice(0, ASK_NOTE_MAX);
}

/** The instruction that leads the turn: the note's own words when there are any. */
export function askInstruction(note: string): string {
  const n = cleanNote(note);
  return n ? `Look into this draft again and revise it: ${n}` : ASK_DEFAULT;
}

export type AskChat = Pick<Instance, "session_id" | "busy" | "ended_at">;

export interface AskRoute {
  /** The chat the ask goes to: the one that wrote the draft, or this chat when that one is gone. */
  to: string;
  /** What the note box says quietly under the field, "" when nothing is worth saying. */
  hint: string;
  /** The writing chat is gone, so the ask lands in the chat that shows the card. */
  gone: boolean;
  /** The target is mid-turn. Whether the ask is held (the chat on screen: `sendOrStage`) or handed to the daemon at once
   *  (any other chat) is `sendRevision`'s call, so the hint promises neither. */
  busy: boolean;
}

/** Where an ask about a draft goes. `origin` is the chat that wrote it, `here` the chat that shows the card; a writer
 *  that is closed or no longer listed is gone, and the draft's whole text rides in the prompt, so `here` can act on it. */
export function askRoute(originId: string, here: string, chats: readonly AskChat[]): AskRoute {
  const origin = chats.find((c) => c.session_id === originId);
  if (!origin || origin.ended_at) {
    const hereBusy = chats.find((c) => c.session_id === here)?.busy === true;
    return { to: here, gone: true, busy: hereBusy, hint: "The chat that wrote it is closed, so this goes to this chat." };
  }
  return { to: origin.session_id, gone: false, busy: origin.busy, hint: origin.busy ? "That chat is mid-turn, so it may take a moment to get to this." : "" };
}
