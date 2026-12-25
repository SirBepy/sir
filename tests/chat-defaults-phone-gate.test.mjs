// @vitest-environment jsdom
// Chat defaults on the phone: the daemon refuses settings writes from it, so a
// desktop-only control is gated out of the render there. The default model,
// effort and offered-models list moved to Settings > Models & effort (the New
// chat row and its fold); this page only links there. The auto-allow toggles
// that used to share this gate moved to Permissions (settings-system-split.test.mjs).

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}) }));
vi.mock("../src/shared/settings-update.ts", () => ({
  updateSettings: vi.fn(async (fn) => fn({})),
}));

let remote = false;
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => remote }));

const { renderChatDefaultsView } = await import(
  "../src/views/settings/subviews/chat-defaults/chat-defaults.ts"
);

beforeEach(() => { remote = false; document.body.innerHTML = ""; });

async function mount() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  return { root, dispose: await renderChatDefaultsView(root) };
}

describe("chat defaults screen on the phone", () => {
  it("hides the desktop-only controls when remote", async () => {
    remote = true;
    const { root, dispose } = await mount();
    expect(root.querySelector("#chatDefaultsChatView")).toBeNull();
    expect(root.querySelector("#chatDefaultsCompactOn")).toBeNull();
    // Chat order is by age plus Joe's drag now, so there is no Sort control to keep reachable.
    expect(root.querySelector("#chatDefaultsSort")).toBeNull();
    dispose();
  });

  it("has no default model, effort or models list of its own, on either screen, only a link to Models & effort", async () => {
    for (const on of [false, true]) {
      remote = on;
      const { root, dispose } = await mount();
      expect(root.querySelector("#chatDefaultsModel, #chatDefaultsEffort, #chatDefaultsModels")).toBeNull();
      const link = [...root.querySelectorAll(".kit-nav-row")].find((r) => r.textContent.includes("Model and effort"));
      expect(link).toBeTruthy();
      dispose();
      document.body.innerHTML = "";
    }
  });

  it("the link opens Settings > Models & effort", async () => {
    const navigateTo = vi.fn(async () => {});
    window.navigateTo = navigateTo;
    const { root, dispose } = await mount();
    [...root.querySelectorAll(".kit-nav-row")].find((r) => r.textContent.includes("Model and effort")).click();
    expect(navigateTo).toHaveBeenCalledWith("settings-models");
    delete window.navigateTo;
    dispose();
  });
});
