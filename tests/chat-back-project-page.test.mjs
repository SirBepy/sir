// @vitest-environment jsdom
// asserts: src/views/sessions/sessions-dom-wiring.ts
//
// The phone's hardware back on a project's page leaves the page, as its on-screen arrow does. The page
// dismounts the chat pane, so no chat is selected and the chat step (a level up) finds nothing to go to.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("tauri-plugin-clipboard-api", () => ({
  hasFiles: vi.fn().mockResolvedValue(false),
  readFiles: vi.fn().mockResolvedValue([]),
}));
const leaveDashboardPage = vi.fn();
vi.mock("../src/views/sessions/project-dashboard/dashboard-page.ts", () => ({
  leaveDashboardPage: (...a) => leaveDashboardPage(...a),
  dashboardPageRepo: () => null,
  openDashboardPage: vi.fn(),
}));
const openJarvis = vi.fn(async () => {});
vi.mock("../src/views/sessions/open-jarvis.ts", () => ({ openJarvis: () => openJarvis() }));
vi.mock("../src/shared/navigation.ts", () => ({ showView: vi.fn(), getActiveView: () => "sessions" }));

const { state } = await import("../src/views/sessions/state.ts");
const { wireChatBack } = await import("../src/views/sessions/sessions-dom-wiring.ts");
const { decorateDraftHeader, undecorateDraftHeader } = await import("../src/views/sessions/subchat-view.ts");
const { SessionHeader } = await import("../src/views/sessions/session-header.ts");
const { handleBack, resetBackButtonForTests } = await import("../src/shared/back-button.ts");

describe("wireChatBack on a project's page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBackButtonForTests();
    document.body.innerHTML = `<div class="view-sessions" data-mobile-pane="chat"></div>`;
    state.sessions = [];
    state.selectedId = null;
    state.dashboardOpen = false;
    state.pendingNewSession = null;
  });

  it("back leaves the open page and restores the chat it covered", () => {
    wireChatBack(document.createElement("div"));
    state.dashboardOpen = true;
    handleBack();
    expect(leaveDashboardPage).toHaveBeenCalledWith(true);
  });

  it("falls through when no page is open and no chat is selected", () => {
    wireChatBack(document.createElement("div"));
    handleBack();
    expect(leaveDashboardPage).not.toHaveBeenCalled();
  });

  it("does nothing on the chat list, where the page is not showing", () => {
    document.body.innerHTML = `<div class="view-sessions" data-mobile-pane="list"></div>`;
    wireChatBack(document.createElement("div"));
    state.dashboardOpen = true;
    handleBack();
    expect(leaveDashboardPage).not.toHaveBeenCalled();
  });
});

describe("a new-chat draft's way back to Jarvis", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBackButtonForTests();
    document.body.innerHTML = `<div class="view-sessions" data-mobile-pane="chat"></div>`;
    state.sessions = [];
    state.dashboardOpen = false;
  });

  it("the header leads with one arrow that opens Jarvis, and a promoted draft's is removed", async () => {
    const header = new SessionHeader({ title: "cv-site", meta: "cv-site", unnamed: true });
    decorateDraftHeader(header);
    const arrows = header.leadSlot.querySelectorAll(".sub-back-btn");
    expect(arrows).toHaveLength(1);
    expect(arrows[0].getAttribute("aria-label")).toBe("Back to Jarvis");
    arrows[0].click();
    await vi.waitFor(() => expect(openJarvis).toHaveBeenCalledTimes(1));
    undecorateDraftHeader(header);
    expect(header.leadSlot.querySelectorAll(".sub-back-btn")).toHaveLength(0);
  });

  it("the phone's back on an open draft opens Jarvis", async () => {
    wireChatBack(document.createElement("div"));
    state.pendingNewSession = { placeholderId: "pending-1", projectPath: "C:/p", projectName: "p", config: {} };
    state.selectedId = "pending-1";
    handleBack();
    await vi.waitFor(() => expect(openJarvis).toHaveBeenCalledTimes(1));
  });
});
