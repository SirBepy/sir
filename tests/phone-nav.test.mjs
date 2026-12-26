// @vitest-environment jsdom
// asserts: src/shared/phone-nav.ts
// The phone's places stand in one bar along the foot of the screen, on top-level screens only.

import { beforeEach, describe, expect, it, vi } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const phone = { on: true, wide: false };
vi.mock("../src/shared/transport", async (original) => ({ ...(await original()), isRemote: () => phone.on || phone.wide }));
vi.mock("../src/shared/mobile-viewport", async (original) => ({ ...(await original()), isMobileViewport: () => phone.on }));

const { mountPhoneNav, phoneNavShown, phoneNavOn, resetPhoneNavForTests, setPhoneNavHeads, syncPhoneNav } = await import("../src/shared/phone-nav.ts");

beforeEach(() => {
  resetPhoneNavForTests();
  document.body.innerHTML = `<div id="app"></div>`;
});

describe("which screens carry the bar", () => {
  const at = (view, heads, chatOpen = false) => phoneNavShown({ view, heads, chatOpen });

  it("stands on the Dashboard and the Settings index", () => {
    expect(at("dashboard")).toBe(true);
    expect(at("settings")).toBe(true);
  });

  it("is absent on every screen that hangs off a top-level one", () => {
    for (const view of ["settings-voice", "settings-appearance", "skills", "skill-detail", "characters", "character-detail", "history", "schedule"]) {
      expect(at(view), view).toBe(false);
    }
  });

  it("stands on the Chats list, goes with an open chat and returns with the stack fanned over it", () => {
    expect(at("sessions", { open: true })).toBe(true);
    expect(at("sessions", { open: false }, true)).toBe(false);
    expect(at("sessions", { open: true }, true)).toBe(true);
    // Nothing to stack: the page is the list until a chat opens.
    expect(at("sessions", null, false)).toBe(true);
    expect(at("sessions", null, true)).toBe(false);
  });

  it("lights the place the screen is, and none for a screen that is not a place", () => {
    expect(phoneNavOn("sessions")).toBe("chats");
    expect(phoneNavOn("dashboard")).toBe("dash");
    expect(phoneNavOn("settings")).toBe("settings");
    expect(phoneNavOn("skills")).toBeNull();
  });
});

describe("the bar", () => {
  it("holds Chats, Dashboard, Jarvis and Settings, plus the recorder only in the Android app", () => {
    phone.on = true;
    mountPhoneNav();
    const shown = () => [...document.querySelectorAll(".heads-bar-btn:not([hidden])")].map((b) => b.dataset.bar);
    expect(shown()).toEqual(["chats", "dash", "jarvis", "settings"]);
    expect(document.querySelectorAll("#phone-nav")).toHaveLength(1);
  });

  it("is one node that slides away and back instead of being removed", () => {
    phone.on = true;
    mountPhoneNav();
    const node = document.getElementById("phone-nav");
    syncPhoneNav("dashboard");
    expect(node.classList.contains("is-open")).toBe(true);
    expect(node.inert).toBe(false);
    expect(document.body.dataset.phoneNav).toBe("on");
    syncPhoneNav("settings-voice");
    expect(document.getElementById("phone-nav")).toBe(node);
    expect(node.classList.contains("is-open")).toBe(false);
    expect(node.inert).toBe(true);
    expect(document.body.dataset.phoneNav).toBe("off");
    // The Chats screen reports its stack, and a folded one over an open chat keeps the bar away.
    syncPhoneNav("sessions");
    document.getElementById("app").innerHTML = `<div class="view-sessions" data-mobile-pane="chat"></div>`;
    setPhoneNavHeads({ open: false });
    expect(node.classList.contains("is-open")).toBe(false);
    setPhoneNavHeads({ open: true });
    expect(node.classList.contains("is-open")).toBe(true);
  });

  it("is not mounted on the desktop", () => {
    phone.on = false;
    mountPhoneNav();
    expect(document.getElementById("phone-nav")).toBeNull();
  });
});
