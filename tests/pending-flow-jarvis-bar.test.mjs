// A new-chat draft opened from Jarvis on the phone drops `data-jarvis-open`, so the
// phone's bottom bar (shown only over Jarvis, phone-nav.ts) slides away over the draft.

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/ipc", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("../src/views/sessions/pending-pane", () => ({ renderPendingPane: vi.fn(async () => {}) }));
vi.mock("../src/views/sessions/sidebar", () => ({ syncChats: vi.fn() }));
vi.mock("../src/views/sessions/pending-draft-storage", () => ({
  savePendingSession: vi.fn(),
  loadPendingSession: vi.fn(() => null),
  clearPendingSession: vi.fn(),
  saveParkedDrafts: vi.fn(),
  loadParkedDrafts: vi.fn(() => []),
}));

const { state } = await import("../src/views/sessions/state.ts");
const { launchNewSession } = await import("../src/views/sessions/pending-flow.ts");

beforeEach(() => {
  document.body.innerHTML = `<div class="view view-sessions" data-mobile-pane="chat" data-jarvis-open></div>`;
  state.pendingNewSession = null;
  state.parkedDrafts = [];
  state.sessions = [];
});

describe("launchNewSession from Jarvis", () => {
  it("clears the Jarvis flag so the phone bar does not stay over the draft", async () => {
    const pane = document.createElement("div");
    await launchNewSession(pane, { path: "C:/p", name: "p" }, {});
    const view = document.querySelector(".view-sessions");
    expect(view.getAttribute("data-mobile-pane")).toBe("chat");
    expect(view.hasAttribute("data-jarvis-open")).toBe(false);
  });
});
