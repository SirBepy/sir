// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-draft-send.ts, src/views/sessions/chat-dashboard/feed-draft-card.ts, src/views/sessions/chat-dashboard/feed-draft-html.ts

// The draft card's Send: a press starts a hold in which the button reads Undo, nothing is posted until the hold ends,
// Undo, an edit, a changed draft or the chat leaving cancel it, a post carries one message id per press, and a refusal
// is shown as the daemon's own sentence while the card stays unsent.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { FeedDrafts } = await import("../src/views/sessions/chat-dashboard/feed-draft-card.ts");
const { draftCardOf, draftsById } = await import("../src/shared/chat/dashboard/draft-card-model.ts");
const { draftBodyHtml } = await import("../src/views/sessions/chat-dashboard/feed-draft-html.ts");
const { SEND_HOLD_MS } = await import("../src/views/sessions/drafts-rodge-send.ts");

const calls = [];
let answer;
let stored;
let list;
let drafts;
let changed;
const KEY = "draft:d1|Lenar";

const version = (n, body) => ({ n, body, author: "ai", note: "", created_at: "" });
const draftOf = (over = {}) => ({
  id: "d1", topic: "T", brief: "", receipts: [], state: "needs-you", origin_session_id: "s1", origin_label: "",
  created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
  variants: [{
    recipient: "Lenar", handle_n: 1, current: 1, versions: [version(1, "Fixed.")], person: null, platform: "Shortcut", sent: false,
    target: { service: "shortcut", key: "sc-1234", id: "1234" }, ...over,
  }],
});
const cardOf = () => draftCardOf({ key: KEY, draftId: "d1" }, draftsById([stored]));
const draw = (open = false) => {
  list.innerHTML = `<div class="fd-item" data-fd-item="${KEY}"><div class="fd-row">${draftBodyHtml({ key: KEY }, cardOf(), open, (s) => s)}</div></div>`;
  drafts.sync(list);
};
const button = () => list.querySelector("[data-act='fd-dr-send']");
const sends = () => calls.filter((c) => c.cmd === "send_message_draft");

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<div id="toastStack"></div>`;
  calls.length = 0;
  answer = () => Promise.resolve({ ok: true, sent: true });
  resetTransportForTests();
  globalThis.window.__TAURI__ = {
    core: { invoke: (cmd, args) => { calls.push({ cmd, args }); return cmd === "send_message_draft" ? answer() : Promise.resolve(null); } },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  stored = draftOf();
  changed = vi.fn();
  list = document.createElement("div");
  document.body.append(list);
  drafts = new FeedDrafts({ sessionId: () => "s1", card: () => cardOf(), changed });
  draw();
});

afterEach(() => {
  drafts.dispose();
  vi.useRealTimers();
});

describe("draft card Send", () => {
  it("a press holds first: the button reads Undo with the seconds left and nothing is posted", () => {
    expect(button().textContent).toContain("Send");
    drafts.send(KEY);
    expect(button().textContent).toContain("Undo");
    expect(button().textContent).toContain(`Sending in ${SEND_HOLD_MS / 1000} s`);
    vi.advanceTimersByTime(SEND_HOLD_MS - 1000);
    expect(button().textContent).toContain("Sending in 1 s");
    expect(sends()).toHaveLength(0);
  });

  it("at the end of the hold one call goes out with the shown version, one message id and the draft's own words by id only", async () => {
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(1);
    const a = sends()[0].args;
    expect(a).toMatchObject({ sessionId: "s1", id: "d1", recipient: "Lenar", version: 1, ticket: "sc-1234" });
    expect(a.clientMsgId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // The wording is the daemon's to read: the page never sends it.
    expect(JSON.stringify(a)).not.toContain("Fixed.");
    expect(changed).toHaveBeenCalled();
  });

  it("Undo cancels: no call ever goes out and the button is Send again", async () => {
    drafts.send(KEY);
    vi.advanceTimersByTime(5000);
    drafts.send(KEY);
    expect(button().textContent).toContain("Send");
    expect(button().textContent).not.toContain("Undo");
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS * 2);
    expect(sends()).toHaveLength(0);
  });

  it("a redraw of the row during the hold keeps the Undo look", () => {
    drafts.send(KEY);
    vi.advanceTimersByTime(3000);
    draw();
    expect(button().textContent).toContain("Undo");
    expect(button().textContent).toContain(`Sending in ${SEND_HOLD_MS / 1000 - 3} s`);
  });

  it("opening the card for editing, a newer version or a sent draft cancels the hold", async () => {
    drafts.send(KEY);
    draw(true);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(0);

    draw();
    drafts.send(KEY);
    stored = draftOf({ current: 2, versions: [version(1, "Fixed."), version(2, "Fixed, edited.")] });
    draw();
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(0);

    stored = draftOf();
    draw();
    drafts.send(KEY);
    stored = { ...draftOf(), state: "copied" };
    draw();
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(0);
  });

  it("an in-place edit that keeps the version number cancels the hold too", async () => {
    drafts.send(KEY);
    stored = draftOf({ versions: [version(1, "Fixed, then touched up.")] });
    draw();
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(0);
  });

  it("a hold whose card left the list, or whose ticket changed, is cancelled instead of firing unseen", async () => {
    drafts.send(KEY);
    list.innerHTML = "";
    drafts.sync(list);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(0);

    draw();
    drafts.send(KEY);
    stored = draftOf({ target: { service: "shortcut", key: "sc-9999", id: "9999" } });
    draw();
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(0);
  });

  it("an answer that says the sent mark was not stored tells Joe not to send it again", async () => {
    answer = () => Promise.resolve({ ok: true, sent: true, marked: false });
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(1);
    expect(document.getElementById("toastStack")?.textContent ?? "").toContain("Do not send it again");
  });

  it("the Feed detaching while the post is on its way still shows the outcome", async () => {
    let resolve;
    answer = () => new Promise((r) => { resolve = r; });
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    drafts.dispose();
    resolve({ ok: true, sent: true, marked: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(document.getElementById("toastStack")?.textContent ?? "").toContain("Do not send it again");
    expect(changed).not.toHaveBeenCalled();
  });

  it("the chat leaving during the hold sends nothing", async () => {
    drafts.send(KEY);
    drafts.dispose();
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS * 2);
    expect(sends()).toHaveLength(0);
  });

  it("the Feed disposes the sends on every detach and reuses them: a press after that still posts, and a refusal still shows", async () => {
    drafts.dispose();
    draw();
    answer = () => Promise.reject(new Error("Shortcut answered 422. Nothing was sent."));
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(1);
    expect(button().textContent).toContain("Send");
    expect(button().textContent).not.toContain("Sending...");
  });

  it("a hold that wakes long after its end (the PC slept) is cancelled, not sent", async () => {
    drafts.send(KEY);
    // The timer did not run: the clock jumps past the end plus the late window, then one tick fires.
    vi.setSystemTime(Date.now() + SEND_HOLD_MS + 60_000);
    await vi.advanceTimersByTimeAsync(300);
    expect(sends()).toHaveLength(0);
    expect(button().textContent).toContain("Send");
  });

  it("a refusal gives the button back and leaves the card unsent; a second press makes a new message id", async () => {
    answer = () => Promise.reject(new Error("Shortcut answered 422. Nothing was sent."));
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(1);
    expect(button().textContent).toContain("Send");
    expect(button().textContent).not.toContain("Undo");
    expect(changed).not.toHaveBeenCalled();
    answer = () => Promise.resolve({ ok: true, sent: true });
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(sends()).toHaveLength(2);
    expect(sends()[1].args.clientMsgId).not.toBe(sends()[0].args.clientMsgId);
  });

  it("a press on a card with no ticket target does nothing", () => {
    stored = draftOf({ target: null });
    draw();
    expect(button()).toBeNull();
    drafts.send(KEY);
    expect(sends()).toHaveLength(0);
  });

  it("a press while the post is on its way does not start a second one", async () => {
    let resolve;
    answer = () => new Promise((r) => { resolve = r; });
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS + 300);
    expect(button().textContent).toContain("Sending...");
    drafts.send(KEY);
    await vi.advanceTimersByTimeAsync(SEND_HOLD_MS * 2);
    expect(sends()).toHaveLength(1);
    resolve({ ok: true, sent: true });
  });
});
