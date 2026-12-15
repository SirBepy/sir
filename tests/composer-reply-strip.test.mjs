// @vitest-environment jsdom
// asserts: src/shared/chat/composer.ts

// The Feed's reply strip in the shared Composer (docs/chat-dashboard-feed-spec.md, section 7):
// the row is quoted above the box, a reply that stays in this chat leads with its quote line, a
// reply aimed at a sub skips this chat's busy, held and send paths, and a failed send hands the
// text and the strip back.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mountComposer, destroyMounted, tauriMock } from "./helpers/composer-mount.mjs";

// The first mount imports the whole Composer module graph.
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  localStorage.clear();
  tauriMock();
});

afterEach(() => {
  destroyMounted();
  delete globalThis.window.__TAURI__;
  localStorage.clear();
});

function typeInto(textarea, value) {
  textarea.value = value;
  textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
}
const pressEnter = (textarea) => textarea.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
const target = (over = {}) => ({ key: "k1", verdict: "Stuck on auth", quote: "No token in settings.", tone: "danger", note: null, lead: "> Re: Stuck on auth", ...over });
const strip = (root) => root.querySelector(".composer-reply");
const texts = (blocks) => blocks.map((b) => b.text);

describe("composer reply strip", () => {
  it("is hidden until a row is quoted, then shows its verdict, snippet and tone", async () => {
    const { composer, root } = await mountComposer();
    expect(strip(root).hidden).toBe(true);
    composer.setReply(target({ note: "to phone-ime only" }));
    expect(strip(root).hidden).toBe(false);
    expect(strip(root).dataset.tone).toBe("danger");
    expect(root.querySelector(".composer-reply-v").textContent).toBe("Stuck on auth");
    expect(root.querySelector(".composer-reply-q").textContent).toBe("No token in settings.");
    expect(root.querySelector(".composer-reply-note").textContent).toBe("to phone-ime only");
  });

  it("cancels with the x and sends the text plain afterwards", async () => {
    const onSend = vi.fn(async () => {});
    const { composer, root, textarea } = await mountComposer({ onSend });
    composer.setReply(target());
    root.querySelector(".composer-reply-x").click();
    expect(strip(root).hidden).toBe(true);
    typeInto(textarea, "no reply");
    pressEnter(textarea);
    expect(texts(onSend.mock.calls[0][0])).toEqual(["no reply"]);
  });

  it("leads a reply that stays in this chat with the quote line, and clears the strip and the row once sent", async () => {
    const onSend = vi.fn(async () => {});
    const onSent = vi.fn();
    const { composer, root, textarea } = await mountComposer({ onSend });
    composer.setReply(target({ onSent }));
    typeInto(textarea, "paste it in settings");
    pressEnter(textarea);
    await vi.waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(texts(onSend.mock.calls[0][0])).toEqual(["> Re: Stuck on auth\n\npaste it in settings"]);
    expect(strip(root).hidden).toBe(true);
  });

  it("sends a reply aimed at a sub through that sub only: this chat's onSend and held queue never see it", async () => {
    const onSend = vi.fn(async () => {});
    const onStage = vi.fn(() => true);
    const sendTo = vi.fn(async () => {});
    const onSent = vi.fn();
    // This chat is busy and has held messages: a reply to a sub must not be staged or bundled here.
    const { composer, textarea } = await mountComposer({ onSend, onStage, isBusy: () => true, hasHeld: () => true, flushHeldWithDraft: vi.fn() });
    composer.setReply(target({ lead: null, sendTo, onSent }));
    expect(composer.hasSubReply()).toBe(true);
    typeInto(textarea, "use the staging key");
    pressEnter(textarea);
    await vi.waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(sendTo).toHaveBeenCalledTimes(1);
    expect(texts(sendTo.mock.calls[0][0])).toEqual(["use the staging key"]);
    expect(onSend).not.toHaveBeenCalled();
    expect(onStage).not.toHaveBeenCalled();
    expect(composer.hasSubReply()).toBe(false);
  });

  it("puts the text and the strip back when a reply to a sub fails, and does not clear the row", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sendTo = vi.fn(async () => { throw new Error("sub gone"); });
    const onSent = vi.fn();
    const { composer, root, textarea } = await mountComposer();
    composer.setReply(target({ lead: null, sendTo, onSent }));
    typeInto(textarea, "try again");
    pressEnter(textarea);
    await vi.waitFor(() => expect(textarea.value).toBe("try again"));
    expect(strip(root).hidden).toBe(false);
    expect(composer.hasSubReply()).toBe(true);
    expect(onSent).not.toHaveBeenCalled();
  });

  it("puts the strip back when a send that stays in this chat fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onSend = vi.fn(async () => { throw new Error("daemon down"); });
    const { composer, root, textarea } = await mountComposer({ onSend });
    composer.setReply(target());
    typeInto(textarea, "retry me");
    pressEnter(textarea);
    await vi.waitFor(() => expect(textarea.value).toBe("retry me"));
    expect(strip(root).hidden).toBe(false);
    expect(root.querySelector(".composer-reply-v").textContent).toBe("Stuck on auth");
  });

  it("stages a reply that stays in this chat with its lead while the chat is busy", async () => {
    const onStage = vi.fn(() => true);
    const onSent = vi.fn();
    const { composer, textarea } = await mountComposer({ isBusy: () => true, onStage });
    composer.setReply(target({ onSent }));
    typeInto(textarea, "when you are free");
    pressEnter(textarea);
    await vi.waitFor(() => expect(onStage).toHaveBeenCalledTimes(1));
    expect(texts(onStage.mock.calls[0][0])).toEqual(["> Re: Stuck on auth\n\nwhen you are free"]);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("sends nothing for a reply with no text", async () => {
    const onSend = vi.fn(async () => {});
    const sendTo = vi.fn(async () => {});
    const { composer, textarea } = await mountComposer({ onSend });
    composer.setReply(target());
    pressEnter(textarea);
    composer.setReply(target({ lead: null, sendTo }));
    pressEnter(textarea);
    await Promise.resolve();
    expect(onSend).not.toHaveBeenCalled();
    expect(sendTo).not.toHaveBeenCalled();
    expect(composer.hasSubReply()).toBe(true);
  });

  it("does not revive a reply that was already sent when a later, unrelated send fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onSend = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("daemon down"));
    const onSent = vi.fn();
    const { composer, root, textarea } = await mountComposer({ onSend });
    composer.setReply(target({ onSent }));
    typeInto(textarea, "first");
    pressEnter(textarea);
    await vi.waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    typeInto(textarea, "second");
    pressEnter(textarea);
    await vi.waitFor(() => expect(textarea.value).toBe("second"));
    expect(strip(root).hidden).toBe(true);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("offers no Schedule for a reply to a sub, which would put the message in this chat", async () => {
    const { composer, textarea } = await mountComposer({ onSchedule: vi.fn(async () => {}) });
    composer.setReply(target({ lead: null, sendTo: vi.fn(async () => {}) }));
    typeInto(textarea, "later");
    composer.openSchedule(document.body);
    expect(document.querySelector(".schedule-picker-popover")).toBeNull();
    expect(composer.hasSubReply()).toBe(true);
    // Without the sub reply the same call opens the picker.
    composer.setReply(null);
    composer.openSchedule(document.body);
    expect(document.querySelector(".schedule-picker-popover")).not.toBeNull();
  });

  it("keeps the strip when a slash command runs from the box", async () => {
    const { composer, root, textarea } = await mountComposer({ onSend: vi.fn(async () => {}) });
    composer.setReply(target());
    typeInto(textarea, "/help");
    pressEnter(textarea);
    await vi.waitFor(() => expect(textarea.value).toBe(""));
    expect(strip(root).hidden).toBe(false);
    expect(root.querySelector(".composer-reply-v").textContent).toBe("Stuck on auth");
  });

  it("does not answer the row, or clear the strip, when Enter is pressed on an empty box with held messages queued", async () => {
    const flushHeldWithDraft = vi.fn(async () => true);
    const onSent = vi.fn();
    const { composer, root, textarea } = await mountComposer({ hasHeld: () => true, flushHeldWithDraft });
    composer.setReply(target({ onSent }));
    pressEnter(textarea);
    await Promise.resolve();
    expect(flushHeldWithDraft).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    expect(strip(root).hidden).toBe(false);
  });

  it("keeps the strip when a scheduled-message edit is cancelled, and a later failed send does not bring back an old one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onSend = vi.fn(async () => { throw new Error("daemon down"); });
    const { composer, root, textarea } = await mountComposer({ onSend });
    composer.beginScheduledEdit("old text", { label: "9:00", onSave: vi.fn(async () => {}) });
    composer.setReply(target());
    root.querySelector(".composer-edit-cancel").click();
    expect(textarea.value).toBe("");
    expect(strip(root).hidden).toBe(false);
    // Dropping the strip by hand, then a failed unrelated send: nothing old comes back.
    root.querySelector(".composer-reply-x").click();
    typeInto(textarea, "unrelated");
    pressEnter(textarea);
    await vi.waitFor(() => expect(textarea.value).toBe("unrelated"));
    expect(strip(root).hidden).toBe(true);
  });

  it("answers the row and leaves no stale strip when the draft is parked on the held list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onSend = vi.fn(async () => { throw new Error("daemon down"); });
    const onSent = vi.fn();
    const { composer, root, textarea } = await mountComposer({ onSend });
    composer.setReply(target({ onSent }));
    typeInto(textarea, "parked");
    composer.clearComposer(true, true);
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(strip(root).hidden).toBe(true);
    // A later failed send must not revive the parked draft's strip.
    typeInto(textarea, "later");
    pressEnter(textarea);
    await vi.waitFor(() => expect(textarea.value).toBe("later"));
    expect(strip(root).hidden).toBe(true);
  });

  it("drops the strip with the draft when the composer is cleared", async () => {
    const { composer, root, textarea } = await mountComposer();
    composer.setReply(target());
    typeInto(textarea, "half typed");
    composer.clearComposer();
    expect(strip(root).hidden).toBe(true);
    expect(textarea.value).toBe("");
  });
});
