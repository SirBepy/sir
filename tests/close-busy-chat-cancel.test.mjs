// Closing a busy chat from a chat's menu asks "discard the turn?" first, and a
// Cancel keeps the chat (found by the billed chat-flow run, whose
// closed chat was still mid-turn).

// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";

const { invokeMock, stateMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async () => undefined),
  stateMock: { sessions: [], putAway: [], selectedId: null, activeChatActions: null, renderer: null },
}));

vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));
vi.mock("../src/shared/api.ts", () => ({ api: { playCharacterSlot: vi.fn(async () => undefined), listProjects: async () => [] } }));
vi.mock("../src/shared/http-transport.ts", () => ({
  RemoteUnavailableError: class RemoteUnavailableError extends Error {},
}));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => false }));
vi.mock("../src/views/sessions/permission-modal", () => ({
  isAutoAccept: () => false,
  setAutoAccept: () => {},
  autoAcceptParked: () => {},
  isSubchatsOn: () => false,
}));
vi.mock("../src/views/sessions/sessions-helpers.ts", () => ({
  loadHiddenSessions: () => new Set(),
  saveHiddenSessions: () => {},
  loadHiddenCollapsed: () => false,
  saveHiddenCollapsed: () => {},
  toggleSegCollapse: () => {},
  isMirrored: (i) => i?.machine != null,
  isSubchat: (i) => i?.subchat_of != null,
  setTitleOverride: () => {},
}));
vi.mock("../src/views/sessions/state.ts", () => ({ state: stateMock }));
vi.mock("../src/views/sessions/session-characters.ts", () => ({ characterForSession: () => null }));
vi.mock("../src/views/sessions/active-session-account.ts", () => ({
  changeCharacterForSession: vi.fn(),
  changeAccountForSession: vi.fn(),
}));
vi.mock("../src/views/sessions/send-with-failure-recovery.ts", () => ({ sendWithFailureRecovery: vi.fn() }));
vi.mock("../src/shared/chat/event-store.ts", () => ({
  sessionEvents: { pushSynthetic: vi.fn(), removeSynthetic: vi.fn() },
}));

const { openCtxMenu } = await import("../src/views/sessions/sidebar-ctx-menu.ts");

function mountRow(id) {
  document.body.innerHTML = `<button data-session-id="${id}">${id}</button>`;
  return document.querySelector(`[data-session-id="${id}"]`);
}

function clickClose() {
  document.querySelector(".session-ctx-menu .smore-item.smore-danger").click();
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("closing a chat from its menu", () => {
  beforeEach(() => {
    invokeMock.mockClear();
  });

  it("asks before discarding the turn, and a Cancel keeps the chat", async () => {
    stateMock.sessions = [{ session_id: "busy-1", busy: true, cwd: "/repo", kind: "interactive" }];
    openCtxMenu("busy-1", mountRow("busy-1"));

    clickClose();
    await flush();

    expect(document.querySelector(".app-confirm-title")?.textContent).toContain("A turn is in progress");

    document.querySelector(".app-confirm-cancel").click();
    await flush();

    expect(invokeMock).not.toHaveBeenCalledWith("clear_session", expect.anything());
  });

  it("still closes the busy chat once Discard is confirmed", async () => {
    stateMock.sessions = [{ session_id: "busy-2", busy: true, cwd: "/repo", kind: "interactive" }];
    openCtxMenu("busy-2", mountRow("busy-2"));

    clickClose();
    await flush();
    document.querySelector(".app-confirm-ok").click();
    await flush();

    expect(invokeMock).toHaveBeenCalledWith("cancel_turn", { sessionId: "busy-2" });
    expect(invokeMock).toHaveBeenCalledWith("clear_session", { sessionId: "busy-2", via: "row menu" });
  });

  it("closes an idle chat with no confirm", async () => {
    stateMock.sessions = [{ session_id: "idle-1", busy: false, cwd: "/repo", kind: "interactive" }];
    openCtxMenu("idle-1", mountRow("idle-1"));

    clickClose();
    await flush();

    expect(document.querySelector(".app-confirm-overlay")).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("clear_session", { sessionId: "idle-1", via: "row menu" });
  });
});
