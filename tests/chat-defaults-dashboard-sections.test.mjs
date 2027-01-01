// @vitest-environment jsdom
// asserts: src/views/settings/subviews/dashboard/dashboard.ts, src/views/sessions/chat-dashboard/chat-view-pref.ts, src/shared/chat/dashboard/dashboard-model.ts, src/shared/setting-write.ts

// Settings > Dashboard lists the dashboard cards Joe can switch: Links and
// files and the Preview window on, Changes off until he turns it on. A switch
// stores only his override under `dashboardSections` and tells open chats. The
// phone changes the same switches through the one-key `set_setting` write.

import { describe, it, expect, vi, beforeEach } from "vitest";

let stored = {};
const updateSettings = vi.fn(async (fn) => {
  stored = fn(stored);
  return stored;
});
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => stored, setSettings: (s) => { stored = s; } }));
vi.mock("../src/shared/settings-update.ts", () => ({ updateSettings }));
let remote = false;
const invoke = vi.fn(async (_cmd, args) => ({ ok: true, value: args?.value }));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => remote }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invoke(...a) }));

const { renderDashboardSettingsView } = await import("../src/views/settings/subviews/dashboard/dashboard.ts");
const { CHAT_VIEW_CHANGED } = await import("../src/views/sessions/chat-dashboard/chat-view-pref.ts");

beforeEach(() => {
  stored = {};
  remote = false;
  updateSettings.mockClear();
  invoke.mockClear();
  document.body.innerHTML = "";
});

async function open() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = await renderDashboardSettingsView(root);
  return { root, dispose };
}

describe("dashboard card switches", () => {
  it("shows a switch per optional card in two groups, with Changes off by default", async () => {
    const { root, dispose } = await open();
    expect([...root.querySelectorAll(".kit-section-title")].map((e) => e.textContent)).toEqual(["In a chat", "On a project's page"]);
    expect(root.querySelector("#chatDefaultsSection-links").checked).toBe(true);
    expect(root.querySelector("#chatDefaultsSection-preview").checked).toBe(true);
    expect(root.querySelector("#chatDefaultsSection-images").checked).toBe(true);
    expect(root.querySelector("#chatDefaultsSection-drafts")).toBeNull();
    expect(root.querySelector("#chatDefaultsSection-tests").checked).toBe(true);
    expect(root.querySelector("#chatDefaultsSection-changes").checked).toBe(false);
    // The labels carry no "Dashboard:" prefix: the page is the Dashboard.
    expect(root.textContent).not.toContain("Dashboard:");
    dispose();
  });

  it("reflects what Joe saved", async () => {
    stored = { dashboardSections: { links: false, changes: true } };
    const { root, dispose } = await open();
    expect(root.querySelector("#chatDefaultsSection-links").checked).toBe(false);
    expect(root.querySelector("#chatDefaultsSection-changes").checked).toBe(true);
    dispose();
  });

  it("stores only the override, keeps the others, and tells open chats", async () => {
    stored = { dashboardSections: { preview: false } };
    const { root, dispose } = await open();
    let told = 0;
    document.addEventListener(CHAT_VIEW_CHANGED, () => { told += 1; });
    const sw = root.querySelector("#chatDefaultsSection-changes");
    sw.checked = true;
    sw.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(told).toBe(1));
    expect(stored.dashboardSections).toEqual({ preview: false, changes: true });
    dispose();
  });

  it("on the phone a switch sends the one key, never the whole settings", async () => {
    remote = true;
    const { root, dispose } = await open();
    const sw = root.querySelector("#chatDefaultsSection-changes");
    sw.checked = true;
    sw.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("set_setting", { key: "dashboardSections", value: { changes: true } }));
    expect(updateSettings).not.toHaveBeenCalled();
    dispose();
  });
});
