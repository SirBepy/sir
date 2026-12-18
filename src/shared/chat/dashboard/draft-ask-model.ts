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

const quoted = (text: string): string => text.trim().split("\n").map((l) => `> ${l}`).join("\n");

/** The turn the card's Check sends: look the wording over and answer with `write_draft` `checked`. With `thenSend` the
 *  user already chose to post it on an ok answer (the daemon posts only the wording he armed, unchanged), so a revision
 *  first would only stop the post: the prompt says to flag a problem instead of fixing it. */
export function buildCheckPrompt(t: { handle: string; topic: string; version: number; body: string }, thenSend: boolean): string {
  return [
    `[re: draft ${t.handle} v${t.version} - ${t.topic}] Check`,
    "I edited this draft by hand. Check it against what can be verified (the draft's receipts, the code, git, what I said): facts, names, the ticket it goes on, tone.",
    thenSend
      ? "I will send it as soon as you say it is right, exactly as it stands, so do not revise it first: a changed wording is not sent. "
        + `If it is right, answer with write_draft (action checked, id "${t.handle}", ok true). If anything is wrong, answer ok false with a one-line note saying what; I will fix it or ask you to.`
      : `Answer with write_draft (action checked, id "${t.handle}"): ok true when it is right as it stands, ok false with a one-line note saying what is wrong. `
        + `If you also fix it, write the fix with write_draft (action revise) first, then answer.`,
    "",
    `My version (v${t.version}):`,
    quoted(t.body),
  ].join("\n");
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
