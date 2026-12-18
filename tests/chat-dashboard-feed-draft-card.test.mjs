// asserts: src/shared/chat/dashboard/draft-card-model.ts, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/views/sessions/chat-dashboard/feed-draft-card.ts

// Round 9 of the living topic cards: a draft's Feed card as data and as markup. The model reads the drafts
// store down to what the card draws (recipient, version, version list, sent), and the markup has three looks:
// closed, opened (the editor's empty place) and sent.

import { describe, it, expect } from "vitest";

const { draftCardOf, draftsById, recipientOfKey } = await import("../src/shared/chat/dashboard/draft-card-model.ts");
const { draftBodyHtml, draftSentMetaHtml, draftBarHtml, draftFootHtml } = await import("../src/views/sessions/chat-dashboard/feed-draft-html.ts");

const version = (n, body, author = "ai", note = "") => ({ n, body, author, note, created_at: "" });
const variant = (recipient, versions, over = {}) => ({
  recipient, handle_n: 1, current: versions.at(-1).n, versions, person: null, platform: "Shortcut", sent: false, ...over,
});
const draft = (variants, over = {}) => ({
  id: "d1", topic: "Fix shipped", brief: "", receipts: [], variants, state: "needs-you",
  origin_session_id: "s1", origin_label: "", created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true, ...over,
});
const LENAR = variant("Lenar Rakhmatulin", [version(1, "first", "ai", "First pass"), version(2, "mine", "user"), version(3, "**third**", "ai", "Shorter")]);
const row = (over = {}) => ({ key: "draft:d1|Lenar Rakhmatulin", draftId: "d1", draftRecipient: "Lenar Rakhmatulin #1", ...over });
const plain = (md) => md.replace(/\*/g, "");

describe("draftCardOf", () => {
  it("reads the shown version, who it is for and the version list newest first", () => {
    const card = draftCardOf(row(), draftsById([draft([LENAR])]));
    expect(card).toMatchObject({ recipient: "Lenar Rakhmatulin", platform: "Shortcut", body: "**third**", version: 3, sent: false });
    expect(card.versions.map((v) => [v.n, v.note, v.mine, v.current])).toEqual([
      [3, "Shorter", false, true], [2, "Your edit", true, false], [1, "First pass", false, false],
    ]);
  });

  it("follows the version the store points at, not the newest", () => {
    const card = draftCardOf(row(), draftsById([draft([{ ...LENAR, current: 1 }])]));
    expect(card.body).toBe("first");
    expect(card.versions.find((v) => v.current).n).toBe(1);
  });

  it("picks the wording named by the card's newest key when a draft has several recipients", () => {
    const bruno = variant("Bruno", [version(1, "hey bruno")]);
    const d = draft([LENAR, bruno]);
    expect(draftCardOf(row({ key: "draft:d1|Bruno" }), draftsById([d])).body).toBe("hey bruno");
    expect(draftCardOf(row({ key: "draft:d1", headKey: "draft:d1|Bruno" }), draftsById([d])).recipient).toBe("Bruno");
    expect(recipientOfKey("draft:d1|Bruno")).toBe("Bruno");
    expect(recipientOfKey("draft:d1")).toBe("");
  });

  it("is sent once the draft is copied or its wording was posted, and null while the store lacks the draft", () => {
    expect(draftCardOf(row(), draftsById([draft([LENAR], { state: "copied" })])).sent).toBe(true);
    expect(draftCardOf(row(), draftsById([draft([{ ...LENAR, sent: true }])])).sent).toBe(true);
    expect(draftCardOf(row(), draftsById([]))).toBeNull();
    expect(draftCardOf(row({ draftId: null }), draftsById([draft([LENAR])]))).toBeNull();
  });
});

describe("draft card markup", () => {
  const card = () => draftCardOf(row(), draftsById([draft([LENAR])]));

  it("closed: the brand mark, ticket and person, the words as a button that opens the editor, and Copy alone", () => {
    const target = { service: "shortcut", key: "sc-1234", id: "1234" };
    const c = draftCardOf(row(), draftsById([draft([{ ...LENAR, target, person_name: "Lenar R." }])]));
    expect(c).toMatchObject({ ticket: "sc-1234", person: "Lenar R." });
    const html = draftBodyHtml(row(), c, false, plain);
    expect(html).toContain('title="Shortcut comment"');
    expect(html).toContain("svc-mark-shortcut");
    expect(html).not.toContain("<svg");
    expect(html).toContain('<b class="fd-dr-ticket">sc-1234</b><span class="fd-dr-person">Lenar R.</span>');
    expect(html).toMatch(/class="fd-dr-text" role="button" tabindex="0"[^>]*>third</);
    expect(html).not.toContain("fd-dr-ver");
    // A Shortcut ticket the daemon can post on: Send is the main button, and Copy stays in the opened bar.
    expect(c.canSend).toBe(true);
    expect(html).toContain('data-act="fd-dr-send"');
    expect(html).not.toContain('data-act="fd-dr-copy"');
    for (const act of ["fd-dr-sent", "fd-dr-open"]) expect(html).not.toContain(`data-act="${act}"`);
    expect(html).not.toContain("fd-dr-ed");
  });

  it("Send only where a ticket the daemon can post on is named: a draft with no target, a sent one and a peer's card have no Send, and no closed card has Copy", () => {
    const plainDraft = draftCardOf(row(), draftsById([draft([LENAR])]));
    expect(plainDraft.canSend).toBe(false);
    // Copy marks the draft sent, so it is not on a card whose wording has not been read: the closed card has no button at all,
    // and the opened bar and bottom row carry Copy.
    const closedPlain = draftBodyHtml(row(), plainDraft, false, plain);
    expect(closedPlain).not.toContain("fd-dr-copy");
    expect(closedPlain).not.toContain("fd-dr-send");
    expect(closedPlain).not.toContain("fd-dr-acts");
    expect(draftBarHtml(plainDraft, false)).toContain('data-act="fd-dr-copy"');
    expect(draftFootHtml(plainDraft, false)).toContain('data-act="fd-dr-copy"');
    const target = { service: "linear", key: "REV-7345", id: "REV-7345" };
    expect(draftCardOf(row(), draftsById([draft([{ ...LENAR, target }])])).canSend).toBe(true);
    // Once sent there is nothing left to send.
    expect(draftCardOf(row(), draftsById([draft([{ ...LENAR, target }], { state: "copied" })])).canSend).toBe(false);
    expect(draftCardOf(row(), draftsById([draft([{ ...LENAR, target, sent: true }])])).canSend).toBe(false);
    // The opened bar keeps its Copy icon for a draft that can be sent.
    expect(draftBarHtml(draftCardOf(row(), draftsById([draft([{ ...LENAR, target }])])), false)).toContain('data-act="fd-dr-copy"');
  });

  it("closed with no ticket on the draft: the mark and the recipient, nothing invented", () => {
    const html = draftBodyHtml(row(), card(), false, plain);
    expect(html).not.toContain("fd-dr-ticket");
    expect(html).toContain('<span class="fd-dr-person">Lenar Rakhmatulin</span>');
  });

  it("the open bar has Copy, Mark sent and Archive as icons and no text buttons", () => {
    const bar = draftBarHtml(card(), false);
    expect(bar).not.toContain("fd-dr-btn");
    for (const act of ["fd-dr-copy", "fd-dr-sent", "fd-dr-archive"]) expect(bar).toMatch(new RegExp(`class="fd-dr-ico" data-act="${act}"`));
    expect(bar).toContain("ph-checks");
  });

  it("opened: an empty editor place carrying the draft and recipient, no closed words or buttons", () => {
    const html = draftBodyHtml(row(), card(), true, plain);
    expect(html).toContain('<div class="fd-dr-ed" data-draft-id="d1" data-recipient="Lenar Rakhmatulin"></div>');
    expect(html).not.toContain("fd-dr-text");
    expect(html).not.toContain("fd-dr-acts");
  });

  it("sent: the words without buttons or an editor, and the time with one way back", () => {
    const sent = draftCardOf(row(), draftsById([draft([LENAR], { state: "copied" })]));
    const html = draftBodyHtml(row(), sent, true, plain);
    expect(html).toContain("fd-dr-text");
    expect(html).not.toContain("fd-dr-acts");
    expect(html).not.toContain("fd-dr-ed");
    const meta = draftSentMetaHtml(sent);
    expect(meta).toContain("Sent ");
    expect(meta).toContain('data-act="fd-dr-unsent"');
    expect(draftSentMetaHtml(card())).toBe("");
    expect(draftSentMetaHtml(null)).toBe("");
  });

  it("a draft the store has not been read for draws its words and no button: a click that goes nowhere is a dead target", () => {
    const html = draftBodyHtml(row({ draftBody: "hello there" }), null, false, plain);
    expect(html).toContain("hello there");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("fd-drafts");
  });

  it("escapes the recipient and the wording", () => {
    const evil = draftCardOf(row({ key: "draft:d1|<b>x" }), draftsById([draft([variant("<b>x", [version(1, "<script>1</script>")])])]));
    const html = draftBodyHtml(row(), evil, false, plain);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;x");
  });

  it("the open bar lists every version, marks the shown one and the user's own edits", () => {
    const html = draftBarHtml(card(), true);
    expect(html.match(/data-dr-version="/g)).toHaveLength(3);
    expect(html).toContain('data-dr-version="3" role="menuitem"');
    expect(html).toContain("fd-dr-vrow on");
    expect(html).toContain("your edit");
    expect(draftBarHtml(card(), false)).not.toContain("fd-dr-vlist");
    const one = draftCardOf(row(), draftsById([draft([variant("Lenar Rakhmatulin", [version(1, "x")])])]));
    expect(draftBarHtml(one, true)).toContain("fd-dr-vonly");
  });
});
