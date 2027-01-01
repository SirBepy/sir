// @vitest-environment jsdom
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts, src/views/settings/subviews/brain/brain.ts
// Settings > Chats on the phone: every row it holds is phone-writable (set_setting, see
// setting-write.ts), so none is gated out. The brain switches moved to the Brain page, which is
// PC-only and draws one "Only on the PC" notice on the phone. The default model, effort and offered
// models live on Models & effort.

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
const { renderBrainView } = await import("../src/views/settings/subviews/brain/brain.ts");

beforeEach(() => { remote = false; document.body.innerHTML = ""; });

async function mount(render) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  return { root, dispose: await render(root) };
}

describe("Chats settings screen", () => {
  it("draws the same rows on the phone and the desktop, in three groups", async () => {
    for (const on of [false, true]) {
      remote = on;
      const { root, dispose } = await mount(renderChatDefaultsView);
      expect([...root.querySelectorAll(".kit-section-title")].map((e) => e.textContent)).toEqual(["Chat window", "Housekeeping", "Compaction"]);
      for (const id of ["#chatDefaultsChatView", "#chatDefaultsChatDetail", "#chatDefaultsOpenSubAs", "#chatDefaultsAutoHide", "#chatDefaultsOpenPreview", "#chatDefaultsNextChips", "#chatDefaultsCompactOn"]) {
        expect(root.querySelector(id), id).not.toBeNull();
      }
      dispose();
      document.body.innerHTML = "";
    }
  });

  it("has no default model, effort, offload, brain switch or dashboard card of its own", async () => {
    const { root, dispose } = await mount(renderChatDefaultsView);
    expect(root.querySelector("#chatDefaultsModel, #chatDefaultsEffort, #chatDefaultsModels, #chatDefaultsOffload, #chatDefaultsBrain, [id^='chatDefaultsSection-']")).toBeNull();
    expect(root.textContent).not.toContain("New chats");
    dispose();
  });
});

describe("Brain settings screen", () => {
  it("has the four switches on the desktop", async () => {
    const { root, dispose } = await mount(renderBrainView);
    for (const id of ["#chatDefaultsBrain", "#chatDefaultsBrainVaultSync", "#chatDefaultsBrainReview", "#chatDefaultsBrainDigest"]) {
      expect(root.querySelector(id), id).not.toBeNull();
    }
    dispose();
  });

  it("is one Only on the PC notice on the phone", async () => {
    remote = true;
    const { root, dispose } = await mount(renderBrainView);
    expect(root.querySelector(".only-on-pc")).not.toBeNull();
    expect(root.querySelector("input")).toBeNull();
    dispose();
  });
});
