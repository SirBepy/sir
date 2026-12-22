// asserts: src/shared/chat/dashboard/feed-contract.ts
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts
// asserts: src/views/settings/subviews/feed/feed.ts

// The Settings > Feed page's data side (pc-2006 R4): what the stored `feed_kinds` map reads as, that every kind has a plain
// label, and that the dashboard hands the map to the Feed with the same cached settings it reads its sections from.

import { describe, it, expect } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { readFileSync } from "node:fs";

const { feedKindsOf, FEED_KIND_LABELS, FEED_KINDS, LOCKED, placement } = await import("../src/shared/chat/dashboard/feed-contract.ts");

describe("feedKindsOf", () => {
  it("reads the stored map and nothing else", () => {
    expect(feedKindsOf({ feed_kinds: { page: "history" } })).toEqual({ page: "history" });
    expect(feedKindsOf({})).toBeNull();
    expect(feedKindsOf(null)).toBeNull();
    expect(feedKindsOf({ feed_kinds: ["page"] })).toBeNull();
    expect(feedKindsOf({ feed_kinds: "page" })).toBeNull();
  });

  it("feeds placement: a stored choice wins for a quiet kind, a locked kind ignores it", () => {
    const stored = feedKindsOf({ feed_kinds: { update: "hidden", question: "hidden" } });
    expect(placement("update", stored)).toBe("hidden");
    expect(placement("question", stored)).toBe("feed");
    expect(placement("page", stored)).toBe("feed");
  });
});

describe("the page's wording", () => {
  it("every kind has a plain label with no setting key in it", () => {
    for (const k of FEED_KINDS) {
      const label = FEED_KIND_LABELS[k];
      expect(label, k).toBeTruthy();
      expect(label, k).not.toMatch(/_|feed_kinds/);
    }
  });

  it("lists eight locked kinds and eight that Joe chooses", () => {
    expect(FEED_KINDS.filter((k) => LOCKED.has(k))).toHaveLength(8);
    expect(FEED_KINDS.filter((k) => !LOCKED.has(k))).toHaveLength(8);
  });
});

describe("the dashboard reads feed_kinds with its snapshot", () => {
  it("builds the Feed input from the cached settings, beside the sections", () => {
    const src = readFileSync("src/views/sessions/chat-dashboard/chat-dashboard.ts", "utf8");
    expect(src).toMatch(/feedKinds: feedKindsOf\(getSettings\(\)\)/);
  });

  it("the page saves into feed_kinds and redraws the open dashboard", () => {
    const src = readFileSync("src/views/settings/subviews/feed/feed.ts", "utf8");
    expect(src).toContain("writeFeedKind(kind");
    const write = readFileSync("src/views/sessions/chat-dashboard/feed-kind-write.ts", "utf8");
    expect(write).toMatch(/feed_kinds: withKind\(feedKindsOf\(s\)/);
    expect(write).toContain("CHAT_VIEW_CHANGED");
  });
});
