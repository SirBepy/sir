// @vitest-environment jsdom
//
// The rail countdown (src/views/sessions/when-done-chip.ts): shown in the desktop
// rail's status slot only while a run is armed, the time left in whole minutes
// until the last one, a card with the postpone presets on click, and not rebuilt
// on every 1s countdown tick (the card's anchor would be replaced under it).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mountWhenDoneChip, shortLeft } from "../src/views/sessions/when-done-chip.ts";
import { globalGroupHtml } from "../src/shared/app-rail.ts";
import { initWhenDone } from "../src/views/sessions/when-done.ts";
import { state } from "../src/views/sessions/state.ts";

let invokeCalls;
let eventCb;
let nextReturn;

function ps(overrides = {}) {
  return {
    action: null,
    phase: "disarmed",
    countdown_remaining_secs: null,
    waiting_on: [],
    gave_up_reason: null,
    snoozed_until_unix_ms: null,
    ...overrides,
  };
}

let root;
let teardownWhenDone;
let disposeChip;

beforeEach(async () => {
  invokeCalls = [];
  nextReturn = ps();
  state.whenDone = null;
  globalThis.window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        invokeCalls.push({ cmd, args });
        return nextReturn;
      },
    },
    event: {
      listen: async (_n, cb) => {
        eventCb = cb;
        return () => {};
      },
    },
  };
  // The rail as the Chats window draws it: the strip ends in the global group and its status slot.
  document.body.innerHTML = `<div id="root"></div><nav class="sp-strip">${globalGroupHtml("sessions")}</nav>`;
  root = document.getElementById("root");
  teardownWhenDone = await initWhenDone();
  disposeChip = mountWhenDoneChip(root);
});

afterEach(() => {
  disposeChip();
  teardownWhenDone();
  document.body.innerHTML = "";
});

const host = () => document.querySelector(".sp-status");
const push = (s) => eventCb({ payload: s });

const chip = () => host().querySelector("[data-when-done-chip]");
const shown = () => host().querySelector(".rail-wd-t");

describe("the rail's short time", () => {
  it("reads whole minutes, hours past sixty, and seconds only in the last minute", () => {
    expect(shortLeft(35 * 60_000 + 12_000)).toBe("35m");
    expect(shortLeft(60_000)).toBe("1m");
    expect(shortLeft(59_000)).toBe("59s");
    expect(shortLeft(1_000)).toBe("1s");
    expect(shortLeft(0)).toBe("0s");
    expect(shortLeft(65 * 60_000)).toBe("1h5m");
    expect(shortLeft(120 * 60_000)).toBe("2h");
  });
});

describe("when-done rail countdown", () => {
  it("stays hidden until a run is armed, then shows it, then hides again", () => {
    expect(host().hidden).toBe(true);
    push(ps({ action: "shutdown", phase: "watching", waiting_on: ["a"] }));
    expect(host().hidden).toBe(false);
    // Waiting on chats has no time to show: the icon alone, and words for what it means.
    expect(shown().hidden).toBe(true);
    expect(chip().getAttribute("aria-label")).toBe("Shutdown when chats finish");
    push(ps());
    expect(host().hidden).toBe(true);
    expect(host().innerHTML).toBe("");
  });

  it("a postpone shows the minutes left, no seconds, and the words say what it counts down to", () => {
    push(ps({ action: "shutdown", phase: "watching", snoozed_until_unix_ms: Date.now() + 35 * 60_000 + 20_000 }));
    expect(shown().textContent).toBe("35m");
    expect(chip().title).toBe("Shutdown in 35 min");
    expect(chip().dataset.kind).toBe("snoozed");
  });

  it("the last minute of a postpone counts seconds as the clock runs", () => {
    // The ticker is armed at mount, so it is remounted under the fake clock.
    disposeChip();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    disposeChip = mountWhenDoneChip(root);
    try {
      push(ps({ action: "sleep", phase: "watching", snoozed_until_unix_ms: Date.now() + 61_000 }));
      expect(shown().textContent).toBe("1m");
      const before = chip();
      vi.advanceTimersByTime(2_000);
      expect(shown().textContent).toBe("59s");
      expect(chip().title).toBe("Sleep in 59 seconds");
      expect(chip()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a strip drawn mid-run carries the countdown from its first paint", () => {
    push(ps({ action: "shutdown", phase: "countingDown", countdown_remaining_secs: 28 }));
    const fresh = document.createElement("div");
    fresh.innerHTML = globalGroupHtml("sessions");
    expect(fresh.querySelector(".sp-status").hidden).toBe(false);
    expect(fresh.querySelector(".rail-wd-t").textContent).toBe("28s");
  });

  it("the card names the chats it waits on and opens their list from the rail button", () => {
    push(ps({ action: "shutdown", phase: "watching", waiting_on: ["a", "b"] }));
    chip().click();
    const chats = document.querySelector("[data-wd-chats]");
    expect(chats.hidden).toBe(false);
    expect(chats.textContent).toBe("Waiting on 2 chats");
    chats.click();
    expect(document.querySelector(".when-done-popover")).toBe(null);
    expect(document.querySelector(".cbp-popover")).not.toBe(null);
    // A run that stops waiting takes the list down with it.
    push(ps({ action: "shutdown", phase: "firing" }));
    expect(document.querySelector(".cbp-popover")).toBe(null);
  });

  it("a card with no chats to wait on has no list button", () => {
    push(ps({ action: "shutdown", phase: "watching", snoozed_until_unix_ms: Date.now() + 600_000 }));
    chip().click();
    expect(document.querySelector("[data-wd-chats]").hidden).toBe(true);
  });

  it("switching the armed action while armed swaps the icon along with the text", () => {
    push(ps({ action: "sleep", phase: "watching" }));
    expect(host().querySelector("i").className).toContain("ph-moon-stars");
    push(ps({ action: "shutdown", phase: "watching" }));
    expect(host().querySelector("i").className).toContain("ph-power");
    expect(chip().getAttribute("aria-label")).toBe("Shutdown when chats finish");
  });

  it("a countdown tick updates the text without replacing the chip element", () => {
    push(ps({ action: "shutdown", phase: "countingDown", countdown_remaining_secs: 28 }));
    const before = host().querySelector("[data-when-done-chip]");
    push(ps({ action: "shutdown", phase: "countingDown", countdown_remaining_secs: 27 }));
    expect(host().querySelector("[data-when-done-chip]")).toBe(before);
    expect(shown().textContent).toBe("27s");
    expect(chip().getAttribute("aria-label")).toBe("Shutdown in 27 seconds");
  });

  it("the rail button opens a card whose +30 min postpones, and minimize closes it", () => {
    push(ps({ action: "shutdown", phase: "watching" }));
    host().querySelector("[data-when-done-chip]").click();
    invokeCalls.length = 0;
    document.querySelector("[data-wd-add]").click();
    expect(invokeCalls).toEqual([{ cmd: "snooze_when_done", args: { minutes: 30 } }]);
    document.querySelector("[data-wd-min]").click();
    expect(document.querySelector(".when-done-popover")).toBe(null);
  });

  it("Pick time is its own screen and postpones to the picked clock time", () => {
    push(ps({ action: "shutdown", phase: "watching" }));
    host().querySelector("[data-when-done-chip]").click();
    document.querySelector("[data-wd-pick]").click();
    expect(document.querySelector("[data-wd-main]").hidden).toBe(true);
    const shown = () => [...document.querySelectorAll(".wd-menu-col span")].map((e) => Number(e.textContent));
    const [h] = shown();
    document.querySelector('[data-wd-step="h:1"]').click();
    expect(shown()[0]).toBe((h + 1) % 24);
    invokeCalls.length = 0;
    document.querySelector("[data-wd-set]").click();
    const picked = new Date(invokeCalls[0].args.untilMs);
    expect(invokeCalls[0].cmd).toBe("postpone_when_done_until");
    expect([picked.getHours(), picked.getMinutes()]).toEqual(shown());
    expect(document.querySelector("[data-wd-main]").hidden).toBe(false);
  });

  it("the red button in the card cancels the run", () => {
    push(ps({ action: "sleep", phase: "watching" }));
    host().querySelector("[data-when-done-chip]").click();
    invokeCalls.length = 0;
    document.querySelector(".when-done-popover-cancel").click();
    expect(invokeCalls).toEqual([{ cmd: "cancel_when_done", args: undefined }]);
  });

  it("firing closes an open card", () => {
    push(ps({ action: "shutdown", phase: "watching" }));
    host().querySelector("[data-when-done-chip]").click();
    push(ps({ action: "shutdown", phase: "firing" }));
    expect(document.querySelector(".when-done-popover")).toBe(null);
  });

  it("an open card follows the action when it switches", () => {
    push(ps({ action: "sleep", phase: "watching" }));
    host().querySelector("[data-when-done-chip]").click();
    expect(document.querySelector("[data-wd-icon]").className).toContain("ph-moon-stars");
    push(ps({ action: "shutdown", phase: "watching" }));
    expect(document.querySelector("[data-wd-icon]").className).toContain("ph-power");
    expect(document.querySelector("[data-wd-icon]").className).not.toContain("ph-moon-stars");
  });

  it("Escape after +30 min returns focus to the rail button even though the postpone rebuilt it", async () => {
    push(ps({ action: "shutdown", phase: "watching" }));
    const pill = host().querySelector("[data-when-done-chip]");
    pill.click();
    nextReturn = ps({ action: "shutdown", phase: "watching", snoozed_until_unix_ms: Date.now() + 30 * 60_000 });
    document.querySelector("[data-wd-add]").click();
    await new Promise((r) => setTimeout(r, 0));
    const rebuilt = host().querySelector("[data-when-done-chip]");
    expect(rebuilt).not.toBe(pill);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".when-done-popover")).toBe(null);
    expect(document.activeElement).toBe(rebuilt);
  });

  it("a picked time that moves nothing says so", async () => {
    document.body.insertAdjacentHTML("beforeend", `<div id="toastStack"></div>`);
    const held = Date.now() + 120 * 60_000;
    push(ps({ action: "shutdown", phase: "watching", snoozed_until_unix_ms: held }));
    host().querySelector("[data-when-done-chip]").click();
    document.querySelector("[data-wd-pick]").click();
    nextReturn = ps({ action: "shutdown", phase: "watching", snoozed_until_unix_ms: held });
    document.querySelector("[data-wd-set]").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById("toastStack").textContent).toContain("Already postponed past that time.");
  });

  it("firing has no click target", () => {
    push(ps({ action: "shutdown", phase: "firing" }));
    expect(shown().textContent).toBe("now");
    expect(host().querySelector(".rail-wd").getAttribute("aria-label")).toBe("Shutting down now");
    expect(host().querySelector("button")).toBe(null);
  });
});
