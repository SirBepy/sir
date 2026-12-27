// @vitest-environment jsdom

// The Chats window's global rail group: which entry each router view lights up,
// what the group renders, and that a click routes in-window (the window is the
// app's one desktop window and has no top bar, so Jarvis, Schedule and Settings
// must be reachable from it, and the Dashboard is not a place of its own).

import { describe, it, expect, vi, beforeEach } from "vitest";

const showView = vi.fn();
const openJarvisSafely = vi.fn();
vi.mock("../src/shared/navigation.ts", () => ({ showView, getActiveView: () => "sessions" }));
vi.mock("../src/shared/open-jarvis-safely.ts", () => ({ openJarvisSafely }));
vi.mock("../src/shared/transport.ts", () => ({ isTauri: () => true }));
vi.mock("../src/views/sessions/split-panels/split.css", () => ({}));
vi.mock("../src/shared/app-rail.css", () => ({}));

const rail = await import("../src/shared/app-rail.ts");
const { setGlobalPanel, getGlobalPanel } = await import("../src/shared/global-panel.ts");

/** The data-rail-go of whichever global rail entry renders pressed. */
function globalGroupActive(view) {
  const host = document.createElement("div");
  host.innerHTML = rail.globalGroupHtml(view);
  return host.querySelector(".is-on")?.dataset.railGo ?? null;
}

beforeEach(() => {
  showView.mockClear();
  openJarvisSafely.mockClear();
  setGlobalPanel(null);
  document.body.className = "";
  document.body.innerHTML = "";
});

describe("railActiveFor", () => {
  it("lights the matching global entry", () => {
    expect(rail.railActiveFor("dashboard")).toBe("dashboard");
    expect(rail.railActiveFor("schedule")).toBe("schedule");
  });

  it("files every settings page, and the detail pages Settings links to, under Settings", () => {
    for (const v of ["settings", "settings-accounts", "settings-characters", "characters", "character-detail", "skills", "skill-detail"]) {
      expect(rail.railActiveFor(v), v).toBe("settings");
    }
  });

  it("files Chats and History under Chats, and unknown views under nothing", () => {
    expect(rail.railActiveFor("sessions")).toBe("sessions");
    expect(rail.railActiveFor("history")).toBe("sessions");
    expect(rail.railActiveFor("nope")).toBeNull();
  });

  // Dashboard and Schedule are a side panel of the Chats view, so the pressed
  // entry follows the open panel, not a router view that no longer changes.
  it("lights the open global panel while on Chats, and only there", () => {
    setGlobalPanel("schedule");
    expect(rail.railActiveFor("sessions")).toBe("schedule");
    expect(rail.railActiveFor("history")).toBe("sessions");
    expect(rail.railActiveFor("settings")).toBe("settings");
    expect(globalGroupActive("sessions")).toBe("schedule");
    setGlobalPanel(null);
    expect(rail.railActiveFor("sessions")).toBe("sessions");
    expect(globalGroupActive("sessions")).toBeNull();
  });
});

describe("globalGroupHtml", () => {
  it("renders Jarvis then Schedule and Settings as plain icons, with no Dashboard, Chats or News entry", () => {
    const host = document.createElement("div");
    host.innerHTML = rail.globalGroupHtml("schedule");
    const jarvis = host.querySelector("[data-rail-jarvis]");
    expect(jarvis).not.toBeNull();
    // A plain strip tab: no bespoke orb styling to shout over its neighbours.
    expect(jarvis.classList.contains("sp-tab")).toBe(true);
    expect([...host.querySelectorAll("[data-rail-go]")].map((e) => e.dataset.railGo)).toEqual(["schedule", "settings"]);
    expect(host.querySelector('[data-rail-go="schedule"]').classList.contains("is-on")).toBe(true);
    expect(host.querySelector('[data-rail-go="settings"]').classList.contains("is-on")).toBe(false);
    expect(host.innerHTML).not.toMatch(/news|dashboard|squares-four|chats-circle/i);
  });

  it("ends in a status slot filled from its owner, hidden while the owner has nothing to show", () => {
    const host = document.createElement("div");
    host.innerHTML = rail.globalGroupHtml("sessions");
    expect(host.querySelector(".sp-global > .sp-status").hidden).toBe(true);
    rail.setRailStatusSource(() => `<button class="rail-wd">35m</button>`);
    host.innerHTML = rail.globalGroupHtml("sessions");
    const slot = host.querySelector(".sp-global > .sp-status");
    expect(slot.hidden).toBe(false);
    expect(slot.textContent).toBe("35m");
    // Last in the group, under the screens it is not one of.
    expect(host.querySelector(".sp-global").lastElementChild).toBe(slot);
    rail.setRailStatusSource(() => "");
  });
});

describe("handleRailClick", () => {
  it("routes a global entry in-window", () => {
    const host = document.createElement("div");
    host.innerHTML = rail.globalGroupHtml("sessions");
    expect(rail.handleRailClick(host.querySelector('[data-rail-go="settings"] i'))).toBe(true);
    expect(showView).toHaveBeenCalledWith("settings");
  });

  it("in the Chats window the pressed Schedule entry closes its panel instead of routing", () => {
    document.body.classList.add("chats-window-mode");
    const host = document.createElement("div");
    host.innerHTML = rail.globalGroupHtml("sessions");
    const sched = host.querySelector('[data-rail-go="schedule"] i');

    // Not open yet: the click routes, and showView is what opens the panel.
    rail.handleRailClick(sched);
    expect(showView).toHaveBeenCalledWith("schedule");

    setGlobalPanel("schedule");
    showView.mockClear();
    rail.handleRailClick(sched);
    expect(showView).not.toHaveBeenCalled();
    expect(getGlobalPanel()).toBeNull();
  });

  it("opens Jarvis through the shared safe opener", () => {
    const host = document.createElement("div");
    host.innerHTML = rail.globalGroupHtml("sessions");
    expect(rail.handleRailClick(host.querySelector("[data-rail-jarvis] i"))).toBe(true);
    expect(openJarvisSafely).toHaveBeenCalledTimes(1);
    expect(showView).not.toHaveBeenCalled();
  });

  it("ignores clicks that are not on a rail control", () => {
    expect(rail.handleRailClick(document.createElement("div"))).toBe(false);
    expect(showView).not.toHaveBeenCalled();
  });
});

describe("standalone rail", () => {
  it("shows off Chats, hides while a split strip carries the group, and leads home through Jarvis", () => {
    rail.mountAppRail();
    const solo = document.getElementById("app-rail");
    rail.syncAppRail("schedule");
    expect(solo.hidden).toBe(false);
    // Jarvis is the home, so he is the way back; there is no Chats place to go back to.
    expect(solo.querySelector("[data-rail-jarvis]")).not.toBeNull();
    expect(solo.querySelector('[data-rail-go="sessions"]')).toBeNull();
    expect(document.body.classList.contains("app-rail-solo")).toBe(true);

    // On Chats with no strip (no chat open) the column still has to be there.
    rail.syncAppRail("sessions");
    expect(solo.hidden).toBe(false);

    rail.announceSplitStrip(true);
    expect(solo.hidden).toBe(true);
    expect(document.body.classList.contains("app-rail-solo")).toBe(false);

    // Leaving Chats brings it back even though the strip event said "present".
    rail.syncAppRail("settings");
    expect(solo.hidden).toBe(false);
  });
});
