// @vitest-environment jsdom
// asserts: src/shared/phone-nav.ts
// The phone's places stand in one bar along the foot of the screen, on top-level screens only:
// the recorder, Jarvis (the home) and Settings.

import { beforeEach, describe, expect, it, vi } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const phone = { on: true, wide: false };
vi.mock("../src/shared/transport", async (original) => ({ ...(await original()), isRemote: () => phone.on || phone.wide }));
vi.mock("../src/shared/mobile-viewport", async (original) => ({ ...(await original()), isMobileViewport: () => phone.on }));
const openJarvisSafely = vi.fn(async () => {});
vi.mock("../src/shared/open-jarvis-safely", () => ({ openJarvisSafely }));
const showView = vi.fn();
vi.mock("../src/shared/navigation", async (original) => ({ ...(await original()), showView }));

const { mountPhoneNav, phoneNavShown, phoneNavOn, resetPhoneNavForTests, syncPhoneNav } = await import("../src/shared/phone-nav.ts");

beforeEach(() => {
  resetPhoneNavForTests();
  openJarvisSafely.mockClear();
  showView.mockClear();
  document.body.innerHTML = `<div id="app"></div>`;
});

/** Lets the bar's MutationObserver see an attribute change. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("which screens carry the bar", () => {
  const at = (view, chatOpen = false, jarvisOpen = false) => phoneNavShown({ view, chatOpen, jarvisOpen });

  it("stands on the recorder and the Settings index", () => {
    expect(at("voice")).toBe(true);
    expect(at("settings")).toBe(true);
  });

  it("is absent on every screen that hangs off a top-level one, and on the Dashboard nothing links any more", () => {
    for (const view of ["settings-voice", "settings-appearance", "skills", "skill-detail", "characters", "character-detail", "history", "schedule", "dashboard"]) {
      expect(at(view), view).toBe(false);
    }
  });

  it("stands over Jarvis, goes with any other chat, and stands on the bare page before a chat opens", () => {
    expect(at("sessions", true, true)).toBe(true);
    expect(at("sessions", true, false)).toBe(false);
    expect(at("sessions", false, false)).toBe(true);
  });

  it("lights the place the screen is: the Chats screen is where Jarvis lives", () => {
    expect(phoneNavOn("sessions")).toBe("jarvis");
    expect(phoneNavOn("voice")).toBe("voice");
    expect(phoneNavOn("settings")).toBe("settings");
    expect(phoneNavOn("dashboard")).toBeNull();
    expect(phoneNavOn("skills")).toBeNull();
  });
});

describe("the bar", () => {
  it("holds Jarvis and Settings, plus the recorder only in the Android app, and nothing else", () => {
    phone.on = true;
    mountPhoneNav();
    const all = () => [...document.querySelectorAll(".heads-bar-btn")].map((b) => b.dataset.bar);
    const shown = () => [...document.querySelectorAll(".heads-bar-btn:not([hidden])")].map((b) => b.dataset.bar);
    expect(all()).toEqual(["voice", "jarvis", "settings"]);
    expect(shown()).toEqual(["jarvis", "settings"]);
    expect(document.querySelectorAll("#phone-nav")).toHaveLength(1);
  });

  it("Jarvis opens Jarvis and Settings opens Settings", () => {
    phone.on = true;
    mountPhoneNav();
    document.querySelector('[data-bar="jarvis"]').click();
    expect(openJarvisSafely).toHaveBeenCalledTimes(1);
    document.querySelector('[data-bar="settings"]').click();
    expect(showView).toHaveBeenCalledWith("settings");
  });

  it("is one node that slides away and back instead of being removed", () => {
    phone.on = true;
    mountPhoneNav();
    const node = document.getElementById("phone-nav");
    syncPhoneNav("settings");
    expect(node.classList.contains("is-open")).toBe(true);
    expect(node.inert).toBe(false);
    expect(document.body.dataset.phoneNav).toBe("on");
    syncPhoneNav("settings-voice");
    expect(document.getElementById("phone-nav")).toBe(node);
    expect(node.classList.contains("is-open")).toBe(false);
    expect(node.inert).toBe(true);
    expect(document.body.dataset.phoneNav).toBe("off");
  });

  it("follows the open chat: up over Jarvis, away over a project's chat, back with Jarvis", async () => {
    phone.on = true;
    document.getElementById("app").innerHTML = `<div class="view-sessions"></div>`;
    mountPhoneNav();
    const node = document.getElementById("phone-nav");
    const view = document.querySelector(".view-sessions");
    syncPhoneNav("sessions");
    view.setAttribute("data-mobile-pane", "chat");
    view.setAttribute("data-jarvis-open", "");
    await settle();
    expect(node.classList.contains("is-open")).toBe(true);
    expect(node.querySelector('[data-bar="jarvis"]').getAttribute("aria-current")).toBe("page");
    view.removeAttribute("data-jarvis-open");
    await settle();
    expect(node.classList.contains("is-open")).toBe(false);
    view.setAttribute("data-jarvis-open", "");
    await settle();
    expect(node.classList.contains("is-open")).toBe(true);
  });

  it("is not mounted on the desktop", () => {
    phone.on = false;
    mountPhoneNav();
    expect(document.getElementById("phone-nav")).toBeNull();
  });
});
