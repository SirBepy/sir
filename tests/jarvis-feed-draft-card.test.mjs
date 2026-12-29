// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-draft-card.ts, src/views/sessions/chat-dashboard/feed-draft-send.ts, src/shared/chat/dashboard/draft-card-model.ts, src/shared/chat/dashboard/jarvis-feed.ts

// A draft another project wrote is a Feed card on the Jarvis chat (Joe, 2026-12-29: "I would have liked if I didn't need to
// [go into the project] ... if I could have just copied it from the feed on Jarvis"). Its draft lives in that project's
// store, so every write the card makes (Send, the sent/unsent state) names the writing chat, never the Jarvis chat.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { FeedDrafts } = await import("../src/views/sessions/chat-dashboard/feed-draft-card.ts");
const { draftCardOf, draftsById } = await import("../src/shared/chat/dashboard/draft-card-model.ts");
const { draftBodyHtml } = await import("../src/views/sessions/chat-dashboard/feed-draft-html.ts");
const { askCandidate } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { SEND_HOLD_MS } = await import("../src/views/sessions/drafts-rodge-send.ts");

const NOW = new Date(2026, 11, 29, 12, 0, 0).getTime();
const KEY = "ask:zng-chat/draft:d1";
const calls = [];
let drafts;
let list;
let stored;

const version = (n, body) => ({ n, body, author: "ai", note: "", created_at: "" });
const variant = (recipient, over = {}) => ({
  recipient, handle_n: 1, current: 1, versions: [version(1, `Hi ${recipient}`)], person: null, platform: "Shortcut", sent: false,
  target: { service: "shortcut", key: "sc-1", id: "1" }, ...over,
});
const draftOf = (variants) => ({
  id: "d1", topic: "T", brief: "", receipts: [], state: "needs-you", origin_session_id: "zng-chat", origin_label: "",
  created_at: "", updated_at: "2026-12-29T11:00:00Z", seen_by_origin: true, variants,
});
const ask = { id: "zng-chat/draft:d1", chatId: "zng-chat", projectId: "zng", kind: "draft", title: "T", text: "Lenar", ageMs: 1, rank: 1, at: NOW, sourceId: "d1", cwd: "C:/zng", projectName: "zng", machineId: null, openId: "zng-main" };
const row = () => ({ ...askCandidate(ask), key: KEY });
const cardOf = () => draftCardOf(row(), draftsById([stored]));

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<div id="toastStack"></div>`;
  calls.length = 0;
  resetTransportForTests();
  globalThis.window.__TAURI__ = {
    core: { invoke: (cmd, args) => { calls.push({ cmd, args }); return Promise.resolve(cmd === "send_message_draft" ? { ok: true, sent: true } : null); } },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  stored = draftOf([variant("Lenar")]);
  list = document.createElement("div");
  document.body.append(list);
  // The Jarvis chat's own id is never the draft's store: the host answers per card.
  drafts = new FeedDrafts({ sessionId: (key) => (key === KEY ? "zng-chat" : "jarvis-chat"), card: () => cardOf(), changed: () => {} });
  list.innerHTML = `<div class="fd-item" data-fd-item="${KEY}"><div class="fd-row">${draftBodyHtml(row(), cardOf(), false, (s) => s)}</div></div>`;
  drafts.sync(list);
});

afterEach(() => {
  drafts.dispose();
  vi.useRealTimers();
});

describe("a project's draft on the Jarvis Feed", () => {
  it("draws as a draft card with its wording's buttons (the store row is found by the ask's draft id)", () => {
    expect(cardOf()?.body).toBe("Hi Lenar");
    expect(list.querySelector("[data-act='fd-dr-send']")).not.toBeNull();
  });

  it("Send posts through the writing chat's id", async () => {
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    const sent = calls.filter((c) => c.cmd === "send_message_draft");
    expect(sent).toHaveLength(1);
    expect(sent[0].args.sessionId).toBe("zng-chat");
  });

  it("marking it copied or not sent writes to the writing chat's store", async () => {
    await drafts.setState(KEY, "copied");
    const write = calls.find((c) => c.cmd === "set_draft_state");
    expect(write.args).toMatchObject({ sessionId: "zng-chat", id: "d1", next: "copied" });
  });

  it("shows the first unsent wording of a draft with several recipients, not the first one", () => {
    stored = draftOf([variant("Sent already", { sent: true }), variant("Lenar")]);
    expect(cardOf()?.recipient).toBe("Lenar");
    expect(cardOf()?.body).toBe("Hi Lenar");
  });
});
