// What the Feed card needs from the dashboard around it (chat-dashboard.ts builds it, the phone mockup fakes it).

import type { AskPick, FeedRow, TinyRef } from "../../../shared/chat/dashboard/feed-model";
import type { DraftCard } from "../../../shared/chat/dashboard/draft-card-model";
import type { MessageDraft, PreviewMeta, RodgeDraftPointer } from "../../../types/ipc.generated";

export interface FeedDeps {
  sessionId(): string | null;
  /** The project this chat belongs to: its own Feed choices beat Joe's all-projects ones, and "this project only" in the card menu writes there. */
  projectId(): string | null;
  /** The first line of a chat's task, "" until its brief was read (sub-kinds.ts). */
  task(chatId: string): string;
  /** The family's previews, for a preview row's miniature. */
  previews(): readonly PreviewMeta[];
  /** Opens a sub's peek (From <sub> in the Context fold). */
  openSub(subId: string): void;
  /** The dashboard derives again (a mark changed what is live). */
  schedule(): void;
  /** The passes a transcript row gets (code highlight, file and ticket links) on text Joe opened. */
  decorate(root: HTMLElement): void;
  /** After the list's DOM changed: hydrate the preview miniatures. */
  mountPreviews(): void;
  /** Quotes a row in the Composer's strip so Joe's next send answers it. `sent` clears the row once that send went out. */
  /** `answer` set: the typed words answer the card (a tiny yes/no) instead of going to the chat as a message. */
  reply(row: FeedRow, sent: () => void, answer?: (text: string) => void): void;
  /** Keys the old Waiting removals kept in localStorage that the daemon has not been told yet; `done` records the upload. */
  legacy(sessionId: string): { keys: string[]; done(): void };
  /** The drafts store as last read: what a draft card shows and edits (feed-draft-card.ts). */
  drafts(): readonly MessageDraft[];
  /** A draft was written: the dashboard reads the store again. */
  refreshDrafts(): void;
  /** "Ask again" on a draft card: the chat that wrote the draft is asked to look into it again (chat-dashboard.ts routes it and holds it behind a busy chat). */
  askDraft: {
    /** What the note box says under its field: the writer is closed or mid-turn, "" for nothing. */
    hint(card: DraftCard): string;
    /** Resolves false when the ask did not go out. `body` is the wording as it is on screen. */
    send(card: DraftCard, note: string, body: string): Promise<boolean>;
    /** The card's Check: the same chat is asked to check the wording and answer with `write_draft` `checked`; `thenSend` says Joe armed the post. */
    check(card: DraftCard, body: string, thenSend: boolean): Promise<boolean>;
  };
  /** rodge's waiting drafts as last read: pointer rows only, the text is fetched when a card opens (feed-rodge-draft.ts). */
  rodgeDrafts(): readonly RodgeDraftPointer[];
  /** A rodge draft was saved or sent: the dashboard reads rodge's list again. */
  refreshRodge(): void;
  /** The tiny yes/no questions' source: an answer is held for its undo window before it is sent (tiny-source.ts). */
  tiny?: {
    answer(ref: TinyRef, question: string, text: string): { undo: () => boolean };
    /** An option of another chat's ordinary question card, held and sent the same way (the Jarvis Feed). */
    answerPick(pick: AskPick, text: string): { undo: () => boolean };
    /** A secret card's Save (the typed value) or Cancel (null), sent at once and never held (desktop pipe only). */
    answerSecret(pick: AskPick, value: string | null): Promise<boolean>;
  };
  /** True in the Jarvis chat, whose Feed holds every project's cards and leads each with its project's face (feed-face.ts). */
  jarvis?(): boolean;
  /** The reminder cards' source: Done and Snooze go to the daemon at once and `undo` sends the one step back (reminder-source.ts). */
  reminders?: { act(kind: "done" | "snooze", id: string, key: string, chat?: string | null): { undo: () => boolean } };
  /** A put-aside new-chat draft's card (Jarvis Feed): opening it reopens the draft, its x deletes it (pending-flow.ts). */
  parkedDrafts?: { open(id: string): void; discard(id: string): void };
}
