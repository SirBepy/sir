// @vitest-environment jsdom
// asserts: src/views/sessions/chat-heads.ts, src/shared/phone-nav.ts
// The phone's places stand in one bar along the foot of the screen, on top-level screens only;
// Hidden chats and New chat stand under the chat heads' stack.

import { beforeEach, describe, expect, it, vi } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const phone = { on: true, wide: false };
vi.mock("../src/shared/transport", async (original) => ({ ...(await original()), isRemote: () => phone.on || phone.wide }));
vi.mock("../src/shared/mobile-viewport", async (original) => ({ ...(await original()), isMobileViewport: () => phone.on }));

const { buildHeadEntries, headsUi } = await import("../src/views/sessions/chat-heads.ts");
const { mountPhoneNav, phoneNavShown, phoneNavOn, resetPhoneNavForTests, setPhoneNavHeads, syncPhoneNav } = await import("../src/shared/phone-nav.ts");
const { state } = await import("../src/views/sessions/state.ts");

const inst = (session_id) => ({
  session_id, pid: 1, cwd: "C:/Projects/app", project_id: "app", kind: "interactive", is_remote: false,
  started_at: "2026-11-12T10:00:00Z", transcript_path: null, name: session_id, ended_at: null, end_reason: null,
  busy: false, awaiting: null, closing: false, subchat_of: null, subchat_finished: false, progress: { plan: null, state_since: null },
});

function draw() {
  state.sessions = [inst("a"), inst("b")];
  state.selectedId = null;
  state.filter = "";
  state.pendingNewSession = null;
  state.parkedDrafts = [];
  headsUi.open = true;
  headsUi.showHidden = false;
  return buildHeadEntries(new Map(), new Set(), () => {});
}

beforeEach(() => {
  resetPhoneNavForTests();
  document.body.innerHTML = `<div id="app"></div>`;
});

describe("the phone's head buttons", () => {
  it("Hidden and New chat stand under the stack behind a divider", () => {
    phone.on = true;
    const { entries, bar } = draw();
    const keys = entries.map((e) => e.key);
    // Under the chats, in this order: the divider, the eye, the +.
    expect(keys.slice(-3)).toEqual(["__divider", "__hidden", "__new"]);
    const html = (key) => entries.find((e) => e.key === key).html;
    // The eye is always there so the + never moves: dimmed and not pressable with nothing hidden.
    expect(html("__hidden")).toContain("is-dim");
    expect(html("__hidden")).not.toContain("data-heads-hidden");
    expect(html("__new")).toContain('id="sessionsFab"');
    expect(html("__new")).not.toContain("chat-head-ghost");
    // The stack tells the bar only whether it is fanned out.
    expect(bar).toEqual({ open: true });
  });

  it("the eye is the way back while the hidden chats are shown", () => {
    phone.on = true;
    draw();
    headsUi.showHidden = true;
    const { entries } = buildHeadEntries(new Map(), new Set(), () => {});
    const keys = entries.map((e) => e.key);
    expect(keys).not.toContain("__back");
    const eye = entries.find((e) => e.key === "__hidden").html;
    expect(eye).toContain("data-heads-back");
    expect(eye).toContain("is-on");
    expect(keys.at(-1)).toBe("__new");
    headsUi.showHidden = false;
  });

  it("a remote browser on a wide screen has no fold, so it reports no stack to the bar", () => {
    // Else a closed stack there would hide the bar on Chats, with no burger left either.
    phone.on = false;
    phone.wide = true;
    const { bar } = draw();
    phone.wide = false;
    expect(bar).toBeNull();
    expect(phoneNavShown({ view: "sessions", heads: bar, chatOpen: false })).toBe(true);
  });

  it("stay under the stack on the desktop, which has no bar", () => {
    phone.on = false;
    const { entries, bar } = draw();
    expect(bar).toBeNull();
    expect(entries.map((e) => e.key)).toContain("__new");
  });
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
