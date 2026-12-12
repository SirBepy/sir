// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-draft-card.ts

// The opened draft card's editor writes to the chat it was opened in, never to the one the Feed shows by the time
// the write goes out, and a store read that was already in flight when a write landed does not put the old text back.

import { describe, it, expect, beforeEach, vi } from "vitest";

const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { FeedDrafts } = await import("../src/views/sessions/chat-dashboard/feed-draft-card.ts");
const { draftCardOf, draftsById } = await import("../src/shared/chat/dashboard/draft-card-model.ts");

const calls = [];
const version = (n, body) => ({ n, body, author: "ai", note: "", created_at: "" });
const draftOf = (body) => ({
  id: "d1", topic: "T", brief: "", receipts: [], state: "needs-you", origin_session_id: "s1", origin_label: "",
  created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
  variants: [{ recipient: "Lenar", handle_n: 1, current: 1, versions: [version(1, body)], person: null, platform: "Shortcut", sent: false }],
});
const cardOf = (body) => draftCardOf({ key: "draft:d1|Lenar", draftId: "d1" }, draftsById([draftOf(body)]));

let sid;
let stored;
let list;
let drafts;

beforeEach(() => {
  document.body.innerHTML = "";
  calls.length = 0;
  resetTransportForTests();
  globalThis.window.__TAURI__ = { core: { invoke: (cmd, args) => { calls.push({ cmd, args }); return Promise.resolve(null); } }, event: { listen: () => Promise.resolve(() => {}) } };
  sid = "s1";
  stored = "Hello Lenar";
  list = document.createElement("div");
  list.innerHTML = `<div class="fd-item" data-fd-item="draft:d1|Lenar"><div class="fd-row"><div class="fd-dr-ed"></div></div></div>`;
  document.body.append(list);
  drafts = new FeedDrafts({ sessionId: () => sid, card: () => cardOf(stored), changed: () => {} });
  drafts.sync(list);
});

const body = () => list.querySelector(".fd-dr-body");
const type = (text) => {
  body().textContent = text;
  body().dispatchEvent(new Event("input", { bubbles: true }));
};

describe("draft editor writes", () => {
  it("writes typed text to the chat it was opened in even when the Feed has moved on", () => {
    type("Hello Lenar, typed");
    sid = "s2";
    drafts.dispose();
    const writes = calls.filter((c) => c.cmd === "set_draft_body");
    expect(writes).toHaveLength(1);
    expect(writes[0].args).toMatchObject({ sessionId: "s1", id: "d1", recipient: "Lenar", body: "Hello Lenar, typed" });
  });

  it("writes nothing for an edit that changed nothing", () => {
    drafts.dispose();
    expect(calls.filter((c) => c.cmd === "set_draft_body")).toHaveLength(0);
  });

  it("flushes typed text when the page hides", () => {
    type("changed before the page went");
    window.dispatchEvent(new Event("pagehide"));
    expect(calls.filter((c) => c.cmd === "set_draft_body")).toHaveLength(1);
  });

  it("a store read that carries the older text does not put it back right after a write landed", async () => {
    type("Hello Lenar, typed");
    drafts.flushAll();
    await vi.waitFor(() => expect(calls.some((c) => c.cmd === "set_draft_body")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    // The read that was out before the write answers late, with the old wording.
    stored = "Hello Lenar";
    drafts.sync(list);
    expect(body().textContent).toBe("Hello Lenar, typed");
  });
});
