// One table for what a Feed card's kind looks like and says (docs/design/feed-kind-icons/decisions.md): its Phosphor icon, its
// plain name, what it means and, where a real row of Joe's shows it, one example. The card's mark, the History line's mark, the
// History filter and Settings > Feed all read this, so no kind can fall to a shared grey icon by accident. Pure data and string
// builders, no DOM.

import type { FeedKind as ContractKind } from "./feed-contract";
import type { TopicKind } from "./topic-kind";

export interface KindMark {
  /** The Phosphor class. */
  icon: string;
  /** The plain name: the tooltip's first line and the History filter's word. */
  word: string;
  /** What the kind is and what Joe does about it, one or two sentences. */
  meaning: string;
  /** A real card of this kind from Joe's own log, shown as "For example". Left out where none is on record. */
  example?: string;
}

export const KIND_MARKS: Readonly<Record<TopicKind, KindMark>> = {
  yes_no: { icon: "ph-seal-question", word: "Yes or no", meaning: "A chat asks a quick question you answer with one tap." },
  question: { icon: "ph-seal-question", word: "Question", meaning: "A chat is waiting for your answer before it goes on." },
  draft: { icon: "ph-paper-plane-tilt", word: "Draft to send", meaning: "Words a chat wrote for you to send to someone." },
  only_you: {
    icon: "ph-hand-pointing", word: "Only you can do this",
    meaning: "A chat is waiting on something no chat can do for you.", example: "Pushed, entry missing",
  },
  look: { icon: "ph-monitor-play", word: "Something to look at", meaning: "A chat opened a page for you to look at." },
  stuck: {
    icon: "ph-warning-octagon", word: "Stuck", meaning: "A chat cannot go on without you.", example: "Stopped without finishing",
  },
  loose: {
    icon: "ph-warning", word: "Left something loose",
    meaning: "A chat finished but its work did not land: not merged, files left uncommitted or a red test run.",
    example: "Built, Joe said Good (not merged)",
  },
  done: { icon: "ph-check-circle", word: "Done", meaning: "A chat reports finished work.", example: "Preview menu is in" },
  finish_notes: {
    icon: "ph-list-checks", word: "A chat finished with notes",
    meaning: "A chat finished and listed what it did not do. Nothing is lost or broken.", example: "Built, committed, not pushed",
  },
  finished: { icon: "ph-flag-checkered", word: "A chat finished cleanly", meaning: "A chat finished and nothing is left for you." },
  release: {
    icon: "ph-rocket-launch", word: "A release that shipped",
    meaning: "The release chat published a version. Open it to read what is new in it.", example: "Released 0.2.176",
  },
  release_failed: { icon: "ph-siren", word: "A release that failed", meaning: "A release did not go out and needs you." },
  app_problem: { icon: "ph-bug", word: "A problem in the app", meaning: "The app itself ran into a problem and needs you." },
  answer: {
    icon: "ph-chat-circle-text", word: "Answer", meaning: "A chat answers a question you asked.", example: "No cookies: CLI reads for both",
  },
  waiting: { icon: "ph-hourglass", word: "Waiting on someone else", meaning: "A chat is waiting on another chat or a ticket, not on you." },
  reminder: { icon: "ph-alarm", word: "Reminder", meaning: "A note you asked to be reminded of, now due." },
  note: {
    icon: "ph-note", word: "Notes from a chat",
    meaning: "Something a chat said on its own: a find, a call or a correction. It asks nothing of you.",
    example: "Pushed pack is the mix; he wants Shogun",
  },
  self_fixed: { icon: "ph-first-aid-kit", word: "A problem that fixed itself", meaning: "Something went wrong and put itself right. Nothing to do." },
  voice_filed: { icon: "ph-microphone", word: "A voice note filed", meaning: "A voice note you recorded was written into your notes." },
};

/** The mark of an unknown kind (an old stored card): the quiet note, never a blank. */
export function markOf(kind: TopicKind): KindMark {
  return KIND_MARKS[kind] ?? KIND_MARKS.note;
}

/** The mark each contract kind (Settings > Feed's rows) draws: the same table, so a setting row and its cards match. */
export const MARK_OF_CONTRACT: Readonly<Record<ContractKind, TopicKind>> = {
  question: "question", answer: "answer", do_this: "only_you", draft: "draft", reminder: "reminder", problem: "stuck",
  release_failed: "release_failed", app_problem: "app_problem", sub_clean: "finished", finish_notes: "finish_notes",
  release_shipped: "release", report: "done", update: "note", page: "look", self_fixed: "self_fixed", voice_filed: "voice_filed",
};

/** How the card menu and its toast name a kind Joe may stop: `noun` in "Stop showing <noun> cards in every project", `lead` as the
 *  subject of "<lead> now go to History". Only a kind with a choice has one (a locked kind has no such menu item). */
export const STOP_COPY: Readonly<Partial<Record<ContractKind, { noun: string; lead: string }>>> = {
  sub_clean: { noun: "finished-cleanly", lead: "Cards for a chat that finished cleanly" },
  finish_notes: { noun: "finished-with-notes", lead: "Cards that finish with notes" },
  release_shipped: { noun: "shipped-release", lead: "Cards for a release that shipped" },
  report: { noun: "finished-work", lead: "Cards for finished work a chat reports" },
  update: { noun: "chat-note", lead: "Notes from a chat" },
  page: { noun: "preview", lead: "Cards for previews a chat opened" },
  self_fixed: { noun: "self-fixed-problem", lead: "Cards for problems that fixed themselves" },
  voice_filed: { noun: "voice-note", lead: "Cards for voice notes filed" },
};

/** The tooltip's pieces as data attributes (`row-tooltip.ts` reads them): name, meaning and the example when there is one. */
export function tipAttrs(kind: TopicKind, esc: (s: string) => string): string {
  const m = markOf(kind);
  return `data-tip-name="${esc(m.word)}" data-tip-meaning="${esc(m.meaning)}"${m.example ? ` data-tip-example="${esc(m.example)}"` : ""}`;
}
