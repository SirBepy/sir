import type { CardReply } from "./types";

// A reply this small is a sentence or two, not a message to read: a slide of its own with a
// "0/N" and a Next press costs more than the words (Joe, 2026-12-09). Anything with a picture, a
// code block, a table, a heading, or past these two budgets keeps its slide.
export const INLINE_REPLY_MAX_LINES = 3;
export const INLINE_REPLY_MAX_CHARS = 240;

/** True when the reply is short and plain enough to sit above question 1 instead of
 *  being a slide in front of it. */
export function replyFitsInline(reply: CardReply | undefined): boolean {
  if (!reply) return false;
  if (reply.preview?.trim()) return false;
  const text = reply.text.trim();
  if (!text || text.length > INLINE_REPLY_MAX_CHARS) return false;
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > INLINE_REPLY_MAX_LINES) return false;
  // Blocks that need room: a fence, a table row, a heading.
  return !lines.some((l) => /^\s*(```|~~~|\||#{1,6}\s)/.test(l));
}

/** The reply that gets a slide of its own, if any. */
export function slideReplyOf(reply: CardReply | undefined): CardReply | undefined {
  return reply && !replyFitsInline(reply) ? reply : undefined;
}

/** The reply drawn inline above question 1, if any. */
export function inlineReplyOf(reply: CardReply | undefined): CardReply | undefined {
  return replyFitsInline(reply) ? reply : undefined;
}
