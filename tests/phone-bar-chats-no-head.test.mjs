// @vitest-environment jsdom
//
// The phone bar's Chats button (shared/phone-nav.ts) puts the stack away even when the open chat has
// no head in it (no fold, so the list carries no data-fan).
//
// asserts: src/views/sessions/sessions-dom-wiring.ts

import { describe, it, expect, vi, beforeEach } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };
vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(async () => null) }));

const { wireKeyboardShortcuts } = await import("../src/views/sessions/sessions-dom-wiring.ts");
const { headsUi } = await import("../src/views/sessions/chat-heads.ts");

describe("phone bar Chats button", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("closes an open stack when the open chat has no head (no data-fan)", () => {
    const pane = document.createElement("div");
    const nav = document.createElement("nav");
    const list = document.createElement("ul");
    nav.append(list);
    document.body.append(pane, nav);
    const unwire = wireKeyboardShortcuts(list);

    headsUi.open = true;
    expect(list.dataset.fan).toBeUndefined();
    // The bar is on <body>, outside this page, so its Chats press arrives as an event.
    document.dispatchEvent(new Event("phone-nav-chats"));
    expect(headsUi.open).toBe(false);
    unwire();
  });
});
