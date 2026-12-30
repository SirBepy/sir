// @vitest-environment jsdom
//
// Selecting a chat in Chats (Jarvis's home landing and its entry points) selects in
// place once the view is loaded on screen, because navigating to the view already
// shown would remount it. Before that it queues for the first load. An explicit
// open (a notification tap) drops a select queued earlier, so a late boot landing
// cannot replace the chat that was tapped.

import { describe, it, expect, vi, beforeEach } from "vitest";

const selectSession = vi.fn(async () => {});
vi.mock("../src/views/sessions/active-session.ts", () => ({ selectSession: (...a) => selectSession(...a) }));
vi.mock("../src/views/sessions/pending-flow.ts", () => ({
  startNewSession: vi.fn(async () => {}),
  startNewSessionWithFavorite: vi.fn(async () => {}),
  resumeDraft: vi.fn(async () => {}),
  resumeParkedDraft: vi.fn(async () => {}),
}));
vi.mock("../src/views/sessions/session-thinking-bar.ts", () => ({ updateThinkingBar: vi.fn() }));
let activeView = "sessions";
const showView = vi.fn();
vi.mock("../src/shared/navigation.ts", () => ({ showView: (...a) => showView(...a), getActiveView: () => activeView }));
const closeSettingsPopup = vi.fn();
vi.mock("../src/shared/settings-popup.ts", () => ({ closeSettingsPopup: () => closeSettingsPopup() }));
vi.mock("../src/views/sessions/session-header.ts", () => ({ projectDashboardOpener: () => null }));
vi.mock("../src/views/sessions/permission-modal/index.ts", () => ({}));
const refreshSessions = vi.fn(async () => {});
vi.mock("../src/views/sessions/sidebar.ts", () => ({ refreshSessions: (...a) => refreshSessions(...a) }));

const { state } = await import("../src/views/sessions/state.ts");
const controls = await import("../src/views/sessions/session-controls.ts");
const { selectInChats, openChatById, setPaneRef, setPaneReady, hasQueuedOpen, consumePendingHistoryResume } = controls;

describe("selectInChats", () => {
  let pane;
  beforeEach(() => {
    vi.clearAllMocks();
    activeView = "sessions";
    consumePendingHistoryResume();
    pane = document.createElement("div");
    setPaneRef(pane);
    state.sessions = [{ session_id: "jarvis-1" }];
    state.selectedId = null;
  });

  it("selects in place, with no re-navigation, once the view on screen has loaded", () => {
    setPaneReady(pane);
    selectInChats("jarvis-1");
    expect(selectSession).toHaveBeenCalledWith("jarvis-1", pane);
    expect(showView).not.toHaveBeenCalled();
    expect(closeSettingsPopup).toHaveBeenCalled();
    expect(hasQueuedOpen()).toBe(false);
  });

  it("queues for the first load while the view is still mounting", () => {
    selectInChats("jarvis-1");
    expect(selectSession).not.toHaveBeenCalled();
    expect(showView).not.toHaveBeenCalled();
    expect(consumePendingHistoryResume()).toBe("jarvis-1");
  });

  it("queues and shows Chats when another screen is up", () => {
    setPaneReady(pane);
    activeView = "history";
    selectInChats("jarvis-1");
    expect(selectSession).not.toHaveBeenCalled();
    expect(showView).toHaveBeenCalledWith("sessions");
    expect(consumePendingHistoryResume()).toBe("jarvis-1");
  });

  it("a chat spawned a moment ago is selected after one list refresh, not drawn as not found", async () => {
    setPaneReady(pane);
    state.sessions = [];
    refreshSessions.mockImplementationOnce(async () => { state.sessions = [{ session_id: "jarvis-1" }]; });
    selectInChats("jarvis-1");
    await vi.waitFor(() => expect(selectSession).toHaveBeenCalledWith("jarvis-1", pane));
    expect(refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("a chat picked while that refresh runs wins over the select", async () => {
    setPaneReady(pane);
    state.sessions = [];
    let done;
    refreshSessions.mockImplementationOnce(() => new Promise((r) => { done = r; }));
    selectInChats("jarvis-1");
    await vi.waitFor(() => expect(refreshSessions).toHaveBeenCalled());
    state.selectedId = "tapped";
    done();
    await new Promise((r) => setTimeout(r, 0));
    expect(selectSession).not.toHaveBeenCalled();
  });

  it("an id the refreshed list still lacks, or a remount during the refresh, selects nothing", async () => {
    setPaneReady(pane);
    state.sessions = [];
    selectInChats("gone");
    await vi.waitFor(() => expect(refreshSessions).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(selectSession).not.toHaveBeenCalled();

    let done;
    refreshSessions.mockImplementationOnce(() => new Promise((r) => { done = r; }));
    selectInChats("jarvis-1");
    await vi.waitFor(() => expect(refreshSessions).toHaveBeenCalledTimes(2));
    setPaneRef(document.createElement("div"));
    state.sessions = [{ session_id: "jarvis-1" }];
    done();
    await new Promise((r) => setTimeout(r, 0));
    expect(selectSession).not.toHaveBeenCalled();
  });

  it("an older mount that settles late does not mark the newer one ready", () => {
    const older = pane;
    const newer = document.createElement("div");
    setPaneRef(newer);
    setPaneReady(older);
    selectInChats("jarvis-1");
    expect(selectSession).not.toHaveBeenCalled();
    expect(consumePendingHistoryResume()).toBe("jarvis-1");
  });

  it("a torn-down view is not ready again until its next mount has loaded", () => {
    setPaneReady(pane);
    setPaneRef(null);
    setPaneRef(pane);
    selectInChats("jarvis-1");
    expect(selectSession).not.toHaveBeenCalled();
    expect(consumePendingHistoryResume()).toBe("jarvis-1");
  });
});

describe("openChatById", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    consumePendingHistoryResume();
  });

  it("drops a select queued earlier, so it cannot replace the chat opened now", () => {
    setPaneRef(document.createElement("div"));
    selectInChats("jarvis-1");
    expect(hasQueuedOpen()).toBe(true);
    openChatById("tapped");
    expect(selectSession).toHaveBeenCalledWith("tapped", expect.anything());
    expect(hasQueuedOpen()).toBe(false);
  });

  it("switches in place, with no re-navigation, while Chats is the view on screen", async () => {
    activeView = "sessions";
    const pane = document.createElement("div");
    setPaneRef(pane);
    await controls.openChatByIdThen("s2");
    expect(showView).not.toHaveBeenCalled();
    expect(closeSettingsPopup).toHaveBeenCalled();
    expect(selectSession).toHaveBeenCalledWith("s2", pane);
  });

  it("shows Chats first when another screen is up", async () => {
    activeView = "dashboard";
    const pane = document.createElement("div");
    setPaneRef(pane);
    await controls.openChatByIdThen("s2");
    expect(showView).toHaveBeenCalledWith("sessions");
    expect(selectSession).toHaveBeenCalledWith("s2", pane);
  });
});
