// @vitest-environment jsdom

// asserts: src/shared/phone-swipe.ts
// The screen swipe's decisions that need no finger: which screen a drag brings in, and when a release commits.

import { describe, it, expect } from "vitest";

const { neighbourOf, swipeOrder, commits, COMMIT_SHARE, FLING_PX_MS, EDGE_PX, LOCK_PX } = await import("../src/shared/phone-swipe.ts");

describe("phone swipe: which screen a drag brings in", () => {
  const all = swipeOrder(true);

  it("goes in bar order, Chats then Record then Dashboard", () => {
    expect(all).toEqual(["sessions", "voice", "dashboard"]);
  });

  it("a finger moving left brings in the next screen along the bar, moving right the one before", () => {
    expect(neighbourOf("sessions", -1, all)).toBe("voice");
    expect(neighbourOf("voice", -1, all)).toBe("dashboard");
    expect(neighbourOf("dashboard", 1, all)).toBe("voice");
    expect(neighbourOf("voice", 1, all)).toBe("sessions");
  });

  it("has nothing past either end", () => {
    expect(neighbourOf("sessions", 1, all)).toBeNull();
    expect(neighbourOf("dashboard", -1, all)).toBeNull();
  });

  it("skips Record where the app cannot run it", () => {
    const two = swipeOrder(false);
    expect(two).toEqual(["sessions", "dashboard"]);
    expect(neighbourOf("sessions", -1, two)).toBe("dashboard");
    expect(neighbourOf("dashboard", 1, two)).toBe("sessions");
  });

  it("knows no neighbour of a screen outside the bar", () => {
    expect(neighbourOf("settings", -1, all)).toBeNull();
  });
});

describe("phone swipe: when a release commits", () => {
  const W = 400;

  it("commits at 30% of the width toward the neighbour, not before", () => {
    expect(COMMIT_SHARE).toBe(0.3);
    expect(commits(-120, 0, -1, W)).toBe(true);
    expect(commits(-119, 0, -1, W)).toBe(false);
    expect(commits(120, 0, 1, W)).toBe(true);
    expect(commits(119, 0, 1, W)).toBe(false);
  });

  it("a fling commits a short drag, only toward the neighbour", () => {
    expect(commits(-40, -(FLING_PX_MS + 0.1), -1, W)).toBe(true);
    expect(commits(-40, -(FLING_PX_MS - 0.1), -1, W)).toBe(false);
    // A fast flick back the other way is no fling for this side.
    expect(commits(-40, FLING_PX_MS + 0.5, -1, W)).toBe(false);
  });

  it("a flick of a thumb tip is not a fling", () => {
    expect(commits(-10, -2, -1, W)).toBe(false);
  });

  it("a drag that came back past its start never commits", () => {
    expect(commits(30, -2, -1, W)).toBe(false);
    expect(commits(0, 0, 1, W)).toBe(false);
  });

  it("keeps the edge and lock distances the other gestures expect", () => {
    // feed-swipe.ts locks at 8 px: this one waits past it, so a Feed card always claims its drag first.
    expect(LOCK_PX).toBeGreaterThan(8);
    expect(EDGE_PX).toBe(24);
  });
});
