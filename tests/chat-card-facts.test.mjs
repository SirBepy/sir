// @vitest-environment jsdom
// asserts: src/views/sessions/sidebar-hover-card.ts, src/views/sessions/scheduled-counts.ts, src/views/sessions/chat-status-class.ts

// The card behind a card header's chat name reads its state and its scheduled and held lines
// from state, not from a drawn row (the chat heads that carried them are gone).

import { describe, it, expect, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (cmd) => {
    if (cmd === "schedule_list") {
      return [
        { kind: { type: "message", session_id: "busy-one" }, status: { type: "pending" } },
        { kind: { type: "message", session_id: "busy-one" }, status: { type: "firing" } },
        { kind: { type: "message", session_id: "busy-one" }, status: { type: "sent" } },
        { kind: { type: "message", session_id: "other" }, status: { type: "pending" } },
      ];
    }
    return null;
  }),
}));
vi.mock("../src/shared/ipc", () => ({ invoke }));

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const { rowCardHtml } = await import("../src/views/sessions/sidebar-hover-card.ts");
const { refreshScheduledCounts, scheduledCountFor } = await import("../src/views/sessions/scheduled-counts.ts");
const { state } = await import("../src/views/sessions/state.ts");

const chat = (session_id, over = {}) => ({
  session_id, name: session_id, cwd: "C:/Projects/rodge", project_id: "p", kind: "interactive", model: "claude-sonnet-4-5",
  effort: "medium", busy: false, started_at: "2026-11-05T10:00:00Z", progress: { plan: null, state_since: null }, ...over,
});
const box = (html) => {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
};
const facts = (card) => [...card.querySelectorAll(".hc-fact")].map((f) => f.textContent);

describe("a chat's card facts", () => {
  it("names the held messages from the chat's own row", () => {
    state.sessions = [chat("held-one", { held_count: 2 }), chat("none")];
    expect(facts(box(rowCardHtml("held-one")))).toEqual(["2 held"]);
    expect(box(rowCardHtml("none")).querySelector(".hc-facts")).toBeNull();
  });

  it("names the pending and firing scheduled messages, once the schedule is read", async () => {
    state.sessions = [chat("busy-one", { held_count: 1 }), chat("other")];
    expect(scheduledCountFor("busy-one")).toBe(0);
    refreshScheduledCounts(1_000_000);
    await vi.waitFor(() => expect(scheduledCountFor("busy-one")).toBe(2));
    expect(scheduledCountFor("other")).toBe(1);
    expect(facts(box(rowCardHtml("busy-one")))).toEqual(["2 scheduled", "1 held"]);
    expect(facts(box(rowCardHtml("other")))).toEqual(["1 scheduled"]);
  });

  it("reads the schedule at most once in a few seconds", async () => {
    invoke.mockClear();
    refreshScheduledCounts(1_001_000);
    refreshScheduledCounts(1_002_000);
    expect(invoke).not.toHaveBeenCalled();
    refreshScheduledCounts(1_010_000);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("a chat's card state line", () => {
  it("comes from the chat's state, not from a drawn row", () => {
    state.sessions = [chat("working", { busy: true, progress: { plan: null, state_since: "2026-11-05T10:00:00Z" } })];
    expect(box(rowCardHtml("working")).textContent).toContain("Working");
  });
});
