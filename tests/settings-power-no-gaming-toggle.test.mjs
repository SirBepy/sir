// @vitest-environment jsdom
// asserts: src/views/settings/subviews/power/power.ts

// Gaming mode is switched from the Modes page's "Mode now" select, the mode popup and the tray.
// Settings > Power & startup no longer draws a second toggle for it, and never asks the daemon
// for the gaming state.

import { describe, it, expect, vi, afterEach } from "vitest";

const { getGamingMode, setGamingMode, onGamingModeChanged } = vi.hoisted(() => ({
  getGamingMode: vi.fn(),
  setGamingMode: vi.fn(),
  onGamingModeChanged: vi.fn(() => () => {}),
}));

vi.mock("../src/shared/api.ts", () => ({
  api: { getGamingMode, setGamingMode, onGamingModeChanged },
}));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}), setSettings: vi.fn() }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: vi.fn() }));
vi.mock("../src/shared/transport.ts", async (importOriginal) => ({ ...(await importOriginal()), isRemote: () => false }));

const { renderPowerView } = await import("../src/views/settings/subviews/power/power.ts");

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("Power & startup has no Gaming mode toggle", () => {
  it("draws Launch at login but no gaming toggle or section, and does not read the gaming state", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = await renderPowerView(root);
    expect(root.querySelector("#launchAtLogin")).not.toBeNull();
    expect(root.querySelector("#gamingModeToggle")).toBeNull();
    expect(root.textContent).not.toMatch(/gaming/i);
    expect(getGamingMode).not.toHaveBeenCalled();
    expect(onGamingModeChanged).not.toHaveBeenCalled();
    dispose();
  });
});
