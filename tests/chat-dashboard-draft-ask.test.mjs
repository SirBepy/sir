// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/draft-ask-model.ts, src/views/sessions/chat-dashboard/feed-draft-card.ts, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/views/sessions/chat-dashboard/feed-menu.ts

// "Ask again" on a draft's Feed card: the model's words and routing, the note box in the opened card, and the menu entry.

import { describe, it, expect, beforeEach, vi } from "vitest";

const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { FeedDrafts } = await import("../src/views/sessions/chat-dashboard/feed-draft-card.ts");
const { draftCardOf, draftsById } = await import("../src/shared/chat/dashboard/draft-card-model.ts");
const { askInstruction, askRoute, cleanNote, ASK_DEFAULT, ASK_NOTE_MAX } = await import("../src/shared/chat/dashboard/draft-ask-model.ts");
const { buildRevisionPrompt } = await import("../src/views/sessions/drafts-revise.ts");
const { feedMenuItems } = await import("../src/views/sessions/chat-dashboard/feed-menu.ts");

describe("draft ask model", () => {
  it("a note leads the instruction in its own words, an empty one asks for a fresh look", () => {
    expect(askInstruction("  make it\n shorter ")).toBe("Look into this draft again and revise it: make it shorter");
    expect(askInstruction("   ")).toBe(ASK_DEFAULT);
    expect(askInstruction("")).toBe(ASK_DEFAULT);
  });

  it("a note is one line and capped", () => {
    expect(cleanNote("a\n\nb   c")).toBe("a b c");
    expect(cleanNote("x".repeat(ASK_NOTE_MAX + 50))).toHaveLength(ASK_NOTE_MAX);
  });

  it("the turn tells Claude to write the answer back as a new version of this draft", () => {
    const text = buildRevisionPrompt(
      { topic: "Fix shipped", handle: "#1", version: 5, body: "Hello", selection: "" },
      askInstruction("make it shorter"),
    );
    expect(text).toContain("make it shorter");
    expect(text).toContain("write_draft (action revise, id \"#1\")");
    expect(text).toContain("> Hello");
  });

  const chat = (session_id, extra = {}) => ({ session_id, busy: false, ended_at: null, ...extra });

  it("goes to the chat that wrote the draft, with nothing to say while it is idle", () => {
    expect(askRoute("w", "here", [chat("w"), chat("here")])).toEqual({ to: "w", hint: "", gone: false, busy: false });
  });

  it("says so, quietly, when the writer is mid-turn, without promising how it is held", () => {
    const r = askRoute("w", "here", [chat("w", { busy: true }), chat("here")]);
    expect(r).toMatchObject({ to: "w", gone: false, busy: true });
    expect(r.hint).toMatch(/mid-turn/);
  });

  it("falls back to this chat when the writer is closed or no longer listed", () => {
    for (const chats of [[chat("w", { ended_at: "2026-12-15T10:00:00Z" }), chat("here")], [chat("here")]]) {
      const r = askRoute("w", "here", chats);
      expect(r).toMatchObject({ to: "here", gone: true });
      expect(r.hint).toMatch(/closed/);
    }
  });
});

describe("the menu offers Ask Claude to look again on a store draft only", () => {
  const base = { live: false, pinned: false, muted: false };
  const ids = (row) => feedMenuItems(row).map((i) => i.id);

  it("a draft card has it, right after Reply", () => {
    expect(ids({ ...base, kind: "draft" })).toEqual(["reply", "ask", "pin", "mute", "dismiss"]);
  });

  it("other cards, rodge's Gmail drafts and legacy recap cards do not", () => {
    expect(ids({ ...base, kind: "report" })).not.toContain("ask");
    expect(ids({ ...base, kind: "draft", rodgeId: "r1" })).not.toContain("ask");
    expect(ids({ ...base, kind: "draft", sources: [{}] })).not.toContain("ask");
  });
});

const version = (n, body) => ({ n, body, author: "ai", note: "", created_at: "" });
const draft = {
  id: "d1", topic: "T", brief: "", receipts: [], state: "needs-you", origin_session_id: "w", origin_label: "",
  created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
  variants: [{ recipient: "Lenar", handle_n: 1, current: 2, versions: [version(1, "one"), version(2, "Hello Lenar")], person: null, platform: "Shortcut", sent: false }],
};
const card = () => draftCardOf({ key: "draft:d1|Lenar", draftId: "d1" }, draftsById([draft]));

let list;
let drafts;
let send;
let hint;

function mount(withAsk = true) {
  document.body.innerHTML = "";
  list = document.createElement("div");
  list.innerHTML = `<div class="fd-item" data-fd-item="draft:d1|Lenar"><div class="fd-row"><div class="fd-dr-ed"></div></div></div>`;
  document.body.append(list);
  drafts = new FeedDrafts({
    sessionId: () => "here", card, changed: () => {},
    ...(withAsk ? { ask: { hint: () => hint, send: (c, note, body) => send(c, note, body) } } : {}),
  });
  drafts.sync(list);
}

const q = (sel) => list.querySelector(sel);

beforeEach(() => {
  resetTransportForTests();
  globalThis.window.__TAURI__ = { core: { invoke: () => Promise.resolve(null) }, event: { listen: () => Promise.resolve(() => {}) } };
  send = vi.fn(() => Promise.resolve(true));
  hint = "";
  mount();
});

describe("the opened card's ask-again note box", () => {
  it("has a button beside the version chip and a closed, inert note box", () => {
    const bar = q(".fd-dr-bar");
    expect(bar.querySelector(".fd-dr-vwrap + .fd-dr-askbtn")).not.toBeNull();
    expect(q(".fd-dr-askbtn").getAttribute("aria-expanded")).toBe("false");
    expect(q(".fd-dr-ask").hasAttribute("inert")).toBe(true);
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(false);
  });

  it("a host that cannot send draws no button and no box", () => {
    mount(false);
    expect(q(".fd-dr-askbtn")).toBeNull();
    expect(q(".fd-dr-ask")).toBeNull();
  });

  it("the button opens the box and focuses its field, a second press closes it", () => {
    q("[data-dr-ask]").click();
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(true);
    expect(q(".fd-dr-ask").hasAttribute("inert")).toBe(false);
    expect(q(".fd-dr-askbtn").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(q("[data-dr-ask-field]"));
    q("[data-dr-ask]").click();
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(false);
    expect(q(".fd-dr-ask").hasAttribute("inert")).toBe(true);
  });

  it("shows the host's hint under the field (the writer is closed or busy)", () => {
    hint = "The chat that wrote it is closed, so this goes to this chat.";
    q("[data-dr-ask]").click();
    expect(q("[data-dr-ask-hint]").textContent).toBe(hint);
  });

  it("Enter sends the note with the wording on screen, then the box closes and empties", async () => {
    q("[data-dr-ask]").click();
    const field = q("[data-dr-ask-field]");
    field.value = "make it shorter";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const [sentCard, note, body] = send.mock.calls[0];
    expect(sentCard.draft.id).toBe("d1");
    expect(note).toBe("make it shorter");
    expect(body).toBe("Hello Lenar");
    await vi.waitFor(() => expect(q(".fd-dr-ask").classList.contains("open")).toBe(false));
    expect(field.value).toBe("");
    // The only sign the ask went out: the button's icon.
    expect(q(".fd-dr-askbtn i").classList.contains("ph-check")).toBe(true);
  });

  it("the send button sends too, and an empty note is allowed", async () => {
    q("[data-dr-ask]").click();
    q("[data-dr-ask-send]").click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][1]).toBe("");
  });

  it("a send that did not go out keeps the note and the box open", async () => {
    send = vi.fn(() => Promise.resolve(false));
    q("[data-dr-ask]").click();
    const field = q("[data-dr-ask-field]");
    field.value = "again";
    q("[data-dr-ask-send]").click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(field.value).toBe("again");
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(true);
    expect(q("[data-dr-ask-send]").disabled).toBe(false);
  });

  it("a send that throws gives the button back, keeps the note and the box open", async () => {
    send = vi.fn(() => Promise.reject(new Error("boom")));
    vi.spyOn(console, "error").mockImplementation(() => {});
    q("[data-dr-ask]").click();
    const field = q("[data-dr-ask-field]");
    field.value = "again";
    q("[data-dr-ask-send]").click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(q("[data-dr-ask-send]").disabled).toBe(false));
    expect(field.value).toBe("again");
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(true);
  });

  it("after a send the focus goes to the Ask again button, not the page", async () => {
    q("[data-dr-ask]").click();
    q("[data-dr-ask-field]").focus();
    q("[data-dr-ask-send]").click();
    await vi.waitFor(() => expect(q(".fd-dr-ask").classList.contains("open")).toBe(false));
    expect(document.activeElement).toBe(q(".fd-dr-askbtn"));
  });

  it("each card's note box has its own id and its button points at it", () => {
    const id = q(".fd-dr-ask").id;
    expect(id).toMatch(/^fd-dr-ask-d1-Lenar$/);
    expect(q(".fd-dr-askbtn").getAttribute("aria-controls")).toBe(id);
  });

  it("an ask for a row the store has no card for is not kept for a later open", () => {
    document.body.innerHTML = "";
    list = document.createElement("div");
    list.innerHTML = `<div class="fd-item" data-fd-item="draft:d1|Lenar"><div class="fd-row"></div></div>`;
    document.body.append(list);
    let known = false;
    drafts = new FeedDrafts({ sessionId: () => "here", card: () => (known ? card() : null), changed: () => {}, ask: { hint: () => "", send: () => Promise.resolve(true) } });
    drafts.askAgain("draft:d1|Lenar");
    known = true;
    list.querySelector(".fd-row").innerHTML = `<div class="fd-dr-ed"></div>`;
    drafts.sync(list);
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(false);
  });

  it("Escape closes only the box and does not reach the document", () => {
    q("[data-dr-ask]").click();
    const seen = vi.fn();
    document.addEventListener("keydown", seen);
    q("[data-dr-ask-field]").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(false);
  });

  it("the menu's Ask again opens the note box once the card's editor is mounted", () => {
    // A closed card: no editor yet, so the ask waits for the one the open will mount.
    document.body.innerHTML = "";
    list = document.createElement("div");
    list.innerHTML = `<div class="fd-item" data-fd-item="draft:d1|Lenar"><div class="fd-row"></div></div>`;
    document.body.append(list);
    drafts = new FeedDrafts({ sessionId: () => "here", card, changed: () => {}, ask: { hint: () => "", send: () => Promise.resolve(true) } });
    drafts.askAgain("draft:d1|Lenar");
    list.querySelector(".fd-row").innerHTML = `<div class="fd-dr-ed"></div>`;
    drafts.sync(list);
    expect(q(".fd-dr-ask").classList.contains("open")).toBe(true);
  });
});
