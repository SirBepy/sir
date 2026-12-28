// @vitest-environment jsdom
// asserts: src/shared/phone-nav.ts
// The phone's places stand in one bar along the foot of the screen, on top-level screens only:
// the recorder and Jarvis (the home). Settings moved into the chat's ⋮ sheet and the recorder's
// place is off (Joe 2026-12-28), so with Jarvis alone left the bar does not stand.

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
const { RECORDER_PLACE } = await import("../src/shared/mobile/recorder-place.ts");

beforeEach(() => {
  resetPhoneNavForTests();
  openJarvisSafely.mockClear();
  showView.mockClear();
  delete window.ConductorVoice;
  document.body.innerHTML = `<div id="app"></div>`;
});

/** Lets the bar's MutationObserver see an attribute change. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("which screens carry the bar", () => {
  const at = (view, chatOpen = false, jarvisOpen = false) => phoneNavShown({ view, chatOpen, jarvisOpen });

  it("stands on the recorder", () => {
    expect(at("voice")).toBe(true);
  });

  it("is absent on Settings, every screen that hangs off a top-level one, and the Dashboard", () => {
    for (const view of ["settings", "settings-voice", "settings-appearance", "skills", "skill-detail", "characters", "character-detail", "history", "schedule", "dashboard"]) {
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
    expect(phoneNavOn("settings")).toBeNull();
    expect(phoneNavOn("dashboard")).toBeNull();
    expect(phoneNavOn("skills")).toBeNull();
  });
});

describe("the bar", () => {
  it("holds Jarvis and no Settings, and in the Android app the recorder only while its place is on", () => {
    window.ConductorVoice = { openRecorder: () => '{"ok":true}', state: () => '{"status":"idle"}' };
    phone.on = true;
    mountPhoneNav();
    const all = () => [...document.querySelectorAll(".heads-bar-btn")].map((b) => b.dataset.bar);
    const shown = () => [...document.querySelectorAll(".heads-bar-btn:not([hidden])")].map((b) => b.dataset.bar);
    expect(all()).toEqual(["voice", "jarvis"]);
    expect(shown()).toEqual(RECORDER_PLACE ? ["voice", "jarvis"] : ["jarvis"]);
    expect(document.querySelectorAll("#phone-nav")).toHaveLength(1);
  });

  it("does not stand with Jarvis as its only place, over Jarvis or anywhere", async () => {
    phone.on = true;
    document.getElementById("app").innerHTML = `<div class="view-sessions" data-mobile-pane="chat" data-jarvis-open=""></div>`;
    mountPhoneNav();
    const node = document.getElementById("phone-nav");
    for (const v of ["sessions", "voice", "settings"]) {
      syncPhoneNav(v);
      await settle();
      expect(node.classList.contains("is-open"), v).toBe(false);
      expect(node.inert, v).toBe(true);
      expect(document.body.dataset.phoneNav, v).toBe("off");
    }
  });

  it("Jarvis opens Jarvis", () => {
    phone.on = true;
    mountPhoneNav();
    document.querySelector('[data-bar="jarvis"]').click();
    expect(openJarvisSafely).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!RECORDER_PLACE)("follows the open chat: up over Jarvis, away over a project's chat, back with Jarvis", async () => {
    // The bar stands only with two places: the recorder's, which needs the Android bridge.
    window.ConductorVoice = { openRecorder: () => '{"ok":true}', state: () => '{"status":"idle"}' };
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
