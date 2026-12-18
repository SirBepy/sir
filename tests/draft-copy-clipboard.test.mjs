// @vitest-environment jsdom
// asserts: src/shared/message-draft-utils.ts, src/views/sessions/chat-dashboard/feed-draft-morph.ts

// Copy on a draft: the clipboard is tried three ways and a refusal of all three is said in a toast (Joe, 2026-12-18: a Copy
// after a reword "just didn't work" and said nothing), and a redraw of the opened card keeps every node that did not change.

import { describe, it, expect, beforeEach, vi } from "vitest";

const { copyDualPayload } = await import("../src/shared/message-draft-utils.ts");
const { morphElement } = await import("../src/views/sessions/chat-dashboard/feed-draft-morph.ts");

const reject = () => Promise.reject(new DOMException("Document is not focused.", "NotAllowedError"));
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("copyDualPayload", () => {
  let btn;
  let done;
  beforeEach(() => {
    document.body.innerHTML = `<div id="toastStack"></div><button><i class="ph ph-copy"></i></button>`;
    btn = document.querySelector("button");
    done = vi.fn();
    globalThis.ClipboardItem = class { constructor(items) { this.items = items; } };
    document.execCommand = vi.fn(() => false);
  });

  it("writes both halves, flips the icon and runs the caller's follow-up", async () => {
    const write = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { write, writeText: vi.fn() }, configurable: true });
    copyDualPayload("<p>hi</p>", "hi", btn, done);
    await settle();
    expect(write).toHaveBeenCalledTimes(1);
    expect(btn.querySelector("i").className).toBe("ph ph-check");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("a refused rich write falls back to plain text, with no toast", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { write: reject, writeText }, configurable: true });
    copyDualPayload("<p>hi</p>", "hi", btn, done);
    await settle();
    expect(writeText).toHaveBeenCalledWith("hi");
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".toast-msg")).toBeNull();
  });

  it("both async writes refused: the execCommand copy still counts", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { write: reject, writeText: reject }, configurable: true });
    document.execCommand = vi.fn(() => true);
    copyDualPayload("<p>hi</p>", "hi", btn, done);
    await settle();
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".toast-msg")).toBeNull();
  });

  it("every write refused: a toast says so, the icon stays and the draft is not marked sent", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { write: reject, writeText: reject }, configurable: true });
    copyDualPayload("<p>hi</p>", "hi", btn, done);
    await settle();
    expect(document.querySelector(".toast-msg")?.textContent).toContain("Could not copy");
    expect(btn.querySelector("i").className).toBe("ph ph-copy");
    expect(done).not.toHaveBeenCalled();
  });
});

describe("morphElement", () => {
  it("keeps the nodes that did not change, so a press begun on one still ends on it", () => {
    document.body.innerHTML = `<div class="bar"><span class="v">v3</span><button class="copy">Copy</button></div>`;
    const bar = document.querySelector(".bar");
    const copy = bar.querySelector(".copy");
    morphElement(bar, `<div class="bar"><span class="v">v4</span><button class="copy">Copy</button><button class="check">Check</button></div>`);
    expect(bar.querySelector(".v").textContent).toBe("v4");
    expect(bar.querySelector(".copy")).toBe(copy);
    expect(bar.querySelector(".check")?.textContent).toBe("Check");
  });

  it("drops what the new markup no longer has and follows changed attributes", () => {
    document.body.innerHTML = `<div class="f"><button class="a open" aria-expanded="true">A</button><i class="x"></i></div>`;
    const f = document.querySelector(".f");
    const a = f.querySelector(".a");
    morphElement(f, `<div class="f"><button class="a" aria-expanded="false">A</button></div>`);
    expect(f.querySelector(".a")).toBe(a);
    expect(a.className).toBe("a");
    expect(a.getAttribute("aria-expanded")).toBe("false");
    expect(f.querySelector(".x")).toBeNull();
  });
});
