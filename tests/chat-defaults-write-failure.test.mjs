// @vitest-environment jsdom
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts, src/views/settings/subviews/dashboard/dashboard.ts
// A write the daemon refuses or that never arrives puts the switch or number back and says so,
// instead of leaving the control showing a value that was never stored.

import { describe, it, expect, vi, beforeEach } from "vitest";

const showToast = vi.fn();
vi.mock("../src/shared/toast.ts", () => ({ showToast }));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}) }));
vi.mock("../src/shared/settings-update.ts", () => ({
  updateSettings: vi.fn(async () => { throw new Error("daemon said no"); }),
}));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => false }));

const { renderChatDefaultsView } = await import("../src/views/settings/subviews/chat-defaults/chat-defaults.ts");
const { renderDashboardSettingsView } = await import("../src/views/settings/subviews/dashboard/dashboard.ts");

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { showToast.mockClear(); document.body.innerHTML = ""; vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("a refused settings write", () => {
  it("puts a Chats switch and the compaction number back and toasts", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    await renderChatDefaultsView(root);
    const chips = root.querySelector("#chatDefaultsNextChips");
    expect(chips.checked).toBe(true);
    chips.checked = false;
    chips.dispatchEvent(new Event("change"));
    await tick();
    expect(chips.checked).toBe(true);
    const k = root.querySelector("#chatDefaultsCompactK");
    k.value = "250";
    k.dispatchEvent(new Event("change"));
    await tick();
    expect(k.value).toBe("300");
    expect(showToast).toHaveBeenCalledTimes(2);
  });

  it("puts a Dashboard card switch back and toasts", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    await renderDashboardSettingsView(root);
    const box = root.querySelector("#chatDefaultsSection-tests");
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    await tick();
    expect(box.checked).toBe(true);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
