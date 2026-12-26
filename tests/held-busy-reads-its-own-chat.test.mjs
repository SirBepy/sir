// @vitest-environment jsdom
// asserts: src/views/sessions/active-session-composer.ts, src/views/sessions/pending-pane-composer.ts
// The held-messages controller stays attached to the chat it was last mounted for until the next
// pane mounts, or after a pane closes. Its busy check must read THAT chat: the selection moves to
// the next chat first, so a Send now waiting out its own chat's interrupted turn read the newly
// selected chat's state, took an idle one for "the turn ended" and flushed into a live turn (pc-1988).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tauriMock } from "./helpers/composer-mount.mjs";

vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  localStorage.clear();
  tauriMock((cmd) => (cmd === "get_session_drafts" ? { composer: null, auq: null, held: [], held_updated_at: null } : undefined));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  const { state } = await import("../src/views/sessions/state.ts");
  state.composer?.destroy();
  state.composer = null;
  state.scheduledChip?.destroy();
  state.scheduledChip = null;
  state.sessions = [];
  state.selectedId = null;
  state.pendingNewSession = null;
  document.body.innerHTML = "";
  delete globalThis.window.__TAURI__;
  localStorage.clear();
  vi.restoreAllMocks();
});

const session = (id, busy) => ({ session_id: id, cwd: "C:\\proj", account_id: null, busy, awaiting: null });

describe("the held list's busy check follows the chat it is attached to", () => {
  it("reads the mounted chat's own turn while the selection has already moved on", async () => {
    const { resetTransportForTests } = await import("../src/shared/transport.ts");
    resetTransportForTests();
    const { state } = await import("../src/views/sessions/state.ts");
    const { mountComposer } = await import("../src/views/sessions/active-session-composer.ts");
    state.sessions = [session("sess-A", true), session("sess-B", false)];
    state.selectedId = "sess-A";
    const pane = document.createElement("div");
    pane.innerHTML = '<div class="session-thinking"></div><div class="session-composer"></div><div class="scheduled-chip-slot"></div>';
    document.body.appendChild(pane);
    mountComposer(pane, state.sessions[0], "sess-A", false);
    const attached = state.heldMessages.getAttached();
    expect(attached.sessionId).toBe("sess-A");
    expect(attached.getIsBusy()).toBe(true);

    // Joe picks an idle chat; its pane has not mounted yet.
    state.selectedId = "sess-B";
    expect(state.heldMessages.getAttached()).toBe(attached);
    expect(attached.getIsBusy()).toBe(true);

    state.sessions = [session("sess-A", false), session("sess-B", true)];
    expect(attached.getIsBusy()).toBe(false);
  });
});
