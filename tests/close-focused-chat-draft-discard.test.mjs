// Regression for: Ctrl+W on a not-yet-sent draft chat looked like it did
// nothing. closeFocusedChat always routed through closeChatWithConfirm's
// clear_session call, which is a no-op for a placeholder id with no real
// session behind it yet - unlike the X button and the 3-dot menu's "Delete
// draft", neither of which ever reach clear_session for a draft. Pins that
// closeFocusedChat now detects the draft case and dispatches the same
// "discard-pending-draft" event those other two paths use instead.

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const askConfirm = vi.fn(async () => true);
vi.mock("../src/shared/confirm.ts", () => ({ askConfirm }));

const closeChatWithConfirm = vi.fn(async () => {});
vi.mock("../src/views/sessions/close-chat.ts", () => ({ closeChatWithConfirm }));

const selectSession = vi.fn(async () => {});
vi.mock("../src/views/sessions/active-session.ts", () => ({ selectSession }));
const openJarvis = vi.fn(async () => {});
vi.mock("../src/views/sessions/open-jarvis.ts", () => ({ openJarvis: () => openJarvis() }));
vi.mock("../src/views/sessions/pending-flow.ts", () => ({
  startNewSession: vi.fn(),
  startNewSessionWithFavorite: vi.fn(),
  resumeDraft: vi.fn(),
  resumeParkedDraft: vi.fn(),
}));
vi.mock("../src/views/sessions/pending-draft-storage.ts", () => ({ saveParkedDrafts: vi.fn() }));
vi.mock("../src/views/sessions/session-thinking-bar.ts", () => ({ updateThinkingBar: vi.fn() }));
vi.mock("../src/shared/navigation.ts", () => ({ showView: vi.fn() }));
vi.mock("../src/views/sessions/permission-modal.ts", () => ({
  rerenderSidebar: vi.fn(),
}));

const { state } = await import("../src/views/sessions/state.ts");
const { closeFocusedChat, setPaneRef } = await import("../src/views/sessions/session-controls.ts");

function flush() {
  return new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.selectedId = null;
  state.pendingNewSession = null;
  state.sessions = [];
  setPaneRef(document.createElement("div"));
});

describe("closeFocusedChat", () => {
  it("discards an unsent draft instead of calling clear_session via closeChatWithConfirm", async () => {
    state.selectedId = "pending-1";
    state.pendingNewSession = { placeholderId: "pending-1" };
    const onDiscard = vi.fn();
    document.addEventListener("discard-pending-draft", onDiscard);

    closeFocusedChat();
    await flush();

    expect(askConfirm).toHaveBeenCalledWith("Close this chat?", expect.objectContaining({ focusConfirm: true }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(closeChatWithConfirm).not.toHaveBeenCalled();

    document.removeEventListener("discard-pending-draft", onDiscard);
  });

  it("does not discard the draft if the confirm is dismissed", async () => {
    state.selectedId = "pending-1";
    state.pendingNewSession = { placeholderId: "pending-1" };
    askConfirm.mockResolvedValueOnce(false);
    const onDiscard = vi.fn();
    document.addEventListener("discard-pending-draft", onDiscard);

    closeFocusedChat();
    await flush();

    expect(onDiscard).not.toHaveBeenCalled();

    document.removeEventListener("discard-pending-draft", onDiscard);
  });

  // Ctrl+W on a sub leaves it by the header arrow's own path: the main chat, or Jarvis when the
  // main chat is not in the list (opening a missing id draws a "not found" pane).
  it("leaves a sub for its main chat, closing nothing", async () => {
    state.sessions = [{ session_id: "main-1" }, { session_id: "sub-1", subchat_of: "main-1" }];
    state.selectedId = "sub-1";
    closeFocusedChat();
    await flush();
    expect(selectSession).toHaveBeenCalledWith("main-1", expect.anything());
    expect(closeChatWithConfirm).not.toHaveBeenCalled();
  });

  it("leaves a sub whose main chat is gone for Jarvis, not a missing chat", async () => {
    state.sessions = [{ session_id: "sub-2", subchat_of: "gone-main" }];
    state.selectedId = "sub-2";
    closeFocusedChat();
    await flush();
    await flush();
    expect(openJarvis).toHaveBeenCalledTimes(1);
    expect(selectSession).not.toHaveBeenCalled();
    expect(closeChatWithConfirm).not.toHaveBeenCalled();
  });

  it("still routes a real (non-draft) session through closeChatWithConfirm", () => {
    state.selectedId = "real-1";
    state.pendingNewSession = null;

    closeFocusedChat();

    expect(closeChatWithConfirm).toHaveBeenCalledWith("real-1", "close shortcut");
    expect(askConfirm).not.toHaveBeenCalled();
  });
});
