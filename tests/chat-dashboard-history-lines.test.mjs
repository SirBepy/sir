// asserts: src/shared/chat/dashboard/history-lines.ts, src/shared/chat/dashboard/topic-feed.ts

// The History tab's rules (round 5): which colour a line's icon takes, the newest-first order, the page
// window and the cap on how many cleared topics the Feed keeps.

import { describe, it, expect } from "vitest";
import { HISTORY_MAX, HISTORY_PAGE, historyMarkOf, historyOrder, historyWindow } from "../src/shared/chat/dashboard/history-lines.ts";

const row = (key, at, order, extra = {}) => ({ key, at, order, reason: "Dismissed", ...extra });

describe("History lines", () => {
  it("colours only an answered and a pinned line, and a pin outranks an answer", () => {
    expect(historyMarkOf({ reason: "Dismissed" })).toBe("quiet");
    expect(historyMarkOf({ reason: "Read" })).toBe("quiet");
    expect(historyMarkOf({ reason: null })).toBe("quiet");
    expect(historyMarkOf({ reason: "Answered" })).toBe("answered");
    expect(historyMarkOf({ reason: "You replied" })).toBe("answered");
    expect(historyMarkOf({ reason: "Dismissed", pinned: true })).toBe("pinned");
    expect(historyMarkOf({ reason: "Answered", pinned: true })).toBe("pinned");
  });

  it("orders newest first and breaks a tie by position, without touching the input", () => {
    const rows = [row("old", 1, 0), row("new", 9, 1), row("tieA", 5, 2), row("tieB", 5, 3)];
    expect(historyOrder(rows).map((r) => r.key)).toEqual(["new", "tieB", "tieA", "old"]);
    expect(rows.map((r) => r.key)).toEqual(["old", "new", "tieA", "tieB"]);
  });

  it("shows a page of lines and says how many the next page adds", () => {
    expect(historyWindow(0, 1)).toEqual({ shown: 0, more: 0 });
    expect(historyWindow(HISTORY_PAGE, 1)).toEqual({ shown: HISTORY_PAGE, more: 0 });
    expect(historyWindow(HISTORY_PAGE + 5, 1)).toEqual({ shown: HISTORY_PAGE, more: 5 });
    expect(historyWindow(HISTORY_PAGE * 3, 1)).toEqual({ shown: HISTORY_PAGE, more: HISTORY_PAGE });
    expect(historyWindow(HISTORY_PAGE * 3, 2)).toEqual({ shown: HISTORY_PAGE * 2, more: HISTORY_PAGE });
    expect(historyWindow(HISTORY_PAGE + 5, 2)).toEqual({ shown: HISTORY_PAGE + 5, more: 0 });
  });

  it("keeps a bounded history", () => {
    expect(HISTORY_MAX).toBeGreaterThan(HISTORY_PAGE);
    expect(HISTORY_MAX).toBe(200);
  });
});
