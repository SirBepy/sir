// A question card's reply is drawn one of two ways (Joe, 2026-12-15): a sentence or two sits above
// question 1, a finding is the card's own first slide. The tool side (`reply_shape::fits_inline`)
// mirrors this boundary; its own test pins the two budgets together.
import { describe, it, expect } from "vitest";
import {
  INLINE_REPLY_MAX_CHARS,
  INLINE_REPLY_MAX_LINES,
  inlineReplyOf,
  replyFitsInline,
  slideReplyOf,
} from "../src/views/sessions/permission-modal/reply-inline.ts";

describe("reply inline or slide", () => {
  it("one or two plain lines are merged above question 1 and make no slide", () => {
    for (const text of ["Marked the release message as sent.", "First line.\nSecond line."]) {
      const reply = { text };
      expect(replyFitsInline(reply)).toBe(true);
      expect(inlineReplyOf(reply)).toBe(reply);
      expect(slideReplyOf(reply)).toBeUndefined();
    }
  });

  it("a finding with a picture, points, a table, a code block or a heading is its own slide", () => {
    const finding = "**The merge stopped on one file**\n\n- one\n- two\n- three";
    for (const reply of [
      { text: "**Cause: the token is read at start.**", preview: "<div>shot</div>" },
      { text: finding },
      { text: "**A**\n| a | b |" },
      { text: "**A**\n```\ncode\n```" },
      { text: "## The merge stopped\nTwo are in." },
      { text: "x".repeat(INLINE_REPLY_MAX_CHARS + 1) },
    ]) {
      expect(replyFitsInline(reply)).toBe(false);
      expect(slideReplyOf(reply)).toBe(reply);
      expect(inlineReplyOf(reply)).toBeUndefined();
    }
  });

  it("the budget is the one the tool checks", () => {
    expect(INLINE_REPLY_MAX_LINES).toBe(3);
    expect(INLINE_REPLY_MAX_CHARS).toBe(240);
  });

  it("no reply is neither", () => {
    expect(inlineReplyOf(undefined)).toBeUndefined();
    expect(slideReplyOf(undefined)).toBeUndefined();
  });
});
