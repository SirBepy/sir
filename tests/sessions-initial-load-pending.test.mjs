// @vitest-environment jsdom
//
// A new chat and a dashboard both queued before the Sessions view mounts: the
// new chat launches (its draft already shows the project's dashboard) instead
// of the dashboard consuming the slot and the chat being dropped.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(async () => true) }));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => false }));
vi.mock("../src/views/sessions/sidebar.ts", () => ({ syncChats: vi.fn(), refreshSessions: vi.fn(async () => {}) }));
vi.mock("../src/views/sessions/sessions-wiring.ts", () => ({ refreshPaneEmptyState: vi.fn() }));
vi.mock("../src/views/sessions/session-characters.ts", () => ({ loadSessionCharacters: vi.fn(async () => {}) }));
vi.mock("../src/views/sessions/session-thinking-bar.ts", () => ({ updateThinkingBar: vi.fn() }));
vi.mock("../src/shared/chat/rate-limit-banner.ts", () => ({ rateLimitBanner: { update: vi.fn() } }));
vi.mock("../src/views/sessions/active-session.ts", () => ({ selectSession: vi.fn(async () => {}) }));
vi.mock("../src/views/sessions/instances-cache.ts", () => ({ loadCachedInstances: vi.fn(() => null) }));

const launchNewSession = vi.fn(async () => {});
vi.mock("../src/views/sessions/pending-flow.ts", () => ({ launchNewSession }));
// A project's page is the scoped Jarvis dashboard (project-page.ts).
const openDashboardPage = vi.fn(async () => {});
vi.mock("../src/views/sessions/project-page.ts", () => ({ openProjectPage: openDashboardPage }));

const queued = { dash: null, newChat: null, resume: null };
vi.mock("../src/views/sessions/session-controls.ts", () => ({
  consumePendingNewChat: () => { const v = queued.newChat; queued.newChat = null; return v; },
  consumePendingDashboard: () => { const v = queued.dash; queued.dash = null; return v; },
  consumePendingHistoryResume: () => { const v = queued.resume; queued.resume = null; return v; },
}));

const { state } = await import("../src/views/sessions/state.ts");
const { initialLoadAndRestore, openQueued } = await import("../src/views/sessions/sessions-initial-load.ts");
const { refreshSessions } = await import("../src/views/sessions/sidebar.ts");
const { selectSession } = await import("../src/views/sessions/active-session.ts");

describe("initialLoadAndRestore with a chat and a dashboard both queued", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.mountId = 1;
    state.sessions = [];
    state.pendingNewSession = null;
  });

  it("launches the queued chat and drops the dashboard request", async () => {
    queued.newChat = { project: { path: "/p", name: "P" }, config: { model: "opus", effort: "high" } };
    queued.dash = { cwd: "/p", projectId: null };
    await initialLoadAndRestore(document.createElement("div"), document.createElement("div"), 1);

    expect(launchNewSession).toHaveBeenCalledTimes(1);
    expect(openDashboardPage).not.toHaveBeenCalled();
    expect(queued.dash).toBeNull();
  });

  it("opens the dashboard when only it is queued", async () => {
    queued.dash = { cwd: "/p", projectId: null };
    await initialLoadAndRestore(document.createElement("div"), document.createElement("div"), 1);

    expect(openDashboardPage).toHaveBeenCalledWith("/p", null);
    expect(launchNewSession).not.toHaveBeenCalled();
  });
});

// Jarvis spawned by ensure_jarvis_session just before its select was queued is in
// the list only after the next refresh; the queued open must not be dropped.
describe("openQueued with a chat spawned just before it was queued", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.sessions = [];
    state.pendingNewSession = null;
  });

  it("refreshes the list once and selects the chat", async () => {
    refreshSessions.mockImplementationOnce(async () => { state.sessions = [{ session_id: "jarvis-1" }]; });
    queued.resume = "jarvis-1";
    const pane = document.createElement("div");
    expect(await openQueued(pane)).toBe(true);
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(selectSession).toHaveBeenCalledWith("jarvis-1", pane);
  });

  it("drops an id the refreshed list still lacks", async () => {
    queued.resume = "gone";
    expect(await openQueued(document.createElement("div"))).toBe(false);
    expect(selectSession).not.toHaveBeenCalled();
  });
});
